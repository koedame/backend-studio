// Live check of the two identity checks on a database connection, against real
// servers started as throw-away containers:
//   - TLS: a PostgreSQL with a self-signed certificate. By default the connection
//     must be refused; it connects only when the user wrote `ssl: require`
//     (verification off) or supplied the CA that signed the certificate.
//   - SSH: two sshd containers with different host keys. A server that is not in
//     known_hosts, or whose key differs from the recorded one (the key was swapped),
//     must be refused; the recorded key or a pinned fingerprint connects.
//
// Requires docker, the postgres:17 and alpine:3.20 images, and network access for
// `apk add openssh`. Not part of `npm test`; run with `npm run test:live`. When the
// test itself runs inside a container, the published 127.0.0.1 ports are not
// reachable: set LIVE_DOCKER_NETWORK=<a network this container is on> and the
// servers are reached by their addresses on that network.

import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectSsh, descriptorOf, withClient, type PgConnection } from "./db.ts";
import { fingerprint, knownHostsName } from "./ssh-hostkey.ts";
import { setTrustCheck } from "./trust.ts";

// db.ts refuses to connect until the workspace is trusted; these tests are the trusted user.
setTrustCheck(() => true);

const docker = (args: string[], input?: string): string =>
  execFileSync("docker", args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(fn: () => boolean, what: string, timeoutMs = 120_000): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    try {
      if (fn()) return;
    } catch {
      /* not ready yet */
    }
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await wait(800);
  }
}

const network = process.env.LIVE_DOCKER_NETWORK;
const networkArgs = network ? ["--network", network] : ["-p", "127.0.0.1::PORT"];

/** Start a throw-away container; `PORT` in the network args is the container port. */
function run(image: string, port: number, args: string[], command: string[]): string {
  const net = networkArgs.map((a) => a.replace("PORT", String(port)));
  return docker(["run", "-d", "--rm", ...net, ...args, image, ...command]).trim();
}

function address(id: string, port: number): { host: string; port: number } {
  if (network) {
    const host = docker([
      "inspect",
      id,
      "--format",
      `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`,
    ]).trim();
    return { host, port };
  }
  const mapped = docker(["port", id, `${port}/tcp`])
    .trim()
    .split("\n")[0]
    .split(":")
    .pop();
  return { host: "127.0.0.1", port: Number(mapped) };
}

const containers: string[] = [];
const tmp = mkdtempSync(join(tmpdir(), "bs-conn-security-"));
after(() => {
  for (const id of containers) {
    try {
      docker(["rm", "-f", id]);
    } catch {
      /* already gone */
    }
  }
  rmSync(tmp, { recursive: true, force: true });
});

// ---------------------------------------------------------------- TLS

/** postgres:17 serving TLS with a certificate it generates for itself. `san` is the
 *  subjectAltName; the certificate is its own CA. */
function startTlsPostgres(san: string): string {
  const script = [
    "IP=$(hostname -i | cut -d' ' -f1)",
    `openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/server.key -out /tmp/server.crt -days 1 -subj /CN=pg -addext "subjectAltName=${san}" 2>/dev/null`,
    "chown postgres:postgres /tmp/server.key && chmod 600 /tmp/server.key",
    "exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key",
  ].join("\n");
  const id = run(
    "postgres:17",
    5432,
    ["--entrypoint", "sh", "-e", "POSTGRES_USER=ro", "-e", "POSTGRES_PASSWORD=ro", "-e", "POSTGRES_DB=ro"],
    ["-c", script],
  );
  containers.push(id);
  return id;
}

// TCP, not the unix socket: the init-time server only listens on the socket.
const pgReady = (id: string) => () => {
  docker(["exec", id, "psql", "-h", "127.0.0.1", "-U", "ro", "-d", "ro", "-c", "select 1"]);
  return true;
};

describe("TLS（自己署名証明書の PostgreSQL・実接続）", () => {
  let matching: string; // certificate valid for the address we connect to
  let mismatched: string; // certificate issued for another host name
  let conn: PgConnection;
  let connMismatched: PgConnection;
  let matchingCert = "";
  let mismatchedCert = "";
  let otherCert = "";

  const usedTls = async (c: PgConnection) =>
    withClient(
      c,
      async (client) => (await client.query("select ssl from pg_stat_ssl where pid = pg_backend_pid()")).rows[0].ssl,
    );

  before(async () => {
    matching = startTlsPostgres("IP:$IP,IP:127.0.0.1,DNS:localhost");
    mismatched = startTlsPostgres("DNS:wrong.example");
    await until(pgReady(matching), "postgres (matching cert) ready");
    await until(pgReady(mismatched), "postgres (mismatched cert) ready");

    const base = { user: "ro", password: "ro", database: "ro" };
    conn = { name: "tls-matching", ...address(matching, 5432), ...base };
    connMismatched = { name: "tls-mismatched", ...address(mismatched, 5432), ...base };

    matchingCert = join(tmp, "matching.crt");
    mismatchedCert = join(tmp, "mismatched.crt");
    otherCert = join(tmp, "other.crt");
    writeFileSync(matchingCert, docker(["exec", matching, "cat", "/tmp/server.crt"]));
    writeFileSync(mismatchedCert, docker(["exec", mismatched, "cat", "/tmp/server.crt"]));
    // A certificate from a different CA, to prove a wrong sslRootCert is not accepted.
    writeFileSync(
      otherCert,
      docker([
        "exec",
        mismatched,
        "sh",
        "-c",
        "openssl req -x509 -newkey rsa:2048 -nodes -keyout /dev/null -days 1 -subj /CN=other 2>/dev/null",
      ]),
    );
  });

  test("ssl: true で自己署名証明書のサーバーに接続したとき、拒否され、理由と直し方が示されること（既定で検証する）", async () => {
    await assert.rejects(usedTls({ ...conn, ssl: true }), (e: Error) => {
      assert.match(e.message, /self-signed/);
      assert.match(e.message, /sslRootCert/);
      return true;
    });
  });

  test("ssl: require と明示したとき、検証せずに接続でき、通信は TLS であること", async () => {
    assert.equal(await usedTls({ ...conn, ssl: "require" }), true);
  });

  test("ssl: true にそのサーバーを署名した CA を sslRootCert で渡したとき、接続でき、通信は TLS であること", async () => {
    assert.equal(await usedTls({ ...conn, ssl: true, sslRootCert: matchingCert }), true);
  });

  test("別の CA を sslRootCert に渡したとき、サーバー証明書を信頼せず拒否すること", async () => {
    await assert.rejects(usedTls({ ...conn, ssl: true, sslRootCert: otherCert }), /certificate|self-signed/i);
  });

  test("証明書が別のホスト名向けのとき、verify-full は拒否し、ホスト名を見ない verify-ca は接続できること", async () => {
    await assert.rejects(usedTls({ ...connMismatched, ssl: "verify-full", sslRootCert: mismatchedCert }), (e: Error) =>
      /not issued for the host name/.test(e.message),
    );
    assert.equal(await usedTls({ ...connMismatched, ssl: "verify-ca", sslRootCert: mismatchedCert }), true);
  });

  test("url に sslmode=require があるとき、pg の既定どおり検証して拒否し、sslmode=no-verify と明示したときだけ接続できること", async () => {
    const url = (mode: string) => `postgres://ro:ro@${conn.host}:${conn.port}/ro?sslmode=${mode}`;
    await assert.rejects(usedTls({ name: "url-require", url: url("require") }), /self-signed/);
    assert.equal(await usedTls({ name: "url-no-verify", url: url("no-verify") }), true);
    // The descriptor tells the same story as what actually happened.
    assert.equal(descriptorOf({ url: url("require") }).sslVerification, "full");
    assert.equal(descriptorOf({ url: url("no-verify") }).sslVerification, "none");
  });

  test("url の ssl パラメータが TLS を決めるとき、接続タブの表示が実際の接続と一致すること", async () => {
    const url = (q: string) => `postgres://ro:ro@${conn.host}:${conn.port}/ro?${q}`;
    // ssl=0 wins over ssl: true: plain text, and the descriptor says so.
    const plain = { name: "url-ssl-0", url: url("ssl=0"), ssl: true };
    assert.equal(await usedTls(plain), false);
    assert.equal(descriptorOf(plain).ssl, false);
    // ssl=no-verify accepts the self-signed certificate: the descriptor says it is not verified.
    const unverified = { name: "url-ssl-no-verify", url: url("ssl=no-verify"), ssl: true };
    assert.equal(await usedTls(unverified), true);
    assert.equal(descriptorOf(unverified).sslVerification, "none");
    // ssl=true verifies, and refuses this certificate.
    await assert.rejects(usedTls({ name: "url-ssl-true-param", url: url("ssl=true") }), /self-signed/);
    assert.equal(descriptorOf({ url: url("ssl=true") }).sslVerification, "full");
  });

  test("url の host= が接続先を決めるとき、接続タブがその接続先を示すこと", async () => {
    const c = {
      name: "url-host-param",
      url: `postgres://ro:ro@localhost.invalid:1/ro?host=${conn.host}&port=${conn.port}&ssl=no-verify`,
    };
    const server = await withClient(
      c,
      async (client) => (await client.query("select host(inet_server_addr()) as a, inet_server_port() as p")).rows[0],
    );
    const d = descriptorOf(c);
    assert.equal(d.host, conn.host);
    assert.equal(d.port, conn.port);
    // Reached by its published port from outside a container, so the server sees its own side.
    if (network) assert.deepEqual([server.a, server.p], [conn.host, conn.port]);
  });

  test("url に sslmode が無く ssl: true のとき、検証して拒否すること", async () => {
    await assert.rejects(
      usedTls({ name: "url-ssl-true", url: `postgres://ro:ro@${conn.host}:${conn.port}/ro`, ssl: true }),
      /self-signed/,
    );
  });
});

// ---------------------------------------------------------------- SSH

function startSshd(): string {
  const script = [
    "apk add -q --no-cache openssh >/dev/null",
    "adduser -D deploy && echo deploy:pw | chpasswd",
    "ssh-keygen -A >/dev/null",
    "exec /usr/sbin/sshd -D -e -o PasswordAuthentication=yes -o AllowTcpForwarding=yes",
  ].join("\n");
  const id = run("alpine:3.20", 22, ["--entrypoint", "sh"], ["-c", script]);
  containers.push(id);
  return id;
}

// sshd logs to stderr (-e), so read both streams.
const dockerLogs = (id: string): string => {
  const r = spawnSync("docker", ["logs", id], { encoding: "utf8" });
  return `${r.stdout}${r.stderr}`;
};

/** The server's ed25519 host key as the base64 blob known_hosts holds. */
const hostKeyBlob = (id: string): Buffer =>
  Buffer.from(docker(["exec", id, "cat", "/etc/ssh/ssh_host_ed25519_key.pub"]).trim().split(/\s+/)[1], "base64");

describe("SSH（ホスト鍵の異なる 2 台の sshd・実接続）", () => {
  let a: string;
  let b: string;
  let addrA: { host: string; port: number };
  let addrB: { host: string; port: number };
  let keyA: Buffer;
  let keyB: Buffer;
  let pgId: string;

  const ssh = (addr: { host: string; port: number }, extra: Record<string, unknown> = {}) => ({
    host: addr.host,
    port: addr.port,
    user: "deploy",
    password: "pw",
    ...extra,
  });
  const knownHostsFile = (name: string, lines: Array<{ addr: { host: string; port: number }; key: Buffer }>) => {
    const file = join(tmp, name);
    writeFileSync(
      file,
      lines
        .map((l) => `${knownHostsName(l.addr.host, l.addr.port)} ssh-ed25519 ${l.key.toString("base64")}\n`)
        .join(""),
    );
    return file;
  };

  before(async () => {
    a = startSshd();
    b = startSshd();
    pgId = run(
      "postgres:17",
      5432,
      ["-e", "POSTGRES_USER=ro", "-e", "POSTGRES_PASSWORD=ro", "-e", "POSTGRES_DB=ro"],
      [],
    );
    containers.push(pgId);
    for (const id of [a, b]) await until(() => /Server listening/.test(dockerLogs(id)), "sshd listening");
    await until(pgReady(pgId), "postgres ready");
    addrA = address(a, 22);
    addrB = address(b, 22);
    keyA = hostKeyBlob(a);
    keyB = hostKeyBlob(b);
    assert.notEqual(fingerprint(keyA), fingerprint(keyB));
  });

  test("known_hosts に無いサーバーのとき、接続を拒否し、フィンガープリントと登録方法を示すこと", async () => {
    const empty = knownHostsFile("empty", []);
    await assert.rejects(connectSsh(ssh(addrA), { knownHostsFiles: [empty] }), (e: Error) => {
      assert.match(e.message, /not in known_hosts/);
      assert.match(e.message, /SHA256:/);
      return true;
    });
  });

  test("known_hosts に記録済みの鍵と同じ鍵のサーバーのとき、接続できること", async () => {
    const file = knownHostsFile("known-a", [{ addr: addrA, key: keyA }]);
    const conn = await connectSsh(ssh(addrA), { knownHostsFiles: [file] });
    conn.end();
  });

  test("ホスト鍵が入れ替わったサーバー（記録は A の鍵・実際は B）のとき、接続を拒否し、変わったと示すこと", async () => {
    const swapped = knownHostsFile("swapped", [{ addr: addrB, key: keyA }]);
    await assert.rejects(connectSsh(ssh(addrB), { knownHostsFiles: [swapped] }), (e: Error) => {
      assert.match(e.message, /has changed/);
      assert.ok(e.message.includes(fingerprint(keyA)) && e.message.includes(fingerprint(keyB)));
      return true;
    });
  });

  test("ssh.hostKey が一致するとき、known_hosts が空でも接続でき、違う鍵のサーバーには拒否すること", async () => {
    const empty = knownHostsFile("empty-pin", []);
    const conn = await connectSsh(ssh(addrA, { hostKey: fingerprint(keyA) }), { knownHostsFiles: [empty] });
    conn.end();
    await assert.rejects(connectSsh(ssh(addrB, { hostKey: fingerprint(keyA) }), { knownHostsFiles: [empty] }), /pins/);
  });

  test("SSH トンネル経由の DB 接続で、固定した鍵が合うときは通り、合わないときは DB に接続する前に拒否すること", async () => {
    // Reached from inside the sshd container, so use the address on the shared network.
    const target = {
      host: docker(["inspect", pgId, "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}"])
        .trim()
        .split(" ")[0],
      port: 5432,
    };
    const through = (hostKey: string): PgConnection => ({
      name: "ssh-e2e",
      ...target,
      user: "ro",
      password: "ro",
      database: "ro",
      ssh: ssh(addrA, { hostKey }),
    });
    const ok = await withClient(
      through(fingerprint(keyA)),
      async (c) => (await c.query("select 1 as one")).rows[0].one,
    );
    assert.equal(ok, 1);
    await assert.rejects(
      withClient(through(fingerprint(keyB)), async () => 1),
      /pins/,
    );
  });
});
