// Find newer tags for the container base images a compose file declares. Pure
// (parses image reference + tag strings; the host does the registry fetch) so it
// unit-tests directly.
//
// Scope: Docker Hub images with a version-like tag (postgres:16, redis:7-alpine,
// nginx:1.27). Other registries (ghcr.io, gcr.io, private), `latest`/digests and
// non-version tags aren't comparable, so we report nothing for them rather than a
// false "up to date". Read-only — we surface that a newer tag exists; we never pull.

import { parseVersion, compareVersions, classifyTrackedBump, type Bump } from "./registry.ts";

export interface ImageRef {
  /** Docker Hub repository path to query, e.g. "library/postgres" or "bitnami/pg",
   *  or null when the image is on another registry (not checkable here). */
  hubRepo: string | null;
  /** The tag as written ("16-alpine"); "" for a digest-only / untagged ref. */
  tag: string;
  /** Numeric version core of the tag ("16"), or "" when the tag isn't versioned. */
  version: string;
  /** Variant suffix after the version ("alpine", "bookworm"), "" when none. Only
   *  tags sharing this suffix are comparable (16-alpine vs 17-alpine, not 17). */
  variant: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A Docker Hub repository path we'll interpolate into a tags URL: lowercase
 *  alphanumeric segments (with internal `._-` separators) joined by "/", which
 *  rejects "."/".." segments and stray characters so a crafted image ref can't
 *  traverse or break out of the fixed hub.docker.com path. */
const HUB_REPO_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$/;

/** Split a tag into its numeric version core and the variant suffix after the
 *  first `-`. "16" → {16, ""}; "16.2-alpine3.20" → {16.2, "alpine3.20"};
 *  "latest"/"bookworm" (no leading digits) → {"", ""} (not comparable). */
export function splitTag(tag: string): { version: string; variant: string } {
  const m = tag.match(/^v?(\d+(?:\.\d+)*)(?:-(.+))?$/);
  if (!m) return { version: "", variant: "" };
  return { version: m[1], variant: m[2] ?? "" };
}

/** Parse a compose `image:` reference into its Docker Hub repo + tag. Splits off a
 *  registry host (a first path segment containing "." or ":", or "localhost") and
 *  marks anything not on Docker Hub with hubRepo:null. Bare official names get the
 *  implicit `library/` namespace. Returns null for an empty ref. */
export function parseImageRef(image: string): ImageRef | null {
  let ref = image.trim();
  if (!ref) return null;
  const at = ref.indexOf("@");
  if (at !== -1) ref = ref.slice(0, at); // drop @sha256:… digest

  let registry = "";
  let repoTag = ref;
  const slash = ref.indexOf("/");
  if (slash !== -1) {
    const first = ref.slice(0, slash);
    if (first === "localhost" || /[.:]/.test(first)) {
      registry = first;
      repoTag = ref.slice(slash + 1);
    }
  }

  let name = repoTag;
  let tag = "";
  const colon = repoTag.lastIndexOf(":");
  if (colon !== -1) {
    name = repoTag.slice(0, colon);
    tag = repoTag.slice(colon + 1);
  }
  if (!name) return null;

  const onHub = !registry || registry === "docker.io" || registry === "registry-1.docker.io";
  // Only build a hub repo from a name that's safe to put in the tags URL; an
  // unconforming name is treated as "not checkable" (null) rather than probed.
  const hubRepo = onHub && HUB_REPO_RE.test(name) ? (name.includes("/") ? name : `library/${name}`) : null;
  const { version, variant } = splitTag(tag);
  return { hubRepo, tag, version, variant };
}

/** From a registry's tag list, the newest tag sharing the current tag's variant and
 *  comparable as a version (pre-releases skipped). Returns the full tag string
 *  ("17-alpine") so the UI shows what to move to, or "" if none qualifies. */
export function pickLatestImageTag(tags: string[], current: { version: string; variant: string }): string {
  if (!current.version) return "";
  let bestTag = "";
  let bestVer = "";
  for (const tag of tags) {
    const { version, variant } = splitTag(tag);
    if (!version || variant !== current.variant) continue;
    if (parseVersion(version)?.pre) continue;
    if (!bestVer || (compareVersions(version, bestVer) ?? 0) > 0) {
      bestVer = version;
      bestTag = tag;
    }
  }
  return bestTag;
}

/** Compute the update (if any) for one compose service's image against a fetched
 *  tag list: the newer tag to move to and how big the jump is. A major-only pin
 *  ("postgres:16") already tracks its latest patch via the moving tag, so only a
 *  newer major counts (classifyTrackedBump). "" bump (current is newest, or not
 *  comparable) → null (no update). */
export function imageUpdate(ref: ImageRef, tags: string[]): { tag: string; bump: Bump } | null {
  const latestTag = pickLatestImageTag(tags, { version: ref.version, variant: ref.variant });
  if (!latestTag) return null;
  const bump = classifyTrackedBump(ref.version, splitTag(latestTag).version);
  return bump ? { tag: latestTag, bump } : null;
}

/** A stable key for matching the same image across compose, `docker ps` and
 *  `docker images` — the written ref minus any `@sha256:…` digest. Lets the
 *  resource list look up an update/vuln overlay computed from the compose image. */
export function imageKey(image: string): string {
  const s = image.trim();
  const at = s.indexOf("@");
  return at === -1 ? s : s.slice(0, at).trim();
}

/** Pull the `name`s out of a Docker Hub tags-API page ({ results: [{ name }] }). */
export function parseHubTags(json: unknown): string[] {
  if (!isRecord(json) || !Array.isArray(json.results)) return [];
  return json.results.map((r) => (isRecord(r) && typeof r.name === "string" ? r.name : "")).filter(Boolean);
}
