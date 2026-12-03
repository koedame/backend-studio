import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { assertTrusted } from "./trust.ts";

const execFileP = promisify(execFile);
/** Every docker invocation goes through here, so none can run in an untrusted workspace. */
const run = ((...args: Parameters<typeof execFileP>) => {
  assertTrusted();
  return execFileP(...args);
}) as typeof execFileP;

export interface Container {
  id: string;
  name: string;
  image: string;
  ports: string;
  state: string; // "running" | "exited" | …
  status: string; // e.g. "Up 3 minutes"
  service: string; // com.docker.compose.service label, "" if not from compose
  cpu?: string; // e.g. "2.30%"
  memory?: string; // e.g. "128MiB / 1.94GiB"
  /** Compose profiles, for a not-yet-created service row (state "absent"). */
  profiles?: string[];
}

export interface DockerNetwork {
  name: string;
  driver: string;
  scope: string;
}
export interface DockerVolume {
  name: string;
  driver: string;
  mountpoint: string;
}
export interface DockerImage {
  repository: string;
  tag: string;
  id: string;
  size: string;
}

export type ContainerAction = "start" | "stop" | "restart";

/** The lifecycle verbs we run. The webview message payload is untyped at
 *  runtime, so the action is checked against this set (not just the TS type)
 *  before it becomes a docker subcommand — a forged message can't pass e.g.
 *  "rm". */
const CONTAINER_ACTIONS: ReadonlySet<string> = new Set<ContainerAction>(["start", "stop", "restart"]);

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

function jsonLines(stdout: string): Array<Record<string, unknown>> {
  return stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => JSON.parse(s) as Record<string, unknown>);
}

const str = (v: unknown) => (v == null ? "" : String(v));

/** Read one value out of docker's comma-joined "k=v,k=v" label string. */
function labelValue(labels: string, key: string): string {
  for (const pair of labels.split(",")) {
    const eq = pair.indexOf("=");
    if (eq > 0 && pair.slice(0, eq) === key) return pair.slice(eq + 1);
  }
  return "";
}

export function parsePs(stdout: string): Container[] {
  return jsonLines(stdout).map((o) => ({
    id: str(o.ID),
    name: str(o.Names ?? o.Name),
    image: str(o.Image),
    ports: str(o.Ports),
    state: str(o.State).toLowerCase(),
    status: str(o.Status),
    service: labelValue(str(o.Labels), "com.docker.compose.service"),
  }));
}

export function parseStats(stdout: string): Record<string, { cpu: string; memory: string }> {
  const out: Record<string, { cpu: string; memory: string }> = {};
  for (const o of jsonLines(stdout)) {
    const name = str(o.Name ?? o.Container);
    if (name) out[name] = { cpu: str(o.CPUPerc), memory: str(o.MemUsage) };
  }
  return out;
}

const PROJECT_RE = /^[a-z0-9][a-z0-9_.-]*$/;

/** `--filter label=com.docker.compose.project=<project>` args (validated), or
 *  none when no project — so commands stay scoped and never list the whole host. */
function projectFilter(project?: string): string[] {
  if (!project) return [];
  if (!PROJECT_RE.test(project)) throw new Error(`Invalid compose project: ${project}`);
  return ["--filter", `label=com.docker.compose.project=${project}`];
}

/** `docker ps` args, scoped to a Compose project when given so only that
 *  project's containers are listed (never the whole host). */
export function psArgs(project?: string): string[] {
  return ["ps", "-a", "--no-trunc", "--format", "{{json .}}", ...projectFilter(project)];
}

export async function listContainers(project?: string): Promise<Container[]> {
  // `docker ps` and `docker stats` are independent (stats keys by name), so run
  // them concurrently — stats is the slow one and otherwise blocks the list.
  // `docker stats` fails when nothing is running; the container list is still useful.
  const [psRes, statsRes] = await Promise.all([
    run("docker", psArgs(project)),
    run("docker", ["stats", "--no-stream", "--format", "{{json .}}"]).catch(() => ({ stdout: "" })),
  ]);
  const containers = parsePs(psRes.stdout);
  const stats = parseStats(statsRes.stdout);
  for (const c of containers) {
    const s = stats[c.name];
    if (s) {
      c.cpu = s.cpu;
      c.memory = s.memory;
    }
  }
  return containers;
}

/** Resolve a container reference (full id or name, as the lists show them) to the
 *  full id of a container that belongs to `containers`, or undefined. Anything not
 *  in the list — including other containers on the same host — is rejected. Pure. */
export function resolveProjectContainer(id: string, containers: readonly Container[]): string | undefined {
  const hit = containers.find((c) => c.id === id || c.name.split(",").includes(id));
  return hit?.id;
}

/** The id to hand to docker, checked against the project's own containers so a
 *  forged message can't act on or read containers outside the Compose project. */
async function projectContainerId(id: string, project: string): Promise<string> {
  if (!ID_RE.test(id)) throw new Error(`Invalid container id: ${id}`);
  const resolved = resolveProjectContainer(id, await psList(project));
  if (!resolved) throw new Error(`Container is not part of the project: ${id}`);
  return resolved;
}

export async function containerAction(id: string, action: ContainerAction, project: string): Promise<void> {
  if (!ID_RE.test(id)) throw new Error(`Invalid container id: ${id}`);
  if (!CONTAINER_ACTIONS.has(action)) throw new Error(`Invalid container action: ${action}`);
  await run("docker", [action, await projectContainerId(id, project)]);
}

/** Bring up a compose service that has no container yet — `docker compose up -d
 *  <service>` creates and starts it (and its deps). Used by the "not created"
 *  rows. Service / project are validated before reaching the shell; it runs from
 *  the project root so the compose file's relative paths and .env resolve. */
export async function composeUp(opts: {
  rootFs: string;
  composeFile: string;
  project?: string;
  service: string;
}): Promise<void> {
  if (!ID_RE.test(opts.service)) throw new Error(`Invalid service: ${opts.service}`);
  const args = ["compose", "-f", opts.composeFile];
  if (opts.project) {
    if (!PROJECT_RE.test(opts.project)) throw new Error(`Invalid compose project: ${opts.project}`);
    args.push("-p", opts.project);
  }
  args.push("up", "-d", opts.service);
  await run("docker", args, { cwd: opts.rootFs });
}

/** Where `docker` commands go: the current docker context, or `DOCKER_HOST` when
 *  that overrides it. `remote` is true unless the endpoint is a local socket, so
 *  the UI can say which machine a stop / restart will hit. */
export interface DockerTarget {
  context: string;
  host: string;
  remote: boolean;
}

/** Classify a docker endpoint: only a unix socket / Windows named pipe is local. */
export function isLocalDockerHost(host: string): boolean {
  return host === "" || host.startsWith("unix://") || host.startsWith("npipe://");
}

/** Parse `docker context inspect` JSON (an array with the current context). */
export function parseContextInspect(stdout: string): { context: string; host: string } {
  const [ctx] = JSON.parse(stdout) as Array<{ Name?: string; Endpoints?: { docker?: { Host?: string } } }>;
  return { context: str(ctx?.Name) || "default", host: str(ctx?.Endpoints?.docker?.Host) };
}

export async function dockerTarget(env: NodeJS.ProcessEnv = process.env): Promise<DockerTarget> {
  const { stdout } = await run("docker", ["context", "inspect"]);
  const current = parseContextInspect(stdout);
  // DOCKER_HOST beats the context, whatever its name says.
  const host = env.DOCKER_HOST || current.host;
  return { context: env.DOCKER_HOST ? "DOCKER_HOST" : current.context, host, remote: !isLocalDockerHost(host) };
}

/** Lightweight container list (no stats) — fast enough for a picker like the logs
 *  sidebar, which doesn't need CPU/memory. */
export async function psList(project?: string): Promise<Container[]> {
  const { stdout } = await run("docker", psArgs(project));
  return parsePs(stdout);
}

export interface LogLine {
  ts: string;
  text: string;
  stream: "out" | "err";
}

/** Parse `docker logs --timestamps` output (captured per stream by execFile) into
 *  time-ordered lines. The RFC3339 timestamp prefix is lexically sortable, so
 *  merging stdout+stderr and sorting by it restores the interleaving the separate
 *  pipes lose. Pure → unit-testable. */
export function parseLogs(stdout: string, stderr: string): LogLine[] {
  const lines = (s: string, stream: "out" | "err"): LogLine[] =>
    s
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const sp = line.indexOf(" ");
        return sp > 0 ? { ts: line.slice(0, sp), text: line.slice(sp + 1), stream } : { ts: "", text: line, stream };
      });
  return [...lines(stdout, "out"), ...lines(stderr, "err")].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
}

/** Last `tail` log lines of a project container (read-only). Id is validated and
 *  matched against the project's containers before it reaches docker. */
export async function containerLogs(id: string, project: string, tail = 200): Promise<LogLine[]> {
  const target = await projectContainerId(id, project);
  const { stdout, stderr } = await run("docker", ["logs", "--tail", String(tail), "--timestamps", target]);
  return parseLogs(stdout, stderr);
}

/** Compose-labeled networks for the project (the host's other networks are not listed). */
export async function listNetworks(project?: string): Promise<DockerNetwork[]> {
  const { stdout } = await run("docker", ["network", "ls", "--format", "{{json .}}", ...projectFilter(project)]);
  return jsonLines(stdout).map((o) => ({ name: str(o.Name), driver: str(o.Driver), scope: str(o.Scope) }));
}

/** Compose-labeled named volumes for the project (the host's other volumes are not listed). */
export async function listVolumes(project?: string): Promise<DockerVolume[]> {
  const { stdout } = await run("docker", ["volume", "ls", "--format", "{{json .}}", ...projectFilter(project)]);
  return jsonLines(stdout).map((o) => ({ name: str(o.Name), driver: str(o.Driver), mountpoint: str(o.Mountpoint) }));
}

/** Map `docker system df -v` volume rows → { composeVolumeName: size } for one
 *  project. Keyed by the `com.docker.compose.volume` label (the short name as it
 *  appears in compose) so callers can match a declared volume to its disk usage.
 *  Pure → unit-testable; the live wrapper feeds it parsed JSON. */
export function volumeSizeMap(rows: Array<Record<string, unknown>>, project?: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of rows) {
    const labels = str(v.Labels);
    if (project && labelValue(labels, "com.docker.compose.project") !== project) continue;
    const name = labelValue(labels, "com.docker.compose.volume") || str(v.Name);
    const size = str(v.Size);
    if (name && size && size !== "N/A") out[name] = size;
  }
  return out;
}

/** Disk usage per project volume, from `docker system df -v`. Best-effort: that
 *  command walks volume contents (slower than `volume ls`) and may be unavailable,
 *  so a failure yields {} and volumes simply render without a size. */
export async function volumeSizes(project?: string): Promise<Record<string, string>> {
  let stdout: string;
  try {
    ({ stdout } = await run("docker", ["system", "df", "-v", "--format", "{{json .Volumes}}"]));
  } catch {
    return {};
  }
  let rows: Array<Record<string, unknown>>;
  try {
    rows = JSON.parse(stdout.trim() || "[]") as Array<Record<string, unknown>>;
  } catch {
    return {};
  }
  return volumeSizeMap(rows, project);
}

/** Images actually used by the project's containers (images carry no Compose
 *  label, so we scope by the container image refs), enriched with id/size. */
export async function listImages(usedImageRefs: string[]): Promise<DockerImage[]> {
  const used = new Set(usedImageRefs.filter(Boolean));
  if (used.size === 0) return [];
  const { stdout } = await run("docker", ["image", "ls", "--format", "{{json .}}"]);
  const seen = new Set<string>();
  const out: DockerImage[] = [];
  for (const o of jsonLines(stdout)) {
    const repository = str(o.Repository);
    const tag = str(o.Tag);
    const ref = `${repository}:${tag}`;
    if (!(used.has(ref) || used.has(repository)) || seen.has(ref)) continue;
    seen.add(ref);
    out.push({ repository, tag, id: str(o.ID), size: str(o.Size) });
  }
  return out;
}
