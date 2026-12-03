import type { Container } from "./docker";

export interface InfraService {
  name: string;
  image: string;
  ports: string[];
  dependsOn: string[];
  networks: string[];
  volumes: string[];
  /** Compose `profiles` this service belongs to. Non-empty = on-demand (not
   *  started by a plain `docker compose up`), so absence of a container is normal. */
  profiles: string[];
  /** "unknown" until the runtime overlay (docker ps) loads — the structure comes
   *  from compose.yml first, status fills in asynchronously. */
  status: "running" | "stopped" | "unknown";
}
/** A top-level named volume. `size` is its disk usage (from `docker system df`)
 *  when available; omitted when docker can't be queried. */
export interface InfraVolume {
  name: string;
  size?: string;
}
export interface InfraGraph {
  services: InfraService[];
  networks: string[];
  volumes: InfraVolume[];
}

type VolumeMount = string | { source?: string; target?: string; type?: string };
interface ComposeFile {
  services?: Record<
    string,
    {
      image?: string;
      ports?: Array<string | number>;
      depends_on?: string[] | Record<string, unknown>;
      networks?: string[] | Record<string, unknown>;
      volumes?: VolumeMount[];
      profiles?: string[];
    }
  >;
  networks?: Record<string, unknown>;
  volumes?: Record<string, unknown>;
}

/** Array → strings; map → keys; else []. Handles compose's two list/map forms. */
function normList(d: unknown): string[] {
  if (Array.isArray(d)) return d.map(String);
  if (d && typeof d === "object") return Object.keys(d);
  return [];
}

/** Named volumes a service mounts (those declared at the top level — bind mounts
 *  like `./x:/y` are skipped). */
function namedVolumes(mounts: VolumeMount[] | undefined, declared: Set<string>): string[] {
  const out = new Set<string>();
  for (const m of mounts ?? []) {
    if (typeof m === "string") {
      const source = m.split(":")[0];
      if (declared.has(source)) out.add(source);
    } else if (m && typeof m === "object" && m.source) {
      if (m.type === "volume" || declared.has(m.source)) out.add(m.source);
    }
  }
  return [...out];
}

const isUp = (c: Container) => c.state === "running" || c.status.startsWith("Up");

/** A container belongs to a service if it carries the compose service label, or
 *  (when started without it) its name matches `<project>-<service>-N` etc. */
function matchesService(c: Container, service: string): boolean {
  return (
    c.service === service || c.name === service || c.name.includes(`-${service}-`) || c.name.includes(`_${service}_`)
  );
}

/** Build the infra graph's *structure* from a parsed compose file — no docker
 *  calls, so it renders instantly. Service status is "unknown" and volumes carry
 *  no size; the runtime overlay (serviceStatuses + volume sizes) fills those in
 *  asynchronously. Pure → unit-testable. */
export function buildInfraGraph(compose: ComposeFile): InfraGraph {
  const declaredVolumes = new Set(Object.keys(compose.volumes ?? {}));
  // Compose puts services with no explicit network on an implicit `default` one.
  const declaredNetworks = Object.keys(compose.networks ?? {});
  const networks = declaredNetworks.length ? declaredNetworks : ["default"];
  const services = Object.entries(compose.services ?? {}).map(([name, def]) => {
    const svcNetworks = normList(def.networks);
    return {
      name,
      image: def.image ?? "(build)",
      ports: (def.ports ?? []).map(String),
      dependsOn: normList(def.depends_on),
      networks: svcNetworks.length ? svcNetworks : [networks[0]],
      volumes: namedVolumes(def.volumes, declaredVolumes),
      profiles: (def.profiles ?? []).map(String),
      status: "unknown" as const,
    };
  });

  return {
    services,
    networks,
    volumes: Object.keys(compose.volumes ?? {}).map((name) => ({ name })),
  };
}

/** Live overlay for the graph, fetched after the structure renders: which
 *  services are running, and each volume's disk usage. */
export type ServiceRuntimeStatus = "running" | "stopped" | "absent";
export interface InfraRuntime {
  services: Record<string, ServiceRuntimeStatus>;
  volumes: Record<string, string>;
}

/** Per-service runtime state, overlaid onto the compose-derived structure. Kept
 *  separate from buildInfraGraph so the docker query doesn't block the render.
 *  `absent` means no container exists for the service (declared in compose but
 *  never created / brought down) — it shows in the diagram but not in the Docker
 *  resource list, which only lists actual containers. `stopped` means a container
 *  exists but isn't up. */
export function serviceStatuses(compose: ComposeFile, containers: Container[]): Record<string, ServiceRuntimeStatus> {
  const out: Record<string, ServiceRuntimeStatus> = {};
  for (const name of Object.keys(compose.services ?? {})) {
    const matches = containers.filter((c) => matchesService(c, name));
    out[name] = matches.length === 0 ? "absent" : matches.some(isUp) ? "running" : "stopped";
  }
  return out;
}

/** Compose-declared services that have no container yet, as placeholder rows for
 *  the Docker resource list — so it shows the project's services (with image and
 *  profile) when the stack is down, instead of just "no containers". */
export function absentServices(
  compose: ComposeFile,
  containers: Container[],
): Array<{ name: string; image: string; profiles: string[] }> {
  return Object.entries(compose.services ?? {})
    .filter(([name]) => !containers.some((c) => matchesService(c, name)))
    .map(([name, def]) => ({ name, image: def.image ?? "(build)", profiles: (def.profiles ?? []).map(String) }));
}
