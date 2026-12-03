// Validate a parsed .backend.yml: errors for values Backend Studio can't use,
// warnings for likely mistakes / things worth flagging. Pure (operates on the
// already-parsed object) so it unit-tests directly; messages are i18n keys, shown
// in a banner in the webview.

import { ORM_IDS } from "./schema.ts";
import { parseSslSetting, sslVerification, urlSslMode } from "./ssl.ts";
import { FINGERPRINT_RE } from "./ssh-hostkey.ts";

export interface ConfigProblem {
  severity: "error" | "warning";
  /** Display path into the config, e.g. "tools[2]" or "database.connections[0].password". */
  path: string;
  messageKey: string;
  vars: Record<string, string>;
}

// Every top-level key is either `tools` or a tool's config section named exactly
// after the tool id (database / containers / env). `packages` is read directly
// from project files and needs no section, but accepts an optional `roots`
// override pointing detection at nested project directories. cicd has no section.
// UI language is the per-user extension setting, not a project key, so `language`
// is not part of the spec.
const TOP_KEYS = ["tools", "database", "containers", "env", "packages"];
// Valid `tools` ids = area ids — keep in sync with webview/screens.tsx AREAS.
export const VALID_TOOLS = new Set([
  "database",
  "containers",
  "logs",
  "api",
  "env",
  "server",
  "packages",
  "cicd",
  "schedule",
  "platform",
  "iac",
  "routes",
  "i18n",
  "agent",
]);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";

export function lintConfig(config: unknown, opts: { validTools?: Set<string> } = {}): ConfigProblem[] {
  const validTools = opts.validTools ?? VALID_TOOLS;
  const out: ConfigProblem[] = [];
  const err = (path: string, key: string, vars: Record<string, string> = {}) =>
    out.push({ severity: "error", path, messageKey: `config.lint.${key}`, vars });
  const warn = (path: string, key: string, vars: Record<string, string> = {}) =>
    out.push({ severity: "warning", path, messageKey: `config.lint.${key}`, vars });
  const typeErr = (path: string, expected: "String" | "Array" | "Object" | "Integer" | "Boolean") =>
    err(path, `mustBe${expected}`, { path });

  if (!isObj(config)) {
    err("", "notObject");
    return out;
  }

  for (const k of Object.keys(config)) {
    if (!TOP_KEYS.includes(k)) warn(k, "unknownKey", { key: k });
  }

  if ("tools" in config) {
    if (!Array.isArray(config.tools)) typeErr("tools", "Array");
    else {
      if (config.tools.length === 0) warn("tools", "toolsEmpty");
      config.tools.forEach((t, i) => {
        if (!isStr(t)) typeErr(`tools[${i}]`, "String");
        else if (!validTools.has(t)) err(`tools[${i}]`, "toolUnknown", { value: t });
      });
    }
  }

  if ("database" in config) {
    if (!isObj(config.database)) typeErr("database", "Object");
    else {
      if ("connections" in config.database) lintConnections(config.database.connections, err, warn, typeErr);
      if ("migrations" in config.database) lintMigrations(config.database.migrations, err, typeErr);
      if ("orm" in config.database) lintOrm(config.database.orm, warn, typeErr);
    }
  }

  if ("containers" in config) {
    if (!isObj(config.containers)) typeErr("containers", "Object");
    else {
      if ("compose" in config.containers && !isStr(config.containers.compose)) typeErr("containers.compose", "String");
      if ("project" in config.containers && !isStr(config.containers.project)) typeErr("containers.project", "String");
    }
  }

  if ("env" in config) {
    if (!isObj(config.env)) typeErr("env", "Object");
    else if ("files" in config.env) {
      if (!Array.isArray(config.env.files)) typeErr("env.files", "Array");
      else
        config.env.files.forEach((f, i) => {
          if (!isStr(f)) typeErr(`env.files[${i}]`, "String");
        });
    }
  }

  if ("packages" in config) {
    if (!isObj(config.packages)) typeErr("packages", "Object");
    else {
      if ("lockstep" in config.packages && typeof config.packages.lockstep !== "boolean")
        typeErr("packages.lockstep", "Boolean");
      if ("roots" in config.packages) {
        if (!Array.isArray(config.packages.roots)) typeErr("packages.roots", "Array");
        else
          config.packages.roots.forEach((r, i) => {
            if (!isStr(r)) typeErr(`packages.roots[${i}]`, "String");
            // A root outside the project (absolute or escaping with `..`) is ignored
            // by detection — flag it so the user notices the path won't take effect.
            else if (r.startsWith("/") || r.split("/").includes(".."))
              warn(`packages.roots[${i}]`, "packagesRootOutside", { value: r });
          });
      }
    }
  }

  return out;
}

// The single source of ORM ids is src/schema.ts (detection + collision lint use
// it); the message lists them too, so adding an ORM updates everything at once.
const KNOWN_ORMS = new Set<string>(ORM_IDS);
const ORM_VARS = (value: string) => ({ value, known: ORM_IDS.join(", ") });

/** Validate `database.orm` (string or string[] of known ORM ids). Unknown ids are
 *  a warning, not an error — they're just ignored by the lint. */
function lintOrm(
  orm: unknown,
  warn: (p: string, k: string, v?: Record<string, string>) => void,
  typeErr: (p: string, e: "String" | "Array" | "Object" | "Integer") => void,
): void {
  if (!Array.isArray(orm)) {
    if (!isStr(orm)) typeErr("database.orm", "String");
    else if (!KNOWN_ORMS.has(orm.toLowerCase())) warn("database.orm", "ormUnknown", ORM_VARS(orm));
    return;
  }
  orm.forEach((v, i) => {
    const path = `database.orm[${i}]`;
    if (!isStr(v)) typeErr(path, "String");
    else if (!KNOWN_ORMS.has(v.toLowerCase())) warn(path, "ormUnknown", ORM_VARS(v));
  });
}

/** Validate `database.migrations` (read-only migration status): `dir` is required,
 *  the rest are optional strings. */
function lintMigrations(
  mig: unknown,
  err: (p: string, k: string, v?: Record<string, string>) => void,
  typeErr: (p: string, e: "String" | "Array" | "Object" | "Integer") => void,
): void {
  if (!isObj(mig)) {
    typeErr("database.migrations", "Object");
    return;
  }
  if (!isStr(mig.dir)) err("database.migrations.dir", "migrationsDirRequired", {});
  for (const k of ["tool", "table", "versionColumn"]) {
    if (k in mig && !isStr(mig[k])) typeErr(`database.migrations.${k}`, "String");
  }
}

function lintConnections(
  conns: unknown,
  err: (p: string, k: string, v?: Record<string, string>) => void,
  warn: (p: string, k: string, v?: Record<string, string>) => void,
  typeErr: (p: string, e: "String" | "Array" | "Object" | "Integer") => void,
): void {
  if (!Array.isArray(conns)) {
    typeErr("database.connections", "Array");
    return;
  }
  const names = new Set<string>();
  conns.forEach((c, i) => {
    const p = `database.connections[${i}]`;
    if (!isObj(c)) {
      typeErr(p, "Object");
      return;
    }
    const label = isStr(c.name) ? c.name : `#${i}`;
    if ("name" in c && !isStr(c.name)) typeErr(`${p}.name`, "String");
    if (isStr(c.name)) {
      if (names.has(c.name)) err(`${p}.name`, "connDuplicate", { name: c.name });
      names.add(c.name);
    } else if (conns.length > 1) {
      warn(p, "connNoName", { index: String(i) });
    }
    // A port may be an integer or a `${VAR}` / `${file::VAR}` reference (resolved
    // to a number on the host), so a reference string is not a type error.
    if ("port" in c && !Number.isInteger(c.port) && !(isStr(c.port) && c.port.includes("${")))
      typeErr(`${p}.port`, "Integer");
    if ("envFile" in c && !isStr(c.envFile)) typeErr(`${p}.envFile`, "String");
    // File-based engines (SQLite) connect via a file path, not host/url/ssh.
    const fileBased = /sqlite/i.test(String(c.kind ?? "")) && isStr(c.file);
    if (!isStr(c.url) && !isStr(c.host) && !isObj(c.ssh) && !fileBased) warn(p, "connNotLive", { name: label });
    if (isStr(c.password) && !c.password.includes("${")) warn(`${p}.password`, "connHardcodedSecret", { name: label });
    lintTls(c, p, label, err, warn, typeErr);
    if ("ssh" in c && isObj(c.ssh)) lintSsh(c.ssh, `${p}.ssh`, err, typeErr);
  });
}

/** TLS settings of one connection: a mode that is not understood is an error; a
 *  mode that does not verify the server certificate is a warning, because then the
 *  password and the data can be read by anyone between this machine and the server. */
function lintTls(
  c: Record<string, unknown>,
  p: string,
  label: string,
  err: (p: string, k: string, v?: Record<string, string>) => void,
  warn: (p: string, k: string, v?: Record<string, string>) => void,
  typeErr: (p: string, e: "String" | "Array" | "Object" | "Integer") => void,
): void {
  if ("sslRootCert" in c && !isStr(c.sslRootCert)) typeErr(`${p}.sslRootCert`, "String");
  const fromUrl = isStr(c.url) ? urlSslMode(c.url) : undefined;
  const referenced = isStr(c.ssl) && c.ssl.includes("${");
  if ("ssl" in c && !referenced) {
    const mode = parseSslSetting(c.ssl);
    if (!mode) {
      err(`${p}.ssl`, "sslInvalid", { name: label });
    } else {
      if (fromUrl) warn(`${p}.ssl`, "sslAndUrlMode", { name: label });
      if (mode === "verify-ca" && !isStr(c.sslRootCert)) err(`${p}.ssl`, "sslVerifyCaNeedsRoot", { name: label });
      if (mode !== "disable" && sslVerification(mode) === "none" && !fromUrl)
        warn(`${p}.ssl`, "sslNotVerified", { name: label });
    }
  }
  if (fromUrl && fromUrl.mode !== "disable" && fromUrl.verification === "none")
    warn(`${p}.url`, "sslNotVerified", { name: label });
}

/** `ssh.hostKey` pins the server's identity; it has to be a fingerprint as
 *  `ssh-keygen -l` prints it, or the pin could never match. */
function lintSsh(
  ssh: Record<string, unknown>,
  p: string,
  err: (p: string, k: string, v?: Record<string, string>) => void,
  typeErr: (p: string, e: "String" | "Array" | "Object" | "Integer") => void,
): void {
  if (!("hostKey" in ssh)) return;
  if (!isStr(ssh.hostKey)) typeErr(`${p}.hostKey`, "String");
  else if (!ssh.hostKey.includes("${") && !FINGERPRINT_RE.test(ssh.hostKey)) err(`${p}.hostKey`, "sshHostKeyFormat");
}
