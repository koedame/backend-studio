// Find newer releases for the GitHub Actions a workflow pins (`uses: owner/repo@ref`).
// Pure (parses the `uses` string + the REST API's tag list; the host does the fetch)
// so it unit-tests directly.
//
// We read the repo's tags from the unauthenticated REST API
// (`GET /repos/{owner}/{repo}/tags`, 60 requests an hour). The `tags.atom` feed is
// off limits: GitHub's terms count an automated read of it as scraping, and its
// robots.txt disallows it. Local (`./…`), docker (`docker://…`),
// branch and commit-SHA pins aren't comparable to a version, so we report nothing
// for them rather than a false "up to date". Read-only — we surface that a newer
// release exists; we never edit the workflow.

import { parseVersion, compareVersions, classifyTrackedBump, type Bump } from "./registry.ts";

export interface ActionRef {
  /** "owner/repo" to read tags for (a `uses` subpath is stripped), or null when the
   *  ref isn't a versioned GitHub action (local / docker / branch / SHA pin). */
  repo: string | null;
  /** The version ref after `@` ("v4", "v4.1.1"), "" when not a version. */
  ref: string;
}

/** Parse a step's `uses` into the GitHub repo + version ref to check. Skips local
 *  (`./`), docker (`docker://`), commit-SHA pins (40 hex) and branch refs — only a
 *  version-like ref (`v4`, `4.1.1`) is comparable. `owner/repo/path@ref` → owner/repo. */
export function parseActionRef(uses: string): ActionRef {
  const NONE: ActionRef = { repo: null, ref: "" };
  const u = uses.trim();
  if (!u || u.startsWith("./") || u.startsWith(".\\") || u.startsWith("docker://")) return NONE;
  const at = u.lastIndexOf("@");
  if (at === -1) return NONE;
  const ref = u.slice(at + 1).trim();
  const segs = u.slice(0, at).split("/");
  if (segs.length < 2 || !segs[0] || !segs[1]) return NONE;
  // owner/repo go into the fixed github.com tags URL; allow GitHub's name
  // charset but reject "."/".." segments so the path can't be traversed.
  if (!/^[A-Za-z0-9._-]+$/.test(segs[0]) || !/^[A-Za-z0-9._-]+$/.test(segs[1])) return NONE;
  if (segs[0] === "." || segs[0] === ".." || segs[1] === "." || segs[1] === "..") return NONE;
  if (/^[0-9a-f]{40}$/i.test(ref)) return NONE; // pinned to a commit SHA
  if (!/^v?\d+(\.\d+)*(-[0-9A-Za-z.]+)?$/.test(ref)) return NONE; // branch / non-version
  return { repo: `${segs[0]}/${segs[1]}`, ref };
}

/** Pull tag names out of the REST API's tag list (`[{ name, commit, … }]`). */
export function parseActionTags(json: unknown): string[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((t) => (typeof t?.name === "string" ? [t.name.trim()] : []));
}

/** Compute the update (if any) for one action ref against its repo's tag list: the
 *  newest stable tag and how big the jump is. A major-only pin (`v4`) already moves
 *  with the latest v4.x, so only a newer major counts (classifyTrackedBump). "" bump
 *  (current is newest, or not comparable) → null. */
export function actionUpdate(action: ActionRef, tags: string[]): { latest: string; bump: Bump } | null {
  if (!action.ref) return null;
  let bestTag = "";
  for (const tag of tags) {
    const v = parseVersion(tag);
    if (!v || v.pre) continue; // skip non-version + pre-release tags
    if (!bestTag || (compareVersions(tag, bestTag) ?? 0) > 0) bestTag = tag;
  }
  if (!bestTag) return null;
  const bump = classifyTrackedBump(action.ref, bestTag);
  return bump ? { latest: bestTag, bump } : null;
}
