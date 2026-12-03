// Project architecture model over declared IaC, grouped the way the project is
// actually structured: provider ⊃ module instance ⊃ (network ⊃) resources.
//
// A module-based Terraform repo (envs/* calling modules/*) is the common shape,
// and its primary grouping axis is the MODULE: each `module "x"` call becomes a
// box whose contents are the resources of the module's source directory,
// recursively. Cross-module references (the env stack's wiring between module
// calls) become box-to-box edges, so the entry→compute→data flow reads
// left-to-right. One ROOT stack is drawn at a time (an env); environments are
// switched, never merged into one canvas.
//
// Wiring resources — IAM bindings/members, secret versions, API enablement and
// utility-provider helpers (random/null/…) — hold the architecture together but
// aren't part of its shape, so they're flagged `glue` and hidden by default
// (the view offers a toggle; boxes show how many they hide).
//
// Tool/provider-agnostic: shared model = the containment tree + role categories;
// provider specifics live only in the pattern tables. Declared-only: this sees
// what the repository declares — resources managed outside IaC are invisible
// (honest scope, stated in the UI hint).

export type ArchCategory =
  | "network"
  | "subnet"
  | "compute"
  | "serverless"
  | "database"
  | "cache"
  | "storage"
  | "queue"
  | "lb"
  | "dns"
  | "cdn"
  | "gateway"
  | "security"
  | "monitoring"
  | "module"
  | "other";

// First match wins; containers (network/subnet) first, then the more specific
// service families, then broad compute. Patterns cover Terraform types
// (aws_* / google_* / azurerm_*) and CloudFormation types (AWS::*) in one table —
// adding a provider means adding patterns, not a new code path.
const CATEGORY_PATTERNS: Array<[ArchCategory, RegExp]> = [
  ["network", /^(aws_vpc$|google_compute_network$|azurerm_virtual_network$|AWS::EC2::VPC$)/],
  ["subnet", /^(aws_subnet$|google_compute_subnetwork$|azurerm_subnet$|AWS::EC2::Subnet$)/],
  [
    "serverless",
    /^(aws_lambda_|google_cloud_run|google_cloudfunctions|azurerm_(linux_|windows_)?function_app|AWS::Lambda::|AWS::Serverless::)/,
  ],
  [
    "database",
    /^(aws_db_|aws_rds_|aws_dynamodb_|aws_redshift_|google_sql_|google_firestore_|google_bigtable_|google_spanner_|azurerm_(postgresql|mysql|mssql|cosmosdb)_|AWS::RDS::|AWS::DynamoDB::)/,
  ],
  ["cache", /^(aws_elasticache_|google_redis_|google_memcache_|azurerm_redis_|AWS::ElastiCache::)/],
  ["storage", /^(aws_s3_|aws_efs_|google_storage_|google_filestore_|azurerm_storage_|AWS::S3::|AWS::EFS::)/],
  [
    "queue",
    /^(aws_sqs_|aws_sns_|aws_kinesis_|aws_mq_|google_pubsub_|azurerm_servicebus_|azurerm_eventhub|AWS::SQS::|AWS::SNS::|AWS::Kinesis)/,
  ],
  [
    "lb",
    /^(aws_lb|aws_alb|aws_elb|google_compute_backend_service|google_compute_url_map|google_compute_target_|google_compute_(global_)?forwarding_rule|google_compute_(global_)?address|azurerm_lb|azurerm_application_gateway|AWS::ElasticLoadBalancing)/,
  ],
  ["dns", /^(aws_route53_|google_dns_|azurerm_dns_|azurerm_private_dns_|cloudflare_record|AWS::Route53::)/],
  ["cdn", /^(aws_cloudfront_|google_compute_backend_bucket|azurerm_cdn_|AWS::CloudFront::)/],
  ["gateway", /^(aws_api_gateway|aws_apigatewayv2_|google_api_gateway_|azurerm_api_management|AWS::ApiGateway)/],
  [
    "compute",
    /^(aws_instance|aws_launch_|aws_autoscaling_|aws_ecs_|aws_eks_|google_compute_instance|google_container_|azurerm_(linux|windows)_virtual_machine|azurerm_kubernetes_|kubernetes_|AWS::EC2::Instance|AWS::ECS::|AWS::EKS::|AWS::AutoScaling::)/,
  ],
  [
    "security",
    /^(aws_iam_|aws_security_group|aws_kms_|aws_secretsmanager_|google_service_account|google_project_iam|google_kms_|google_secret_manager_|azurerm_key_vault|azurerm_role_|AWS::IAM::|AWS::KMS::|AWS::EC2::SecurityGroup)/,
  ],
  [
    "monitoring",
    /^(aws_cloudwatch_|google_monitoring_|google_logging_|azurerm_monitor_|azurerm_log_analytics|datadog_|AWS::CloudWatch::|AWS::Logs::)/,
  ],
];

export function classify(type: string, mode: string): ArchCategory {
  if (mode === "module") return "module";
  for (const [cat, re] of CATEGORY_PATTERNS) if (re.test(type)) return cat;
  return "other";
}

// Wiring, not architecture: permission grants, secret payload versions, API
// enablement, and utility-provider helpers. They typically outnumber the real
// shape (a dozen *_iam_member around five services) and drown it. Pattern table,
// provider-spanning, like CATEGORY_PATTERNS.
const GLUE_PATTERNS: RegExp[] = [
  /_iam_(member|binding|policy|audit_config)$/,
  /^aws_iam_(role_policy|policy_attachment|role_policy_attachment|user_policy|user_policy_attachment|group_policy|group_policy_attachment)$/,
  /^google_project_service$/,
  /_secret_version$/,
  /^(random_|null_resource$|time_|tls_|local_file$|archive_file$)/,
];
export const isGlue = (type: string): boolean => GLUE_PATTERNS.some((re) => re.test(type));

// Providers that exist to generate helper values, not cloud infrastructure —
// they never get a provider box of their own.
export const UTILITY_PROVIDERS = new Set([
  "random",
  "null",
  "time",
  "tls",
  "local",
  "archive",
  "external",
  "module",
  "other",
]);

// Structural input shape — a subset of IacStack so the webview's mirrored types
// pass straight in.
export interface ArchStackInput {
  name: string;
  file: string;
  resources: Array<{
    id: string;
    type: string;
    name: string;
    provider: string;
    mode: string;
    dependsOn: string[];
    source?: string;
  }>;
}

/** Resolve a module call's local `source` against its stack directory:
 *  ("infra/envs/stg", "../../modules/x") → "infra/modules/x". Registry sources
 *  and paths escaping the project return null (nothing to link). Pure string
 *  path math — no filesystem. */
export function resolveDir(base: string, source: string): string | null {
  if (!source.startsWith("./") && !source.startsWith("../")) return null;
  const parts = (base === "." || base === "" ? [] : base.split("/")).concat(source.split("/"));
  const out: string[] = [];
  for (const p of parts) {
    if (p === "." || p === "") continue;
    if (p === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(p);
  }
  return out.join("/") || ".";
}

/** The entry-point stacks: ones no other stack consumes as a module source.
 *  These are what a person deploys (typically environments); module-definition
 *  directories are drawn inside them, not on their own. When nothing references
 *  anything (flat repos, CloudFormation), every stack is a root. */
export function rootStacks<S extends ArchStackInput>(stacks: S[]): S[] {
  const consumed = new Set<string>();
  for (const s of stacks) {
    for (const r of s.resources) {
      if (r.mode === "module" && r.source) {
        const dir = resolveDir(s.file, r.source);
        if (dir !== null) consumed.add(dir);
      }
    }
  }
  const roots = stacks.filter((s) => !consumed.has(s.file));
  return roots.length ? roots : stacks;
}

/** A drawable leaf resource. */
export interface ArchNode {
  /** Unique per module *instance*: `<root>::module.a::resource.id` — the same
   *  module source instantiated twice draws twice, like the deployed reality. */
  id: string;
  /** The address within its declaring stack (detail lookup). */
  resourceId: string;
  stackFile: string;
  name: string;
  type: string;
  provider: string;
  category: ArchCategory;
  /** Wiring (IAM grants etc.) — hidden by default in the view. */
  glue: boolean;
  /** Enclosing box id (module / network / subnet); undefined = top level. */
  parent?: string;
}

/** An enclosing box: a module instance, or a network boundary inside one. */
export interface ArchBox {
  id: string;
  kind: "module" | "network" | "subnet";
  name: string;
  type: string;
  resourceId: string;
  stackFile: string;
  /** Module boxes: dominant cloud of their contents (undefined = none). */
  provider?: string;
  parent?: string;
  /** Direct glue nodes hidden inside when the toggle is off. */
  glueCount: number;
}

export interface ArchEdge {
  from: string;
  to: string;
}

export interface Architecture {
  /** Distinct cloud providers among top-level entities — each becomes a top box.
   *  Utility providers (random/null/…) never appear. */
  providers: string[];
  boxes: ArchBox[];
  nodes: ArchNode[];
  edges: ArchEdge[];
  /** Total glue nodes (for the view's toggle label). */
  glueTotal: number;
}

/** Build the architecture of ONE root stack, expanding its module calls into
 *  boxes filled with the source stack's resources (recursively, cycle-safe).
 *  Same-stack references become edges; references that express containment
 *  (a resource → its subnet/network) become box membership instead; references
 *  to module calls become edges to the module box. Data sources are not drawn
 *  and never parent anything (a data subnet must not swallow a resource). */
export function buildArchitecture(root: ArchStackInput, all: ArchStackInput[]): Architecture {
  const byFile = new Map(all.map((s) => [s.file, s]));
  const nodes: ArchNode[] = [];
  const boxes: ArchBox[] = [];
  const edges: ArchEdge[] = [];

  const expand = (stack: ArchStackInput, prefix: string, parent: string | undefined, visited: Set<string>) => {
    // Categories only for drawn modes (managed/module): data must never become
    // a parent or an edge endpoint.
    const catOf = new Map<string, ArchCategory>();
    for (const r of stack.resources) if (r.mode !== "data") catOf.set(r.id, classify(r.type, r.mode));
    const qual = (rid: string) => `${prefix}::${rid}`;

    for (const r of stack.resources) {
      if (r.mode === "data") continue;
      const id = qual(r.id);

      if (r.mode === "module") {
        const dir = r.source ? resolveDir(stack.file, r.source) : null;
        const target = dir !== null ? byFile.get(dir) : undefined;
        if (target && !visited.has(target.file)) {
          boxes.push({
            id,
            kind: "module",
            name: r.name,
            type: "module",
            resourceId: r.id,
            stackFile: stack.file,
            parent,
            glueCount: 0,
          });
          expand(target, id, id, new Set([...visited, target.file]));
        } else {
          // Registry/external source (or a cycle): the contents aren't in the
          // repo, so the call stays visible as a leaf instead of an empty box.
          nodes.push({
            id,
            resourceId: r.id,
            stackFile: stack.file,
            name: r.name,
            type: r.source ?? "module",
            provider: "module",
            category: "module",
            glue: false,
            parent,
          });
        }
        continue;
      }

      const cat = catOf.get(r.id) ?? "other";
      if (cat === "network" || cat === "subnet") {
        const parentNet = cat === "subnet" ? r.dependsOn.find((d) => catOf.get(d) === "network") : undefined;
        boxes.push({
          id,
          kind: cat,
          name: r.name,
          type: r.type,
          resourceId: r.id,
          stackFile: stack.file,
          provider: r.provider,
          parent: parentNet ? qual(parentNet) : parent,
          glueCount: 0,
        });
        continue;
      }

      const subnetRef = r.dependsOn.find((d) => catOf.get(d) === "subnet");
      const netRef = r.dependsOn.find((d) => catOf.get(d) === "network");
      nodes.push({
        id,
        resourceId: r.id,
        stackFile: stack.file,
        name: r.name,
        type: r.type,
        provider: r.provider,
        category: cat,
        glue: isGlue(r.type),
        parent: subnetRef ? qual(subnetRef) : netRef ? qual(netRef) : parent,
      });
    }

    // Edges: same-stack references between drawn entities. Containment refs
    // (into network/subnet boxes) are expressed by the boxes; module refs are
    // real edges (the wiring between module instances is the flow to read).
    for (const r of stack.resources) {
      if (r.mode === "data") continue;
      const from = qual(r.id);
      for (const d of r.dependsOn) {
        const cat = catOf.get(d);
        if (cat === undefined || cat === "network" || cat === "subnet") continue;
        const to = qual(d);
        if (to !== from) edges.push({ from, to });
      }
    }
  };

  expand(root, root.file, undefined, new Set([root.file]));

  // Glue counts: attributed to the nearest enclosing MODULE box — the only box
  // kind that renders the hidden-count badge, so a glue node sitting in a
  // subnet inside a module must still show up on the module's "+N".
  const boxById = new Map(boxes.map((b) => [b.id, b]));
  let glueTotal = 0;
  for (const n of nodes) {
    if (!n.glue) continue;
    glueTotal++;
    let b = n.parent ? boxById.get(n.parent) : undefined;
    while (b && b.kind !== "module") b = b.parent ? boxById.get(b.parent) : undefined;
    if (b) b.glueCount++;
  }

  // A module box's provider = the dominant cloud among the non-glue resources
  // anywhere inside it — counting both leaf nodes AND nested network/subnet
  // boxes (a pure-networking module has no leaf resources, only a VPC box, and
  // must still read as its cloud). Counted up the ancestor chain.
  const counts = new Map<string, Map<string, number>>();
  const bumpChain = (parent: string | undefined, provider: string) => {
    for (let b = parent ? boxById.get(parent) : undefined; b; b = b.parent ? boxById.get(b.parent) : undefined) {
      const m = counts.get(b.id) ?? new Map<string, number>();
      m.set(provider, (m.get(provider) ?? 0) + 1);
      counts.set(b.id, m);
    }
  };
  for (const n of nodes) {
    if (!n.glue && !UTILITY_PROVIDERS.has(n.provider)) bumpChain(n.parent, n.provider);
  }
  for (const b of boxes) {
    if (b.kind !== "module" && b.provider && !UTILITY_PROVIDERS.has(b.provider)) bumpChain(b.parent, b.provider);
  }
  for (const b of boxes) {
    if (b.kind !== "module") continue;
    let best: string | undefined,
      bestN = 0;
    for (const [p, c] of counts.get(b.id) ?? [])
      if (c > bestN) {
        best = p;
        bestN = c;
      }
    b.provider = best;
  }

  // Providers: clouds of the top-level entities, first-seen order.
  const providers: string[] = [];
  const see = (p?: string) => {
    if (p && !UTILITY_PROVIDERS.has(p) && !providers.includes(p)) providers.push(p);
  };
  for (const b of boxes) if (!b.parent) see(b.provider);
  for (const n of nodes) if (!n.parent && !n.glue) see(n.provider);

  return { providers, boxes, nodes, edges, glueTotal };
}

/* ----------------------------------------------- provider context (project…) */

// Provider-block attributes that identify the deployment target, per cloud —
// shown on the provider box when they resolve. AWS account ids don't live in
// code, so AWS only ever yields a region.
const CONTEXT_ATTRS: Record<string, string[]> = {
  google: ["project", "region"],
  aws: ["region"],
  azure: ["subscription_id"],
};
// Provider block labels → the arch provider keys (same normalization as
// resource types: azurerm_* → azure).
const PROVIDER_BLOCK_ALIAS: Record<string, string> = {
  azurerm: "azure",
  azuread: "azure",
  "google-beta": "google",
};

export interface ContextStackInput {
  providerConfigs?: Array<{ provider: string; attrs: Record<string, string> }>;
  variables?: Array<{ name: string; default?: string }>;
  tfvars?: Record<string, string>;
}

// A value we can show as-is: no interpolation and no reference left in it.
const isContextLiteral = (s: string) => !/\$\{|\b(var|local|data|module)\./.test(s);

/** Deployment-target facts (GCP project/region, …) resolved from one stack's
 *  declarations only: a provider attribute that is a literal, or a `var.x`
 *  whose value is in the stack's tfvars (preferred — that's where per-env
 *  values live) or the variable's default. Values supplied only at runtime
 *  (-var / TF_VAR_* / CI) don't exist in the repo and are honestly omitted. */
export function resolveProviderContexts(stack: ContextStackInput): Map<string, Array<[string, string]>> {
  const defaults = new Map((stack.variables ?? []).map((v) => [v.name, v.default]));
  const tfvars = stack.tfvars ?? {};
  const resolve = (raw: string): string | undefined => {
    const m = /^var\.([A-Za-z_][\w-]*)$/.exec(raw.trim());
    if (m) {
      const v = tfvars[m[1]] ?? defaults.get(m[1]);
      return v !== undefined && isContextLiteral(v) ? v : undefined;
    }
    return isContextLiteral(raw) ? raw : undefined;
  };

  const out = new Map<string, Array<[string, string]>>();
  for (const pc of stack.providerConfigs ?? []) {
    const key = PROVIDER_BLOCK_ALIAS[pc.provider] ?? pc.provider;
    const wanted = CONTEXT_ATTRS[key];
    if (!wanted) continue;
    const facts = out.get(key) ?? [];
    for (const attr of wanted) {
      if (facts.some(([k]) => k === attr)) continue; // first resolving block wins
      const raw = pc.attrs[attr];
      if (!raw) continue;
      const value = resolve(raw);
      if (value) facts.push([attr, value]);
    }
    if (facts.length) out.set(key, facts);
  }
  return out;
}
