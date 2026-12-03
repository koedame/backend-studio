// Builds THIRD_PARTY_LICENSES.md, the notice of the third-party packages bundled
// into the .vsix (dist/*.js carries them; node_modules is not shipped).
//
//   node scripts/third-party-licenses.mjs           regenerate the file
//   node scripts/third-party-licenses.mjs --check   fail when it is out of date
//
// What goes in: every non-dev, non-optional package of package-lock.json, with
// the license text found in the package itself (the README's license section
// when the package has no license file). Optional packages are native addons
// that esbuild leaves external, so they are not in the bundle.
//
// A package whose license is not in ALLOWED fails the run: copyleft and
// unknown licenses need a decision before they ship. Needs `npm ci` first.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(root, "THIRD_PARTY_LICENSES.md");

const ALLOWED = new Set(["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "0BSD", "Unlicense"]);

const normalize = (text) => text.replace(/\r\n/g, "\n").trim();

function licenseId(pkgPath, meta) {
  const id = meta.license ?? (meta.licenses?.length === 1 ? meta.licenses[0].type : undefined);
  if (!ALLOWED.has(id)) {
    throw new Error(
      `${pkgPath}: license ${JSON.stringify(id)} is not allowed. Decide before shipping it, then add it to ALLOWED.`,
    );
  }
  return id;
}

function licenseText(pdir, pkgPath) {
  const file = readdirSync(pdir).find((f) => /^(licen[sc]e|copying)(\..*)?$/i.test(f));
  if (file) return normalize(readFileSync(join(pdir, file), "utf8"));
  const readme = readdirSync(pdir).find((f) => /^readme(\..*)?$/i.test(f));
  const m =
    readme && readFileSync(join(pdir, readme), "utf8").match(/^#+ *licen[sc]e\s*$([\s\S]*?)(?=^#+ |(?![\s\S]))/im);
  if (!m) throw new Error(`${pkgPath} has no license file or README license section`);
  return normalize(m[1]);
}

function repoUrl(meta) {
  const r = typeof meta.repository === "string" ? meta.repository : (meta.repository?.url ?? "");
  const url = r
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/\.git$/, "");
  return /^(github:)?[\w.-]+\/[\w.-]+$/.test(url) ? `https://github.com/${url.replace(/^github:/, "")}` : url;
}

function generate() {
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const groups = new Map();
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path || pkg.dev || pkg.devOptional || pkg.optional) continue;
    const pdir = join(root, path);
    if (!existsSync(pdir)) throw new Error(`${path} is not installed; run \`npm ci\``);
    const meta = JSON.parse(readFileSync(join(pdir, "package.json"), "utf8"));
    const id = licenseId(path, meta);
    const text = licenseText(pdir, path);
    const key = `${id}\0${text}`;
    if (!groups.has(key)) groups.set(key, { id, text, users: [] });
    groups.get(key).users.push({ name: meta.name, version: meta.version, repo: repoUrl(meta) });
  }

  const sorted = [...groups.values()].sort((a, b) => a.id.localeCompare(b.id) || a.text.localeCompare(b.text));
  let out =
    "# Third-party licenses\n\n" +
    "Backend Studio bundles the following third-party packages. " +
    "This file is generated from package-lock.json by scripts/third-party-licenses.mjs; do not edit it by hand.\n";
  for (const g of sorted) {
    g.users.sort((a, b) => a.name.localeCompare(b.name));
    out += `\n## ${g.id}\n\nUsed by:\n\n`;
    out += g.users.map((u) => `- ${`${u.name} ${u.version}`.trim()}${u.repo ? ` (${u.repo})` : ""}`).join("\n");
    out += `\n\n\`\`\`text\n${g.text}\n\`\`\`\n`;
  }
  return out;
}

const out = generate();
if (process.argv.includes("--check")) {
  if (!existsSync(OUT) || readFileSync(OUT, "utf8") !== out) {
    console.error("THIRD_PARTY_LICENSES.md is out of date. Run: node scripts/third-party-licenses.mjs");
    process.exit(1);
  }
} else {
  writeFileSync(OUT, out);
}
