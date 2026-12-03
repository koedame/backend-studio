import { test } from "node:test";
import assert from "node:assert/strict";
import { detectCfn, cfnReferences } from "./iac-cfn.ts";

// Spec: recognize CloudFormation/SAM templates and extract the logical-id
// references used to build the dependency graph (gating happens in iac.ts).

test("Resources の各エントリが Type を持つとき、CFN テンプレートと判定すること", () => {
  assert.equal(detectCfn({ Resources: { B: { Type: "AWS::S3::Bucket" } } }), true);
});

test("AWSTemplateFormatVersion / SAM Transform があるとき、CFN と判定すること", () => {
  assert.equal(detectCfn({ AWSTemplateFormatVersion: "2010-09-09" }), true);
  assert.equal(detectCfn({ Transform: "AWS::Serverless-2016-10-09", Resources: {} }), true);
});

test("Type を持たない普通の YAML は CFN と判定しないこと", () => {
  assert.equal(detectCfn({ services: { web: { image: "nginx" } } }), false);
  assert.equal(detectCfn("string"), false);
});

test("Ref / Fn::GetAtt / Fn::Sub から参照先 logical id を集めること", () => {
  const refs = cfnReferences({
    Role: { "Fn::GetAtt": "ExecRole.Arn" },
    Bucket: { Ref: "Assets" },
    Name: { "Fn::Sub": "fn-${Queue}-${AWS::Region}" },
    List: { "Fn::GetAtt": ["Table", "Arn"] },
  });
  assert.ok(refs.includes("ExecRole"));
  assert.ok(refs.includes("Assets"));
  assert.ok(refs.includes("Queue"));
  assert.ok(refs.includes("Table"));
  assert.ok(refs.includes("AWS::Region")); // gating to real resources happens later
});

test("Fn::Sub の ${!Literal}（エスケープ）は参照として拾わないこと", () => {
  assert.deepEqual(cfnReferences({ X: { "Fn::Sub": "${!NotARef}" } }), []);
});
