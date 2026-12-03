// Unified Infrastructure-as-Code model. Terraform (HCL/JSON) and CloudFormation
// (YAML/JSON) describe the same thing — declared cloud resources with inputs,
// outputs and dependencies — so both adapters map onto one `IacStack`. The
// webview renders the stack as a dependency graph, a grouped resource list and an
// inputs/outputs view, all read-only.

import { scanBlocks, topLevelAttrs, extractRefs } from "./iac-hcl.ts";
import { cfnReferences } from "./iac-cfn.ts";

export type IacTool = "terraform" | "cloudformation";
/** managed = a created resource; data = a read-only lookup (Terraform `data`);
 *  module = a reusable Terraform module instance. */
export type IacMode = "managed" | "data" | "module";

export interface IacResource {
  /** Stable address used as the graph node id and dependency target. Terraform:
   *  "aws_instance.web" / "data.aws_ami.x" / "module.vpc". CFN: the logical id. */
  id: string;
  /** Resource type. Terraform: "aws_instance". CFN: "AWS::Lambda::Function". */
  type: string;
  /** Short name. Terraform: the second label. CFN: the logical id. */
  name: string;
  /** Cloud/provider derived from the type ("aws", "google", "azure", …). */
  provider: string;
  mode: IacMode;
  /** Ids of resources this one depends on (gated to declared resources). */
  dependsOn: string[];
  /** A module call's `source` (Terraform): a local path ("../modules/x") links
   *  the call to the stack it instantiates; registry sources stay opaque. */
  source?: string;
}
export interface IacVariable {
  name: string;
  type?: string;
  default?: string;
  description?: string;
}
export interface IacOutput {
  name: string;
  value?: string;
  description?: string;
}
/** A `provider "google" { … }` block: its label and top-level attributes (raw
 *  values — may be literals or `var.x` references the consumer resolves). */
export interface IacProviderConfig {
  provider: string;
  attrs: Record<string, string>;
}

export interface IacStack {
  tool: IacTool;
  /** Display name: the module directory (Terraform) or the template basename (CFN). */
  name: string;
  /** Project-relative path: the directory (Terraform) or the file (CFN). */
  file: string;
  resources: IacResource[];
  variables: IacVariable[];
  outputs: IacOutput[];
  /** Provider blocks declared in this stack (deployment-target facts live here:
   *  GCP project/region, AWS region, Azure subscription). */
  providerConfigs: IacProviderConfig[];
  /** Variable values from the stack dir's terraform.tfvars / *.auto.tfvars —
   *  where per-env values like project_id usually live. */
  tfvars?: Record<string, string>;
}

/** Map a Terraform resource/data type to a provider key. The type's prefix before
 *  the first `_` is the provider; a few are normalized to a friendlier label. */
const TF_PROVIDER_ALIAS: Record<string, string> = {
  azurerm: "azure",
  azuread: "azure",
  google: "google",
  googleworkspace: "google",
};
export function terraformProvider(type: string): string {
  const prefix = type.split("_")[0] || "other";
  return TF_PROVIDER_ALIAS[prefix] ?? prefix;
}

/** Build one Terraform stack from all .tf / .tf.json bodies in a module directory.
 *  HCL files are scanned for blocks; .tf.json files contribute their parsed object.
 *  Resource/data/module references are gated against declared ids so only real
 *  dependencies become edges. */
export function terraformStack(name: string, file: string, files: Array<{ text: string; json?: unknown }>): IacStack {
  const resources: IacResource[] = [];
  const variables: IacVariable[] = [];
  const outputs: IacOutput[] = [];
  const providerConfigs: IacProviderConfig[] = [];
  // (id → refs found in its body) collected first, gated after all ids are known.
  const pendingRefs = new Map<string, string[]>();

  const addResource = (mode: IacMode, type: string, shortName: string, id: string, refs: string[], source?: string) => {
    resources.push({
      id,
      type,
      name: shortName,
      provider: mode === "module" ? "module" : terraformProvider(type),
      mode,
      dependsOn: [],
      ...(source ? { source } : {}),
    });
    pendingRefs.set(id, refs);
  };

  for (const f of files) {
    if (f.json !== undefined) {
      mergeTfJson(f.json, addResource, variables, outputs, providerConfigs);
      continue;
    }
    for (const b of scanBlocks(f.text)) {
      if (b.type === "resource" && b.labels.length >= 2) {
        addResource("managed", b.labels[0], b.labels[1], `${b.labels[0]}.${b.labels[1]}`, extractRefs(b.body));
      } else if (b.type === "data" && b.labels.length >= 2) {
        addResource("data", b.labels[0], b.labels[1], `data.${b.labels[0]}.${b.labels[1]}`, extractRefs(b.body));
      } else if (b.type === "module" && b.labels.length >= 1) {
        addResource(
          "module",
          "module",
          b.labels[0],
          `module.${b.labels[0]}`,
          extractRefs(b.body),
          topLevelAttrs(b.body).source,
        );
      } else if (b.type === "variable" && b.labels.length >= 1) {
        const a = topLevelAttrs(b.body);
        variables.push({ name: b.labels[0], type: a.type, default: a.default, description: a.description });
      } else if (b.type === "output" && b.labels.length >= 1) {
        const a = topLevelAttrs(b.body);
        outputs.push({ name: b.labels[0], value: a.value, description: a.description });
      } else if (b.type === "provider" && b.labels.length >= 1) {
        providerConfigs.push({ provider: b.labels[0], attrs: topLevelAttrs(b.body) });
      }
    }
  }

  gateEdges(resources, pendingRefs);
  return { tool: "terraform", name, file, resources, variables, outputs, providerConfigs };
}

/** `.tf.json` is the JSON form of HCL: `{ resource: { type: { name: {…} } }, … }`.
 *  Pull resources/data/modules/variables/outputs out of it. Reference extraction
 *  runs over the JSON-stringified body (same gated address patterns as HCL). */
function mergeTfJson(
  obj: unknown,
  addResource: (mode: IacMode, type: string, name: string, id: string, refs: string[], source?: string) => void,
  variables: IacVariable[],
  outputs: IacOutput[],
  providerConfigs: IacProviderConfig[],
): void {
  if (typeof obj !== "object" || obj === null) return;
  const o = obj as Record<string, unknown>;
  const each = (v: unknown, fn: (k: string, body: unknown) => void) => {
    if (v && typeof v === "object") for (const [k, b] of Object.entries(v)) fn(k, b);
  };
  const refsOf = (body: unknown) => extractRefs(JSON.stringify(body));
  each(o.resource, (type, byName) =>
    each(byName, (n, body) => addResource("managed", type, n, `${type}.${n}`, refsOf(body))),
  );
  each(o.data, (type, byName) =>
    each(byName, (n, body) => addResource("data", type, n, `data.${type}.${n}`, refsOf(body))),
  );
  each(o.module, (n, body) =>
    addResource(
      "module",
      "module",
      n,
      `module.${n}`,
      refsOf(body),
      str((body as Record<string, unknown> | null)?.source),
    ),
  );
  each(o.variable, (n, body) => {
    const b = (body ?? {}) as Record<string, unknown>;
    variables.push({ name: n, type: str(b.type), default: str(b.default), description: str(b.description) });
  });
  each(o.output, (n, body) => {
    const b = (body ?? {}) as Record<string, unknown>;
    outputs.push({ name: n, value: str(b.value), description: str(b.description) });
  });
  // `provider: { google: {…} }` or `{ google: [{…}, {…}] }` (alias blocks).
  each(o.provider, (name, body) => {
    for (const block of Array.isArray(body) ? body : [body]) {
      const attrs: Record<string, string> = {};
      if (block && typeof block === "object") {
        for (const [k, v] of Object.entries(block as Record<string, unknown>)) {
          const sv = str(v);
          if (sv !== undefined) attrs[k] = sv;
        }
      }
      providerConfigs.push({ provider: name, attrs });
    }
  });
}

/** Build a CloudFormation/SAM stack from a parsed template object (intrinsics
 *  already expanded by `cfnTags`). Dependencies come from `DependsOn` plus
 *  `Ref`/`Fn::GetAtt`/`Fn::Sub` in each resource's properties, gated to resources. */
export function cloudformationStack(name: string, file: string, obj: unknown): IacStack {
  const root = (obj ?? {}) as Record<string, unknown>;
  const resObj = (root.Resources ?? {}) as Record<string, unknown>;
  const resources: IacResource[] = [];
  const pendingRefs = new Map<string, string[]>();
  for (const [id, def] of Object.entries(resObj)) {
    if (typeof def !== "object" || def === null) continue;
    const d = def as Record<string, unknown>;
    const type = typeof d.Type === "string" ? d.Type : "";
    const refs = [...asIdList(d.DependsOn), ...cfnReferences(d.Properties)];
    resources.push({ id, type, name: id, provider: cfnProvider(type), mode: "managed", dependsOn: [] });
    pendingRefs.set(id, refs);
  }
  gateEdges(resources, pendingRefs);

  const variables: IacVariable[] = Object.entries((root.Parameters ?? {}) as Record<string, unknown>).map(([n, p]) => {
    const v = (p ?? {}) as Record<string, unknown>;
    return { name: n, type: str(v.Type), default: str(v.Default), description: str(v.Description) };
  });
  const outputs: IacOutput[] = Object.entries((root.Outputs ?? {}) as Record<string, unknown>).map(([n, o]) => {
    const v = (o ?? {}) as Record<string, unknown>;
    return { name: n, value: outputValue(v.Value), description: str(v.Description) };
  });
  return { tool: "cloudformation", name, file, resources, variables, outputs, providerConfigs: [] };
}

/** AWS::S3::Bucket → "aws"; Custom::Thing → "custom"; falls back to the type's
 *  first `::` segment lowercased. */
function cfnProvider(type: string): string {
  const head = type.split("::")[0];
  return (head || "aws").toLowerCase();
}

/** DependsOn is a logical id or a list of them. */
function asIdList(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
  return [];
}

/** Render an Output's Value for display: a plain string as-is, an intrinsic as a
 *  compact form (`!Ref X`, `!GetAtt A.B`) rather than raw JSON. */
function outputValue(v: unknown): string | undefined {
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if (typeof o.Ref === "string") return `!Ref ${o.Ref}`;
    const ga = o["Fn::GetAtt"];
    if (typeof ga === "string") return `!GetAtt ${ga}`;
    if (Array.isArray(ga)) return `!GetAtt ${ga.join(".")}`;
    if (typeof o["Fn::Sub"] === "string") return `!Sub ${o["Fn::Sub"]}`;
  }
  return v === undefined ? undefined : JSON.stringify(v);
}

/** Parse a tfvars file's top-level assignments: HCL form via the shared attr
 *  reader, `.json` form by keeping the scalar values. Non-scalar values stay as
 *  JSON text — the consumer treats anything non-literal as unresolved. */
export function parseTfvars(fileName: string, text: string): Record<string, string> {
  if (fileName.endsWith(".json")) {
    try {
      const obj = JSON.parse(text) as Record<string, unknown>;
      const out: Record<string, string> = {};
      if (obj && typeof obj === "object") {
        for (const [k, v] of Object.entries(obj)) {
          const sv = str(v);
          if (sv !== undefined) out[k] = sv;
        }
      }
      return out;
    } catch {
      return {};
    }
  }
  return topLevelAttrs(text);
}

const str = (v: unknown): string | undefined =>
  v === undefined || v === null ? undefined : typeof v === "string" ? v : JSON.stringify(v);

/** Resolve each resource's pending references against the set of declared ids and
 *  store the deduped, self-excluded result as `dependsOn`. Gating means a `Ref` to
 *  a parameter / pseudo-parameter, or a stray address in prose, never adds an edge. */
function gateEdges(resources: IacResource[], pendingRefs: Map<string, string[]>): void {
  const ids = new Set(resources.map((r) => r.id));
  for (const r of resources) {
    const deps = new Set<string>();
    for (const ref of pendingRefs.get(r.id) ?? []) {
      if (ref !== r.id && ids.has(ref)) deps.add(ref);
    }
    r.dependsOn = [...deps];
  }
}
