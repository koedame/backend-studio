// Webview-side mirror of src/platform.ts's model (the platform.list payload),
// shared by the Platform config screen and the deploy-topology graph.

export type Platform = "cloudflare" | "vercel" | "fly";
export type BindingKind =
  | "database"
  | "kv"
  | "bucket"
  | "queue"
  | "queue-consumer"
  | "service"
  | "hyperdrive"
  | "durable-object"
  | "ai"
  | "vectorize"
  | "mount"
  | "other";
export interface Binding {
  kind: BindingKind;
  name: string;
  target?: string;
}
export interface PlatformRoute {
  pattern: string;
  detail?: string;
}
export interface WorkerSecret {
  name: string;
  value: string;
  inLocal: boolean;
  inTemplate: boolean;
}
export interface PlatformEnv {
  name: string;
  /** Deploy-name override (`[env.<x>] name = …` in wrangler). */
  serviceName?: string;
  bindings: Binding[];
  routes: PlatformRoute[];
  crons: string[];
  vars: [string, string][];
  secrets: WorkerSecret[];
}
export interface PlatformConfig {
  platform: Platform;
  file: string;
  service: string;
  runtime: string;
  environments: PlatformEnv[];
}
