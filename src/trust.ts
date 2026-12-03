// Workspace Trust: in a workspace the user has not trusted, Backend Studio must
// not act on what the project's files say — connect to the hosts in .backend.yml
// (sending the password from .env), run docker or the image scanners, or show the
// values in env files. Everything else (reading project files, editing
// .backend.yml) stays available.
//
// The check sits where the dangerous thing happens (opening a DB connection,
// starting docker / a scanner, reading env values), not in a list of channel
// names, so a channel added later cannot bypass it. It fails closed: until the
// extension host installs the real check, nothing is trusted.

let isTrusted: () => boolean = () => false;

/** Install the trust check (the extension passes `vscode.workspace.isTrusted`). */
export function setTrustCheck(check: () => boolean): void {
  isTrusted = check;
}

export const UNTRUSTED_WORKSPACE_MESSAGE =
  "This workspace is not trusted, so Backend Studio does not connect to databases, run docker or show environment values — a project you did not write could point them at its own servers. If you trust this project, run “Workspaces: Manage Workspace Trust” from the Command Palette and trust the folder.";

/** Whether the workspace is trusted, for a place that can still show part of what
 *  it reads (names without their values) instead of refusing outright. */
export function isWorkspaceTrusted(): boolean {
  return isTrusted();
}

/** Throw unless the workspace is trusted. Call before connecting, spawning a
 *  program or revealing env values. */
export function assertTrusted(): void {
  if (!isTrusted()) throw new Error(UNTRUSTED_WORKSPACE_MESSAGE);
}
