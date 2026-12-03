// CloudFormation / SAM template reading. Templates are YAML or JSON; the YAML
// dialect uses intrinsic shorthand tags (`!Ref`, `!GetAtt`, `!Sub`, …) that a
// plain YAML parser rejects. `cfnTags` teaches the host's `yaml` parser to expand
// each shorthand into its long form (`!Ref X` → `{ Ref: "X" }`), so a template
// parses into a normal object we can walk for resources and dependencies.

import type { Tags } from "yaml";

interface YamlNode {
  toJSON(): unknown;
}

/** A custom-tag set to pass as `parse(text, { customTags: cfnTags })` so CFN
 *  shorthand intrinsics resolve to their long form instead of erroring. Each
 *  intrinsic is registered for scalar, seq and map node kinds. */
export const cfnTags = buildCfnTags() as unknown as Tags;

function buildCfnTags() {
  // Intrinsic shorthand → the object key it expands to. Most are `Fn::<Name>`;
  // `Ref` and `Condition` are top-level keys.
  const fns = [
    "Base64",
    "Cidr",
    "FindInMap",
    "GetAtt",
    "GetAZs",
    "ImportValue",
    "Join",
    "Select",
    "Split",
    "Sub",
    "Transform",
    "Length",
    "ToJsonString",
    "And",
    "Equals",
    "If",
    "Not",
    "Or",
  ];
  const tags: Array<Record<string, unknown>> = [];
  const add = (tag: string, key: string) => {
    tags.push({ tag, resolve: (s: string) => ({ [key]: s }) });
    tags.push({ tag, collection: "seq", resolve: (n: YamlNode) => ({ [key]: n.toJSON() }) });
    tags.push({ tag, collection: "map", resolve: (n: YamlNode) => ({ [key]: n.toJSON() }) });
  };
  add("!Ref", "Ref");
  add("!Condition", "Condition");
  for (const f of fns) add(`!${f}`, `Fn::${f}`);
  return tags;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** True when a parsed object looks like a CloudFormation/SAM template: it has a
 *  `Resources` map whose entries carry a `Type`, or the format/transform header. */
export function detectCfn(obj: unknown): boolean {
  if (!isObj(obj)) return false;
  if ("AWSTemplateFormatVersion" in obj) return true;
  if (typeof obj.Transform === "string" && /Serverless/i.test(obj.Transform)) return true;
  const res = obj.Resources;
  if (!isObj(res)) return false;
  return Object.values(res).some((r) => isObj(r) && typeof r.Type === "string");
}

/** Logical ids referenced by a value via `Ref`, `Fn::GetAtt` and `Fn::Sub`. The
 *  caller gates these against the template's resources (a `Ref` can also point at
 *  a Parameter or a pseudo-parameter like `AWS::Region`, which aren't resources). */
export function cfnReferences(value: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) {
      v.forEach(walk);
      return;
    }
    if (!isObj(v)) return;
    for (const [k, val] of Object.entries(v)) {
      if (k === "Ref" && typeof val === "string") out.add(val);
      else if (k === "Fn::GetAtt") out.add(getAttTarget(val));
      else if (k === "Fn::Sub") for (const t of subTargets(val)) out.add(t);
      else walk(val);
    }
  };
  walk(value);
  out.delete("");
  return [...out];
}

/** `!GetAtt A.B` (string) or `[A, B]` (list) → the logical id `A`. */
function getAttTarget(val: unknown): string {
  if (typeof val === "string") return val.split(".")[0];
  if (Array.isArray(val) && typeof val[0] === "string") return val[0];
  return "";
}

/** `!Sub` is a string (or `[string, map]`); pull `${X}` / `${X.attr}` ids from the
 *  template, skipping `${!Literal}` (an escaped literal, not a reference). */
function subTargets(val: unknown): string[] {
  const str = typeof val === "string" ? val : Array.isArray(val) && typeof val[0] === "string" ? val[0] : "";
  const out: string[] = [];
  for (const m of str.matchAll(/\$\{([^{}]+)\}/g)) {
    const inner = m[1].trim();
    if (inner.startsWith("!")) continue; // ${!Literal}
    out.push(inner.split(".")[0]);
  }
  return out;
}
