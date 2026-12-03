// SSH server identity check for the tunnel. The server's host key is compared with
// `~/.ssh/known_hosts` (the file `ssh` itself uses), or with a fingerprint pinned
// in .backend.yml (`ssh.hostKey`). Pure — file contents and the presented key go
// in, a verdict comes out — so it unit-tests without a server.

import { createHash, createHmac } from "node:crypto";

export interface KnownHostsEntry {
  marker?: "revoked" | "cert-authority";
  /** The host field as written: comma-separated patterns, or one `|1|salt|hash`. */
  hosts: string;
  keyType: string;
  keyBase64: string;
}

/** Parse known_hosts text. Comments, blank lines and lines that are not
 *  `[@marker] hosts keytype base64` are skipped. */
export function parseKnownHosts(text: string): KnownHostsEntry[] {
  const out: KnownHostsEntry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    let marker: KnownHostsEntry["marker"];
    if (parts[0] === "@revoked") marker = "revoked";
    else if (parts[0] === "@cert-authority") marker = "cert-authority";
    if (marker) parts.shift();
    if (parts.length < 3) continue;
    out.push({ marker, hosts: parts[0], keyType: parts[1], keyBase64: parts[2] });
  }
  return out;
}

/** The name known_hosts files use for a server: plain for port 22, `[host]:port`
 *  otherwise. */
export function knownHostsName(host: string, port: number): string {
  return port === 22 ? host : `[${host}]:${port}`;
}

function globMatch(pattern: string, name: string): boolean {
  const re = new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".")}$`,
    "i",
  );
  return re.test(name);
}

function hostFieldMatches(field: string, name: string): boolean {
  if (field.startsWith("|1|")) {
    const [, , salt, hash] = field.split("|");
    if (!salt || !hash) return false;
    const digest = createHmac("sha1", Buffer.from(salt, "base64")).update(name).digest("base64");
    return digest === hash;
  }
  let matched = false;
  for (const pattern of field.split(",")) {
    if (pattern.startsWith("!")) {
      if (globMatch(pattern.slice(1), name)) return false;
    } else if (globMatch(pattern, name)) {
      matched = true;
    }
  }
  return matched;
}

export interface HostKeys {
  /** Keys known for this server, as `ssh-keygen -l` fingerprints with their types. */
  keys: Array<{ keyType: string; keyBase64: string }>;
  revoked: string[];
}

/** The known_hosts entries that apply to `host:port`. `@cert-authority` lines are
 *  not supported and are left out. */
export function lookupHostKeys(entries: KnownHostsEntry[], host: string, port: number): HostKeys {
  const name = knownHostsName(host.toLowerCase(), port);
  const out: HostKeys = { keys: [], revoked: [] };
  for (const e of entries) {
    if (e.marker === "cert-authority") continue;
    if (!hostFieldMatches(e.hosts, name)) continue;
    if (e.marker === "revoked") out.revoked.push(e.keyBase64);
    else out.keys.push({ keyType: e.keyType, keyBase64: e.keyBase64 });
  }
  return out;
}

/** `SHA256:<base64 without padding>` — the format `ssh-keygen -l` and OpenSSH
 *  print, and the one `ssh.hostKey` takes. `blob` is the key in SSH wire format
 *  (the decoded base64 of a known_hosts / .pub line). */
export function fingerprint(blob: Buffer): string {
  return `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
}

export const FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]{43}$/;

/** The key type name at the start of an SSH wire-format key blob. */
export function keyTypeOfBlob(blob: Buffer): string {
  if (blob.length < 4) return "";
  const len = blob.readUInt32BE(0);
  return blob.subarray(4, 4 + len).toString("ascii");
}

// ssh2 negotiates the host key algorithm; restricting it to the types known_hosts
// holds for this server (as OpenSSH does) stops a server that merely prefers another
// key type from looking like a changed key.
const ALGORITHMS_FOR_TYPE: Record<string, string[]> = {
  "ssh-ed25519": ["ssh-ed25519"],
  "ecdsa-sha2-nistp256": ["ecdsa-sha2-nistp256"],
  "ecdsa-sha2-nistp384": ["ecdsa-sha2-nistp384"],
  "ecdsa-sha2-nistp521": ["ecdsa-sha2-nistp521"],
  "ssh-rsa": ["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"],
};

/** The `algorithms.serverHostKey` list for the key types we already know; empty
 *  when none is a type ssh2 can negotiate (leave the default then). */
export function serverHostKeyAlgorithms(keyTypes: string[]): string[] {
  const out: string[] = [];
  for (const t of keyTypes) for (const a of ALGORITHMS_FOR_TYPE[t] ?? []) if (!out.includes(a)) out.push(a);
  return out;
}

export type HostKeyVerdict =
  | { ok: true }
  | { ok: false; reason: "unknown" | "changed" | "revoked" | "pin-mismatch"; message: string };

export interface HostKeyCheck {
  /** The host key the server presented, SSH wire format. */
  key: Buffer;
  host: string;
  port: number;
  user: string;
  /** known_hosts entries, all files concatenated. */
  knownHosts: KnownHostsEntry[];
  /** `ssh.hostKey` from .backend.yml: a pinned fingerprint. Wins over known_hosts. */
  pinned?: string;
}

/** Decide whether to trust the server. Never "yes" for a key that is unknown,
 *  changed or revoked: the message says what happened and how to fix it. */
export function verifyHostKey(check: HostKeyCheck): HostKeyVerdict {
  const { key, host, port, user } = check;
  const presented = fingerprint(key);
  const where = `${host}:${port}`;

  if (check.pinned) {
    if (check.pinned === presented) return { ok: true };
    return {
      ok: false,
      reason: "pin-mismatch",
      message: `The SSH server ${where} presented the host key ${presented}, but .backend.yml pins ${check.pinned} (ssh.hostKey). The connection was refused because someone may be intercepting it, or the server's key was replaced. If the key was replaced on purpose, update ssh.hostKey.`,
    };
  }

  const known = lookupHostKeys(check.knownHosts, host, port);
  const presentedBase64 = key.toString("base64");
  if (known.revoked.includes(presentedBase64)) {
    return {
      ok: false,
      reason: "revoked",
      message: `The SSH server ${where} presented a host key (${presented}) that is marked @revoked in known_hosts. The connection was refused. Ask the server's administrator for its current key.`,
    };
  }
  if (known.keys.some((k) => k.keyBase64 === presentedBase64)) return { ok: true };

  const manualName = knownHostsName(host, port);
  if (known.keys.length > 0) {
    const expected = known.keys.map((k) => fingerprint(Buffer.from(k.keyBase64, "base64"))).join(", ");
    return {
      ok: false,
      reason: "changed",
      message: `The SSH host key of ${where} has changed: known_hosts has ${expected}, the server presented ${presented}. The connection was refused because someone may be intercepting it, or the server was reinstalled. If the change is expected, check the new fingerprint with the server's administrator, run ssh-keygen -R "${manualName}", and connect once with ssh to accept the new key.`,
    };
  }
  const sshPort = port === 22 ? "" : `-p ${port} `;
  return {
    ok: false,
    reason: "unknown",
    message: `The SSH server ${where} is not in known_hosts, so Backend Studio cannot tell whether it is the right server. It presented ${presented}. Compare this with the fingerprint the server's administrator published, then run ssh ${sshPort}${user}@${host} once and accept the key — or set ssh.hostKey: ${presented} in .backend.yml.`,
  };
}
