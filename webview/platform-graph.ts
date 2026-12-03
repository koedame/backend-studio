// Deploy-topology graph for the Platform area: services (workers/apps) and the
// resources their deploy configs declare (queues + DLQs, buckets, KV, D1,
// Hyperdrive, service bindings), plus an internet entry node derived from
// declared routes. Everything is built from the PlatformConfig model the
// platform.list channel already ships — declarations only, no live state.
// Pure (unit-tested); the screen lays the result out with the layered layout.

import type { Binding, PlatformConfig, PlatformEnv } from "./platform-view";

export type PgNodeKind =
  | "service"
  | "internet"
  | "queue"
  | "bucket"
  | "kv"
  | "database"
  | "hyperdrive"
  | "vectorize"
  | "ai"
  | "durable-object"
  | "mount"
  | "other";

export interface PgNode {
  id: string;
  kind: PgNodeKind;
  label: string;
  /** Second line: platform/runtime for services, resource kind word otherwise. */
  sub: string;
  /** Cron expressions scheduled on this service (badge + hover). */
  crons: string[];
  /** A service referenced by a binding but with no config in the project. */
  external?: boolean;
}

export interface PgEdge {
  from: string;
  to: string;
  /** Binding name / route pattern / "DLQ". */
  label: string;
}

export interface PlatformGraph {
  nodes: PgNode[];
  edges: PgEdge[];
}

/** Environment names across all configs, "default" first. */
export function envNames(configs: PlatformConfig[]): string[] {
  const names = new Set<string>();
  for (const c of configs) for (const e of c.environments) names.add(e.name);
  return [...names].sort((a, b) => (a === "default" ? -1 : b === "default" ? 1 : a.localeCompare(b)));
}

const RESOURCE_KINDS: Partial<Record<Binding["kind"], PgNodeKind>> = {
  bucket: "bucket",
  kv: "kv",
  database: "database",
  hyperdrive: "hyperdrive",
  vectorize: "vectorize",
  ai: "ai",
  "durable-object": "durable-object",
  mount: "mount",
  other: "other",
};

/** One environment's topology across every config. A config that doesn't
 *  declare the selected environment doesn't deploy there — it is left out
 *  (wrangler env blocks don't inherit, so there is nothing to show). */
export function buildPlatformGraph(configs: PlatformConfig[], env: string): PlatformGraph {
  const nodes = new Map<string, PgNode>();
  const edges: PgEdge[] = [];
  const edgeSeen = new Set<string>();
  const addEdge = (from: string, to: string, label: string) => {
    const key = `${from}->${to}#${label}`;
    if (edgeSeen.has(key)) return;
    edgeSeen.add(key);
    edges.push({ from, to, label });
  };
  const ensure = (id: string, make: () => PgNode): PgNode => {
    let node = nodes.get(id);
    if (!node) {
      node = make();
      nodes.set(id, node);
    }
    return node;
  };

  const scopes: Array<{ config: PlatformConfig; scope: PlatformEnv }> = [];
  for (const c of configs) {
    const scope = c.environments.find((e) => e.name === env);
    if (scope) scopes.push({ config: c, scope });
  }

  // Service identity is per platform — a Cloudflare worker and a Vercel app
  // that happen to share a name are different services, while a service
  // binding's target is a worker on the same platform as the config.
  const svcId = (platform: string, service: string) => `svc:${platform}:${service}`;
  // What the config actually deploys as in this environment: the env block's
  // name override, or wrangler's `<service>-<env>` convention for non-default
  // environments (service bindings reference that deployed name).
  const deployedName = (config: PlatformConfig, scope: PlatformEnv): string =>
    scope.serviceName ??
    (config.platform === "cloudflare" && scope.name !== "default" ? `${config.service}-${scope.name}` : config.service);

  // Services first, so a service binding can tell "internal" from "external".
  for (const { config, scope } of scopes) {
    const name = deployedName(config, scope);
    ensure(svcId(config.platform, name), () => ({
      id: svcId(config.platform, name),
      kind: "service",
      label: name,
      sub: config.platform + (config.runtime ? ` · ${config.runtime}` : ""),
      crons: scope.crons,
    }));
  }

  for (const { config, scope } of scopes) {
    const svc = svcId(config.platform, deployedName(config, scope));
    for (const b of scope.bindings) {
      if (b.kind === "service") {
        const target = svcId(config.platform, b.target || b.name);
        ensure(target, () => ({
          id: target,
          kind: "service",
          label: b.target || b.name,
          sub: "service",
          crons: [],
          external: true,
        }));
        addEdge(svc, target, b.name);
      } else if (b.kind === "queue") {
        const q = b.target || b.name;
        ensure(`queue:${q}`, () => ({ id: `queue:${q}`, kind: "queue", label: q, sub: "queue", crons: [] }));
        addEdge(svc, `queue:${q}`, b.name);
      } else if (b.kind === "queue-consumer") {
        const q = b.name;
        ensure(`queue:${q}`, () => ({ id: `queue:${q}`, kind: "queue", label: q, sub: "queue", crons: [] }));
        addEdge(`queue:${q}`, svc, "consumer");
        if (b.target) {
          ensure(`queue:${b.target}`, () => ({
            id: `queue:${b.target}`,
            kind: "queue",
            label: b.target!,
            sub: "dead letter",
            crons: [],
          }));
          addEdge(`queue:${q}`, `queue:${b.target}`, "DLQ");
        }
      } else {
        const kind = RESOURCE_KINDS[b.kind] ?? "other";
        // Hyperdrive targets are opaque 32-hex config ids — the binding name is
        // the meaningful label there; everything else is named by its target.
        const label = kind === "hyperdrive" ? b.name : b.target || b.name;
        const id = `${kind}:${b.target || b.name}`;
        ensure(id, () => ({ id, kind, label, sub: b.kind, crons: [] }));
        addEdge(svc, id, b.name);
      }
    }
    if (scope.routes.length > 0) {
      ensure("internet", () => ({ id: "internet", kind: "internet", label: "Internet", sub: "", crons: [] }));
      const first = scope.routes[0].pattern;
      const label = scope.routes.length > 1 ? `${first} +${scope.routes.length - 1}` : first;
      addEdge("internet", svc, label);
    }
  }

  return { nodes: [...nodes.values()], edges };
}
