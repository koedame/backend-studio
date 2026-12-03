// Shared webview shapes + helpers for the base-image overlays (newer-tag and
// vulnerability), mirroring the host's image-scan.ts / image-ref.ts so the
// resource list and the infra diagram render them the same way.

export type Severity = "critical" | "high" | "medium" | "low" | "unknown";

export interface SeverityCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  unknown: number;
  total: number;
}

/** `image.vulns` overlay. available:false = no scanner installed (the UI says
 *  scanning is off, never "clean"). Keyed by imageKey; absent = not scanned. */
export interface ImageVulns {
  available: boolean;
  scanner?: string;
  vulns: Record<string, SeverityCounts>;
}

export type Bump = "major" | "minor" | "patch" | "";
export interface ImageUpdate {
  tag: string;
  bump: Bump;
}
/** `docker.imageUpdates` overlay, keyed by imageKey. */
export interface ImageUpdates {
  available: boolean;
  updates: Record<string, ImageUpdate>;
}

const ORDER: Severity[] = ["critical", "high", "medium", "low"];

/** Most severe non-empty bucket — drives the badge colour. null when clean. */
export function worstSeverity(c: SeverityCounts): Severity | null {
  for (const s of ORDER) if (c[s] > 0) return s;
  return c.unknown > 0 ? "unknown" : null;
}

/** Digest-free image ref, matching the host's imageKey so a container/image row
 *  can look up the overlay computed from the compose image. */
export const imageKey = (image: string): string => image.split("@")[0].trim();
