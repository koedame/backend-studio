// Infrastructure-vocabulary layer over the Terraform-vocabulary architecture:
// real infrastructure pieces are split across several Terraform resources (one
// HTTPS load balancer = forwarding rule + proxy + URL map + backend service +
// NEG + certificate + address), and their type strings are code-internal names.
// A console-style architecture diagram shows ONE node per piece, labeled with
// the product ("Cloud SQL", "HTTPS Load Balancer"), so this module aggregates
// resource nodes into components:
//
//   - ANCHOR + SATELLITES: a rule names the resource type that *is* the piece
//     (the URL map is the LB's identity; the SQL instance is the database) and
//     the types that merely detail it. Satellites join the component they're
//     actually wired to (BFS over the reference edges, same scope only), so two
//     LBs in one module don't swallow each other's parts.
//   - Everything else becomes a one-resource component labeled via
//     PRODUCT_LABELS (type → product name), falling back to a humanized type.
//   - Glue nodes (IAM members etc.) never join components — they keep their
//     own toggle.
//
// Provider-spanning pattern tables, like classify()'s — adding a provider means
// adding rules, not code paths. Pure; unit-tested directly.

import type { ArchNode, ArchBox, ArchEdge, ArchCategory } from "./iac-arch";

export interface ComponentRule {
  /** Product name shown on the node ("Cloud Load Balancing"). */
  product: string;
  /** The resource type that is the piece's identity. One component per anchor. */
  anchor: RegExp;
  /** Types that detail the anchor and fold into its node. */
  satellites: RegExp;
}

export const COMPONENT_RULES: ComponentRule[] = [
  {
    product: "Cloud Load Balancing",
    anchor: /^google_compute_url_map$/,
    satellites:
      /^google_compute_(global_forwarding_rule|forwarding_rule|target_https_proxy|target_http_proxy|backend_service|region_backend_service|backend_bucket|region_network_endpoint_group|network_endpoint_group|managed_ssl_certificate|ssl_certificate|ssl_policy|global_address|address|health_check|http_health_check)$/,
  },
  {
    product: "Elastic Load Balancing",
    anchor: /^aws_(lb|alb|elb)$/,
    satellites: /^aws_(lb|alb)_(listener|listener_rule|target_group|target_group_attachment)$/,
  },
  {
    product: "Cloud SQL",
    anchor: /^google_sql_database_instance$/,
    satellites: /^google_sql_(database|user|ssl_cert)$/,
  },
  {
    product: "Amazon RDS",
    anchor: /^(aws_db_instance|aws_rds_cluster)$/,
    satellites: /^(aws_db_(subnet_group|parameter_group|option_group)|aws_rds_cluster_instance)$/,
  },
  {
    product: "Cloud KMS",
    anchor: /^google_kms_key_ring$/,
    satellites: /^google_kms_crypto_key$/,
  },
  {
    product: "Secret Manager",
    anchor: /^google_secret_manager_secret$/,
    satellites: /^google_secret_manager_secret_version$/,
  },
  {
    product: "Secrets Manager",
    anchor: /^aws_secretsmanager_secret$/,
    satellites: /^aws_secretsmanager_secret_version$/,
  },
  {
    product: "Private Service Access",
    anchor: /^google_service_networking_connection$/,
    satellites: /^google_compute_global_address$/,
  },
  {
    product: "Workload Identity Federation",
    anchor: /^google_iam_workload_identity_pool$/,
    satellites: /^google_iam_workload_identity_pool_provider$/,
  },
  {
    product: "BigQuery",
    anchor: /^google_bigquery_dataset$/,
    satellites: /^google_bigquery_(table|dataset_access)$/,
  },
];

/** Product names for resources that stand on their own. First match wins. */
export const PRODUCT_LABELS: Array<[RegExp, string]> = [
  [/^google_cloud_run_v2_job$/, "Cloud Run job"],
  [/^google_cloud_run/, "Cloud Run"],
  [/^google_cloudfunctions/, "Cloud Functions"],
  [/^google_service_account$/, "Service Account"],
  [/^google_artifact_registry_repository$/, "Artifact Registry"],
  [/^google_storage_bucket/, "Cloud Storage"],
  [/^google_logging_project_sink$/, "Cloud Logging sink"],
  [/^google_pubsub_/, "Pub/Sub"],
  [/^google_redis_/, "Memorystore"],
  [/^google_compute_instance/, "Compute Engine"],
  [/^google_container_/, "GKE"],
  [/^google_dns_/, "Cloud DNS"],
  [/^google_compute_global_address$/, "External IP"],
  [/^aws_lambda_/, "AWS Lambda"],
  [/^aws_s3_/, "Amazon S3"],
  [/^aws_sqs_/, "Amazon SQS"],
  [/^aws_sns_/, "Amazon SNS"],
  [/^aws_dynamodb_/, "DynamoDB"],
  [/^aws_elasticache_/, "ElastiCache"],
  [/^aws_instance$/, "Amazon EC2"],
  [/^aws_ecs_/, "Amazon ECS"],
  [/^aws_eks_/, "Amazon EKS"],
  [/^aws_cloudfront_/, "CloudFront"],
  [/^aws_route53_/, "Route 53"],
  [/^aws_iam_role$/, "IAM Role"],
  [/^aws_kms_/, "AWS KMS"],
  [/^AWS::(Lambda|Serverless)::Function$/, "AWS Lambda"],
  [/^AWS::S3::/, "Amazon S3"],
  [/^AWS::SQS::/, "Amazon SQS"],
  [/^AWS::SNS::/, "Amazon SNS"],
  [/^AWS::DynamoDB::/, "DynamoDB"],
  [/^AWS::RDS::/, "Amazon RDS"],
  [/^AWS::EC2::Instance$/, "Amazon EC2"],
  [/^azurerm_(linux|windows)_virtual_machine$/, "Virtual Machine"],
  [/^azurerm_(linux_|windows_)?function_app/, "Azure Functions"],
  [/^azurerm_storage_/, "Azure Storage"],
  [/^azurerm_key_vault/, "Key Vault"],
];

/** Resources whose presence means traffic enters from the internet — the
 *  synthesized "Internet" entry node points at their component. */
export const EXTERNAL_ENTRY =
  /^(google_compute_global_forwarding_rule$|aws_(lb|alb|elb)$|aws_cloudfront_distribution$|AWS::ElasticLoadBalancingV2::LoadBalancer$|AWS::CloudFront::Distribution$|aws_apigatewayv2_api$|aws_api_gateway_rest_api$|google_api_gateway_gateway$)/;

/** "google_compute_url_map" → "compute url map" — the honest fallback when no
 *  product name is known (still better than the raw type as a TITLE; the raw
 *  type stays visible in the detail panel). */
export function humanizeType(type: string): string {
  const cut = type
    .replace(/^(aws_|google_|azurerm_|azuread_)/, "")
    .replace(/^AWS::/, "")
    .replace(/::/g, " ");
  return cut.replace(/_/g, " ");
}

export function productLabel(type: string): string {
  for (const [re, label] of PRODUCT_LABELS) if (re.test(type)) return label;
  return humanizeType(type);
}

/** One infrastructure piece: an anchor resource plus the satellites wired to it
 *  (or a single resource when nothing aggregates it). */
export interface ArchComponent {
  id: string;
  product: string;
  /** The anchor's resource name ("main", "app") — the human identity. */
  name: string;
  category: ArchCategory;
  provider: string;
  parent?: string;
  members: ArchNode[];
}

/** The nearest module-instance box up the parent chain (or undefined = the root
 *  stack itself) — the aggregation scope. A satellite inside the module's VPC
 *  box and its anchor directly in the module are the same piece, so the scope
 *  must skip over network/subnet boxes. */
export function moduleScope(parent: string | undefined, boxById: Map<string, ArchBox>): string | undefined {
  let p = parent;
  while (p) {
    const box = boxById.get(p);
    if (!box) return p;
    if (box.kind === "module") return box.id;
    p = box.parent;
  }
  return undefined;
}

/** Aggregate non-glue resource nodes into components. Satellites only join an
 *  anchor they're connected to through the reference edges (transitively via
 *  other satellites), within the same module scope; a satellite with no path
 *  joins the scope's sole component of its rule, else stands alone. */
export function aggregateComponents(
  nodes: ArchNode[],
  edges: ArchEdge[],
  boxes: ArchBox[] = [],
): { components: ArchComponent[]; memberOf: Map<string, string> } {
  const boxById = new Map(boxes.map((b) => [b.id, b]));
  const scopeOf = (n: ArchNode) => moduleScope(n.parent, boxById);
  const eligible = nodes.filter((n) => !n.glue);
  const byId = new Map(eligible.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    adj.set(e.from, [...(adj.get(e.from) ?? []), e.to]);
    adj.set(e.to, [...(adj.get(e.to) ?? []), e.from]);
  }

  const components: ArchComponent[] = [];
  const memberOf = new Map<string, string>();
  const scopeOfComp = new Map<string, string | undefined>();

  for (const rule of COMPONENT_RULES) {
    const ruleComps: ArchComponent[] = [];
    for (const anchor of eligible) {
      if (memberOf.has(anchor.id) || !rule.anchor.test(anchor.type)) continue;
      const scope = scopeOf(anchor);
      const comp: ArchComponent = {
        id: `comp:${anchor.id}`,
        product: rule.product,
        name: anchor.name,
        category: anchor.category,
        provider: anchor.provider,
        parent: anchor.parent,
        members: [anchor],
      };
      memberOf.set(anchor.id, comp.id);
      scopeOfComp.set(comp.id, scope);
      // BFS from the anchor: absorb connected satellites in the same scope.
      const queue = [anchor.id];
      while (queue.length) {
        const cur = queue.shift()!;
        for (const next of adj.get(cur) ?? []) {
          if (memberOf.has(next)) continue;
          const cand = byId.get(next);
          if (!cand || scopeOf(cand) !== scope || !rule.satellites.test(cand.type)) continue;
          memberOf.set(next, comp.id);
          comp.members.push(cand);
          queue.push(next);
        }
      }
      components.push(comp);
      ruleComps.push(comp);
    }
    // Stranded satellites (no reference path — e.g. parallel lists): join the
    // scope's only component of this rule; ambiguity keeps them standalone.
    for (const n of eligible) {
      if (memberOf.has(n.id) || !rule.satellites.test(n.type)) continue;
      const inScope = ruleComps.filter((c) => scopeOfComp.get(c.id) === scopeOf(n));
      if (inScope.length === 1) {
        memberOf.set(n.id, inScope[0].id);
        inScope[0].members.push(n);
      }
    }
  }

  for (const n of eligible) {
    if (memberOf.has(n.id)) continue;
    const comp: ArchComponent = {
      id: `comp:${n.id}`,
      product: n.category === "module" ? "Terraform module" : productLabel(n.type),
      name: n.name,
      category: n.category,
      provider: n.provider,
      parent: n.parent,
      members: [n],
    };
    memberOf.set(n.id, comp.id);
    components.push(comp);
  }
  return { components, memberOf };
}

/** When module boxes are hidden, the module-to-module wiring edges (the env's
 *  flow: lb → run → sql) would lose both endpoints. Each module box maps to its
 *  REPRESENTATIVE component — the one with the most resources inside (its main
 *  piece; ties keep declaration order) — so the flow stays drawn between the
 *  pieces themselves. A heuristic, and an honest one: the edge says "this
 *  module wires to that one", and the representative is its dominant piece. */
export function moduleRepresentatives(components: ArchComponent[], boxes: ArchBox[]): Map<string, string> {
  const boxById = new Map(boxes.map((b) => [b.id, b]));
  const best = new Map<string, ArchComponent>();
  for (const c of components) {
    const scope = moduleScope(c.parent, boxById);
    if (!scope) continue;
    const cur = best.get(scope);
    if (!cur || c.members.length > cur.members.length) best.set(scope, c);
  }
  const out = new Map<string, string>();
  for (const [boxId, comp] of best) out.set(boxId, comp.id);
  return out;
}

/** Contract resource-level edges to component-level: intra-component edges
 *  vanish, parallel edges dedupe. Ids not in `memberOf` (glue when shown) pass
 *  through unchanged. */
export function contractEdges(edges: ArchEdge[], memberOf: Map<string, string>): ArchEdge[] {
  const seen = new Set<string>();
  const out: ArchEdge[] = [];
  for (const e of edges) {
    const from = memberOf.get(e.from) ?? e.from;
    const to = memberOf.get(e.to) ?? e.to;
    if (from === to) continue;
    const key = `${from} ${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from, to });
  }
  return out;
}

/** The parent chain with module boxes skipped — used when the module-structure
 *  toggle is off, so entities lift out of the (hidden) code-grouping boxes while
 *  staying inside real infrastructure boxes (VPC / subnet). */
export function liftedParent(parent: string | undefined, boxById: Map<string, ArchBox>): string | undefined {
  let p = parent;
  while (p) {
    const box = boxById.get(p);
    if (!box) return p;
    if (box.kind !== "module") return p;
    p = box.parent;
  }
  return undefined;
}
