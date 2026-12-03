import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fingerprint,
  keyTypeOfBlob,
  knownHostsName,
  lookupHostKeys,
  parseKnownHosts,
  serverHostKeyAlgorithms,
  verifyHostKey,
} from "./ssh-hostkey.ts";

// Two real ed25519 host keys; fingerprints as printed by `ssh-keygen -l`.
const KEY1 = "AAAAC3NzaC1lZDI1NTE5AAAAINRRY5LmcN/pv6FNxzTEcmRHs4uta6trgzEHSYZuNbDb";
const FP1 = "SHA256:PFzywKbn+g0KpxUuMJlHunnXsnFs9PZJTrXEPur6dYM";
const KEY2 = "AAAAC3NzaC1lZDI1NTE5AAAAILPpDhATK6YxkbYGj1VObT1tKloejwpr5JEVernViy0w";
const FP2 = "SHA256:zp8Xf1sfcN5oBpJzAirdZgIFNxpzhOWM1JAOTUcN0ng";
const blob = (b64: string) => Buffer.from(b64, "base64");

const check = (text: string, key: string, over: Partial<Parameters<typeof verifyHostKey>[0]> = {}) =>
  verifyHostKey({
    key: blob(key),
    host: "db.example.com",
    port: 22,
    user: "deploy",
    knownHosts: parseKnownHosts(text),
    ...over,
  });

test("鍵の blob から、ssh-keygen -l と同じ SHA256 フィンガープリントを作ること", () => {
  assert.equal(fingerprint(blob(KEY1)), FP1);
  assert.equal(fingerprint(blob(KEY2)), FP2);
});

test("鍵の blob から、鍵種別名を読み取ること", () => {
  assert.equal(keyTypeOfBlob(blob(KEY1)), "ssh-ed25519");
});

test("known_hosts を読むとき、コメント・空行・壊れた行を飛ばし、marker を解釈すること", () => {
  const entries = parseKnownHosts(
    `# comment\n\nbad-line-only\nhost1 ssh-ed25519 ${KEY1}\n@revoked host2 ssh-ed25519 ${KEY2}\n@cert-authority *.x ssh-ed25519 ${KEY1}\n`,
  );
  assert.deepEqual(
    entries.map((e) => [e.marker, e.hosts]),
    [
      [undefined, "host1"],
      ["revoked", "host2"],
      ["cert-authority", "*.x"],
    ],
  );
});

test("known_hosts に同じ鍵があるとき、接続を許すこと", () => {
  assert.deepEqual(check(`db.example.com ssh-ed25519 ${KEY1}`, KEY1), { ok: true });
});

test("known_hosts に鍵が無いとき、拒否し、フィンガープリントと登録方法を示すこと（未知のホスト）", () => {
  const v = check("", KEY1);
  assert.equal(v.ok, false);
  if (!v.ok) {
    assert.equal(v.reason, "unknown");
    assert.match(v.message, new RegExp(FP1.replace("+", "\\+")));
    assert.match(v.message, /ssh deploy@db\.example\.com/);
    assert.match(v.message, /ssh\.hostKey/);
  }
});

test("known_hosts の鍵と違う鍵が来たとき、拒否し、変わったことと直し方を示すこと（鍵の入れ替え）", () => {
  const v = check(`db.example.com ssh-ed25519 ${KEY1}`, KEY2);
  assert.equal(v.ok, false);
  if (!v.ok) {
    assert.equal(v.reason, "changed");
    assert.ok(v.message.includes(FP1) && v.message.includes(FP2));
    assert.match(v.message, /ssh-keygen -R "db\.example\.com"/);
  }
});

test("@revoked の鍵が来たとき、他に一致する行があっても拒否すること", () => {
  const text = `db.example.com ssh-ed25519 ${KEY1}\n@revoked db.example.com ssh-ed25519 ${KEY1}`;
  const v = check(text, KEY1);
  assert.equal(v.ok === false && v.reason, "revoked");
});

test("別のホストの行しか無いとき、そのホストの鍵では許さないこと", () => {
  assert.equal(check(`other.example.com ssh-ed25519 ${KEY1}`, KEY1).ok, false);
});

test("ポートが 22 以外のとき、[host]:port の行だけを照合すること", () => {
  assert.equal(knownHostsName("db.example.com", 2222), "[db.example.com]:2222");
  const text = `[db.example.com]:2222 ssh-ed25519 ${KEY1}`;
  assert.equal(check(text, KEY1, { port: 2222 }).ok, true);
  assert.equal(check(text, KEY1, { port: 22 }).ok, false);
});

test("ホスト欄がカンマ区切り・ワイルドカード・否定のとき、OpenSSH と同じに照合すること", () => {
  const entries = parseKnownHosts(`a.example.com,*.corp.example.com,!bad.corp.example.com ssh-ed25519 ${KEY1}`);
  const has = (host: string) => lookupHostKeys(entries, host, 22).keys.length === 1;
  assert.equal(has("a.example.com"), true);
  assert.equal(has("db.corp.example.com"), true);
  assert.equal(has("bad.corp.example.com"), false);
  assert.equal(has("other.example.com"), false);
});

test("ホスト名がハッシュ化された行（ssh-keygen -H）のとき、HMAC で照合すること", () => {
  // Produced by `ssh-keygen -H` for host.example.
  const hashed = `|1|iqnro1R/2Y7jv5SPF9gw0HjStNI=|QKzQG5qOE98rp8f+Mlx/9HgI0Qc= ssh-ed25519 ${KEY1}`;
  const entries = parseKnownHosts(hashed);
  assert.equal(lookupHostKeys(entries, "host.example", 22).keys.length, 1);
  assert.equal(lookupHostKeys(entries, "HOST.example", 22).keys.length, 1);
  assert.equal(lookupHostKeys(entries, "other.example", 22).keys.length, 0);
});

test("@cert-authority の行しか無いとき、未対応なので鍵を信頼しないこと", () => {
  assert.equal(check(`@cert-authority db.example.com ssh-ed25519 ${KEY1}`, KEY1).ok, false);
});

// Spec: ssh.hostKey pins a fingerprint and replaces the known_hosts lookup.

test("ssh.hostKey が一致するとき、known_hosts が空でも許すこと", () => {
  assert.deepEqual(check("", KEY1, { pinned: FP1 }), { ok: true });
});

test("ssh.hostKey と違う鍵が来たとき、known_hosts に同じ鍵があっても拒否すること", () => {
  const v = check(`db.example.com ssh-ed25519 ${KEY2}`, KEY2, { pinned: FP1 });
  assert.equal(v.ok === false && v.reason, "pin-mismatch");
});

test("known_hosts にある鍵種別だけを、ssh2 のホスト鍵アルゴリズムとして提示すること", () => {
  assert.deepEqual(serverHostKeyAlgorithms(["ssh-ed25519"]), ["ssh-ed25519"]);
  assert.deepEqual(serverHostKeyAlgorithms(["ssh-rsa"]), ["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"]);
  assert.deepEqual(serverHostKeyAlgorithms(["sk-ssh-ed25519@openssh.com"]), []);
});
