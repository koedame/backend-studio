import { basename, dirname } from "node:path";
import { parseDocument } from "yaml";

/** Conventional Docker Compose file names, in the order Docker itself prefers. */
export const CONVENTIONAL_COMPOSE_NAMES = ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"];

/** Normalize a name the way Docker Compose derives project labels from it:
 *  lowercase, then drop anything outside [a-z0-9_-]. */
export function normalizeProject(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9_-]/g, "");
}

/** Pick the best compose file from discovered project-relative (POSIX) paths:
 *  shallowest first, then conventional-name order, then lexicographic for a
 *  stable choice. Returns undefined when nothing was found. */
export function pickComposeFile(relPaths: string[]): string | undefined {
  const depth = (p: string) => p.split("/").length;
  const rank = (p: string) => {
    const i = CONVENTIONAL_COMPOSE_NAMES.indexOf(basename(p));
    return i === -1 ? CONVENTIONAL_COMPOSE_NAMES.length : i;
  };
  return [...relPaths].sort((a, b) => depth(a) - depth(b) || rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))[0];
}

/** The Compose project name used to scope `docker ps`, mirroring Docker's own
 *  resolution: explicit `containers.project` → the compose file's top-level `name:`
 *  → the basename of the directory that contains the compose file (which is the
 *  project folder for a root-level file). */
export function deriveComposeProject(opts: {
  explicit?: string;
  composeName?: string;
  composeRelPath?: string;
  rootName: string;
}): string {
  if (opts.explicit) return normalizeProject(opts.explicit);
  if (opts.composeName) return normalizeProject(opts.composeName);
  const dir = opts.composeRelPath ? dirname(opts.composeRelPath) : ".";
  return normalizeProject(dir === "." || dir === "" ? opts.rootName : basename(dir));
}

/** Set `containers.compose` in a .backend.yml body, preserving the rest of the
 *  file and its comments. An empty body starts a fresh document. */
export function setComposePath(yamlText: string, relPath: string): string {
  const doc = parseDocument(yamlText.trim() ? yamlText : "");
  doc.setIn(["containers", "compose"], relPath);
  return doc.toString();
}
