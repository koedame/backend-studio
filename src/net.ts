// The one place the extension host talks to the internet. Every outbound request
// (advisory database, package registries, Docker Hub, GitHub tags) goes through
// `onlineJson` / `onlineText`, which
//   - refuse to run while the `backendStudio.onlineChecks` setting is off, and
//   - refuse any host that is not in ONLINE_HOSTS.
// ONLINE_HOSTS is checked against the README's "Network access" table by a test, so
// adding a destination forces the user-facing documentation to change with it.
//
// It is also where each provider's usage terms are kept, so no screen can forget
// them: one User-Agent on every request, a per-host cap on requests in flight and
// on how fast they start (HOST_POLICY — shared by every screen, so three package
// lists checked at once still count as one client), a short-lived cache so the same
// URL is not asked twice within minutes (revalidated with ETag / Last-Modified
// where the server sends one), and a pause on a host that answered "too many
// requests".
// Pure (no vscode import): the setting is passed in as a getter.

/** Every host the extension host may contact. Keep in sync with README
 *  "Network access" — `net.test.ts` fails when they differ. */
export const ONLINE_HOSTS = [
  "api.osv.dev",
  "registry.npmjs.org",
  "index.crates.io",
  "pypi.org",
  "rubygems.org",
  "repo.packagist.org",
  "proxy.golang.org",
  "hub.docker.com",
  "api.github.com",
] as const;

export type OnlineHost = (typeof ONLINE_HOSTS)[number];

/** What a provider lets us do against one host. `maxConcurrent` is requests in
 *  flight; `minIntervalMs` the least time between two request starts (0 = no
 *  spacing); `cacheTtlMs` how long a successful GET is reused before it is asked
 *  again. Numbers come from each provider's published terms (README "Network
 *  access"); `net.test.ts` pins the ones that are hard caps. */
export interface HostPolicy {
  maxConcurrent: number;
  minIntervalMs: number;
  cacheTtlMs: number;
}

const MINUTE = 60 * 1000;

export const HOST_POLICY: Record<OnlineHost, HostPolicy> = {
  // No limit on the API (osv.dev FAQ); keep a handful in flight anyway.
  "api.osv.dev": { maxConcurrent: 4, minIntervalMs: 0, cacheTtlMs: 10 * MINUTE },
  // Fair use is up to 5 million requests a month (npm acceptable-use policy).
  "registry.npmjs.org": { maxConcurrent: 8, minIntervalMs: 0, cacheTtlMs: 10 * MINUTE },
  // The sparse index is static files behind a CDN: "No rate limits are required".
  "index.crates.io": { maxConcurrent: 8, minIntervalMs: 0, cacheTtlMs: 10 * MINUTE },
  // No edge rate limit, but "thousands in minutes" is discouraged and ETag is to be honoured.
  "pypi.org": { maxConcurrent: 4, minIntervalMs: 0, cacheTtlMs: 10 * MINUTE },
  // API and website: 10 requests per second.
  "rubygems.org": { maxConcurrent: 5, minIntervalMs: 150, cacheTtlMs: 10 * MINUTE },
  // At most 10 concurrent requests (20 for static files, which p2 metadata is).
  "repo.packagist.org": { maxConcurrent: 6, minIntervalMs: 0, cacheTtlMs: 10 * MINUTE },
  // No terms published for the API; the proxy serves Go tooling, so stay modest.
  "proxy.golang.org": { maxConcurrent: 4, minIntervalMs: 0, cacheTtlMs: 10 * MINUTE },
  // Abuse limit is "in the order of thousands of requests per minute".
  "hub.docker.com": { maxConcurrent: 4, minIntervalMs: 0, cacheTtlMs: 10 * MINUTE },
  // Unauthenticated REST API: 60 requests per hour per IP, so keep answers for an hour.
  "api.github.com": { maxConcurrent: 2, minIntervalMs: 0, cacheTtlMs: 60 * MINUTE },
};

/** The one User-Agent every request carries: name, version, the host product, and
 *  where to reach the publisher (registries ask for a contact so they can write
 *  before blocking). */
export function buildUserAgent(version: string): string {
  return `backend-studio/${version} (VS Code extension; +https://github.com/koedame/backend-studio)`;
}

/** Thrown instead of making a request while online checks are off. Callers treat
 *  it like any failed lookup, so the screen reports "not checked", never "clean". */
export class OnlineChecksOff extends Error {
  constructor() {
    super("Online checks are off (backendStudio.onlineChecks).");
  }
}

/** A non-2xx answer. `status` lets a caller tell "no such package" (404) from an outage. */
export class OnlineHttpError extends Error {
  host: string;
  status: number;
  constructor(host: string, status: number) {
    super(`${host} ${status}`);
    this.host = host;
    this.status = status;
  }
}

export interface OnlineInit {
  timeoutMs: number;
  method?: string;
  body?: string;
  headers?: Record<string, string>;
}

export interface Online {
  /** Whether online checks are currently allowed (reads the setting each call). */
  enabled(): boolean;
  /** GET/POST and parse JSON. Throws on off / foreign host / non-2xx / timeout. */
  json(url: string, init: OnlineInit): Promise<unknown>;
  /** GET and return the body text. Same failure modes as `json`. */
  text(url: string, init: OnlineInit): Promise<string>;
}

export interface OnlineOptions {
  fetch?: typeof fetch;
  userAgent?: () => string;
  /** Overrides for tests; production uses HOST_POLICY and the real clock. */
  policy?: Partial<Record<string, Partial<HostPolicy>>>;
  clock?: { now(): number; sleep(ms: number): Promise<void> };
}

interface Gate {
  active: number;
  /** When the last request to this host started. */
  lastStart: number;
  waiters: (() => void)[];
  /** Do not call this host before this time (it said "too many requests"). */
  pausedUntil: number;
}

interface Cached {
  at: number;
  body: string;
  etag?: string;
  lastModified?: string;
}

const MAX_PAUSE_MS = 60 * MINUTE;
const DEFAULT_PAUSE_MS = MINUTE;

const MAX_REDIRECTS = 5;

/** The parsed URL when it is https and on a listed host; otherwise throws. */
function assertListed(url: string): URL {
  const target = new URL(url);
  if (target.protocol !== "https:" || !(ONLINE_HOSTS as readonly string[]).includes(target.hostname)) {
    throw new Error(`Refusing to contact ${target.hostname}: not a listed destination.`);
  }
  return target;
}

export function createOnline(enabled: () => boolean, options: OnlineOptions = {}): Online {
  const fetchImpl = options.fetch ?? fetch;
  const userAgent = options.userAgent ?? (() => buildUserAgent("0.0.0"));
  const clock = options.clock ?? {
    now: () => Date.now(),
    sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  };
  const gates = new Map<string, Gate>();
  const cache = new Map<string, Cached>();
  const inflight = new Map<string, Promise<string>>();

  const policyFor = (host: string): HostPolicy => ({
    ...HOST_POLICY[host as OnlineHost],
    ...options.policy?.[host],
  });

  async function acquire(host: string, policy: HostPolicy): Promise<Gate> {
    let gate = gates.get(host);
    if (!gate) {
      gate = { active: 0, lastStart: -Infinity, waiters: [], pausedUntil: 0 };
      gates.set(host, gate);
    }
    while (gate.active >= policy.maxConcurrent) await new Promise<void>((r) => gate.waiters.push(r));
    gate.active++;
    // Measured from the real start of the previous request, so a stalled timer
    // cannot let a queued burst through at once.
    for (let wait = gate.lastStart + policy.minIntervalMs - clock.now(); wait > 0; ) {
      await clock.sleep(wait);
      wait = gate.lastStart + policy.minIntervalMs - clock.now();
    }
    gate.lastStart = clock.now();
    return gate;
  }

  function release(gate: Gate): void {
    gate.active--;
    gate.waiters.shift()?.();
  }

  /** How long a host asked us to stay away: Retry-After, else the reset time of an
   *  exhausted rate limit (GitHub answers 403 with x-ratelimit-remaining 0). */
  function pauseFor(res: Response): number {
    const retryAfter = Number(res.headers?.get("retry-after"));
    if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, MAX_PAUSE_MS);
    const reset = Number(res.headers?.get("x-ratelimit-reset"));
    if (Number.isFinite(reset) && reset > 0) return Math.min(Math.max(reset * 1000 - clock.now(), 1000), MAX_PAUSE_MS);
    return DEFAULT_PAUSE_MS;
  }

  /** One round trip to `url`. A redirect is not followed here (`redirect: "manual"`):
   *  the target comes back as `next` so the caller can check it against the
   *  destination list before anything is sent there. */
  async function attempt(
    url: string,
    host: string,
    init: OnlineInit,
    previous: Cached | undefined,
  ): Promise<{ body: string; etag?: string; lastModified?: string; next?: undefined } | { next: string }> {
    const policy = policyFor(host);
    const gate = await acquire(host, policy);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), init.timeoutMs);
    try {
      if (gate.pausedUntil > clock.now()) throw new OnlineHttpError(host, 429);
      const headers: Record<string, string> = { "user-agent": userAgent(), ...init.headers };
      if (previous?.etag) headers["if-none-match"] = previous.etag;
      if (previous?.lastModified) headers["if-modified-since"] = previous.lastModified;
      const res = await fetchImpl(url, {
        method: init.method ?? "GET",
        headers,
        body: init.body,
        signal: ctrl.signal,
        redirect: "manual",
      });
      if (res.status === 304 && previous) {
        previous.at = clock.now();
        return { body: previous.body };
      }
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers?.get("location");
        if (!location || (init.method ?? "GET") !== "GET") throw new OnlineHttpError(host, res.status);
        return { next: new URL(location, url).href };
      }
      const exhausted = res.status === 403 && res.headers?.get("x-ratelimit-remaining") === "0";
      if (res.status === 429 || exhausted) gate.pausedUntil = clock.now() + pauseFor(res);
      if (!res.ok) throw new OnlineHttpError(host, res.status);
      return {
        body: await res.text(),
        etag: res.headers?.get("etag") ?? undefined,
        lastModified: res.headers?.get("last-modified") ?? undefined,
      };
    } finally {
      clearTimeout(timer);
      release(gate);
    }
  }

  async function send(url: string, host: string, init: OnlineInit, previous: Cached | undefined): Promise<string> {
    let target = url;
    let targetHost = host;
    let prev = previous;
    for (let hops = 0; ; hops++) {
      const out = await attempt(target, targetHost, init, prev);
      if (out.next === undefined) {
        const policy = policyFor(host);
        if ((init.method ?? "GET") === "GET" && policy.cacheTtlMs > 0) {
          for (const [key, entry] of cache) if (clock.now() - entry.at >= policy.cacheTtlMs) cache.delete(key);
          cache.set(url, { at: clock.now(), body: out.body, etag: out.etag, lastModified: out.lastModified });
        }
        return out.body;
      }
      // A redirect is a request to a new place: it must pass the same check as the first.
      if (hops >= MAX_REDIRECTS) throw new Error(`Too many redirects from ${host}.`);
      assertListed(out.next);
      targetHost = new URL(out.next).hostname;
      target = out.next;
      prev = undefined;
    }
  }

  async function request(url: string, init: OnlineInit): Promise<string> {
    if (!enabled()) throw new OnlineChecksOff();
    const target = assertListed(url);
    if ((init.method ?? "GET") !== "GET") return send(url, target.hostname, init, undefined);
    const previous = cache.get(url);
    if (previous && clock.now() - previous.at < policyFor(target.hostname).cacheTtlMs) return previous.body;
    // Several screens ask for the same URL at once (a manifest checked by its own
    // screen and by the sidebar roll-up): share one request.
    let pending = inflight.get(url);
    if (!pending) {
      pending = send(url, target.hostname, init, previous).finally(() => inflight.delete(url));
      inflight.set(url, pending);
    }
    return pending;
  }

  return {
    enabled,
    json: async (url, init) => JSON.parse(await request(url, init)),
    text: (url, init) => request(url, init),
  };
}
