import { test } from "node:test";
import assert from "node:assert/strict";
import { terraformStack, cloudformationStack, terraformProvider, parseTfvars } from "./iac.ts";

// Spec: map Terraform and CloudFormation onto one IacStack with gated dependency
// edges (only references that resolve to a declared resource become edges).

const TF = `
variable "instance_type" { type = string; default = "t3.micro" }

resource "aws_vpc" "main" { cidr_block = "10.0.0.0/16" }

resource "aws_subnet" "a" {
  vpc_id = aws_vpc.main.id
}

resource "aws_instance" "web" {
  subnet_id     = aws_subnet.a.id
  instance_type = var.instance_type
  ami           = data.aws_ami.ubuntu.id
}

data "aws_ami" "ubuntu" { most_recent = true }

module "logging" { source = "./modules/logging" }

output "web_id" { value = aws_instance.web.id }
`;

test("Terraform の resource/data/module/variable/output を抽出すること", () => {
  const s = terraformStack("infra", "infra", [{ text: TF }]);
  assert.deepEqual(s.resources.map((r) => r.id).sort(), [
    "aws_instance.web",
    "aws_subnet.a",
    "aws_vpc.main",
    "data.aws_ami.ubuntu",
    "module.logging",
  ]);
  assert.deepEqual(
    s.variables.map((v) => v.name),
    ["instance_type"],
  );
  assert.deepEqual(
    s.outputs.map((o) => o.name),
    ["web_id"],
  );
});

test("Terraform の依存エッジは宣言済みリソースだけに張られ、var 参照は含めないこと", () => {
  const s = terraformStack("infra", "infra", [{ text: TF }]);
  const web = s.resources.find((r) => r.id === "aws_instance.web")!;
  assert.deepEqual(web.dependsOn.sort(), ["aws_subnet.a", "data.aws_ami.ubuntu"]);
  assert.ok(!web.dependsOn.some((d) => d.startsWith("var.")));
  const subnet = s.resources.find((r) => r.id === "aws_subnet.a")!;
  assert.deepEqual(subnet.dependsOn, ["aws_vpc.main"]);
});

test("module ブロックの source 属性を取り込むこと（HCL / .tf.json 両形式・構成図のモジュール展開に使う）", () => {
  const s = terraformStack("infra", "infra", [{ text: TF }]);
  assert.equal(s.resources.find((r) => r.id === "module.logging")?.source, "./modules/logging");
  const j = terraformStack("x", "x", [{ text: "", json: { module: { db: { source: "../../modules/db" } } } }]);
  assert.equal(j.resources.find((r) => r.id === "module.db")?.source, "../../modules/db");
});

test("provider ブロックの属性を取り込むこと（HCL / .tf.json 両形式・project 等の解決元）", () => {
  const s = terraformStack("e", "e", [
    { text: `provider "google" {\n  project = var.project_id\n  region  = "asia-northeast1"\n}` },
  ]);
  assert.deepEqual(s.providerConfigs, [
    { provider: "google", attrs: { project: "var.project_id", region: "asia-northeast1" } },
  ]);
  const j = terraformStack("e", "e", [
    { text: "", json: { provider: { aws: [{ region: "us-east-1" }, { region: "eu-west-1", alias: "eu" }] } } },
  ]);
  assert.equal(j.providerConfigs.length, 2);
  assert.equal(j.providerConfigs[0].attrs.region, "us-east-1");
});

test("parseTfvars は HCL 形式と .json 形式の両方から変数値を取り出すこと", () => {
  assert.deepEqual(parseTfvars("terraform.tfvars", 'project_id = "my-proj"\nregion = "asia-northeast1"\n'), {
    project_id: "my-proj",
    region: "asia-northeast1",
  });
  assert.deepEqual(parseTfvars("stg.auto.tfvars.json", '{"project_id": "my-proj"}'), { project_id: "my-proj" });
  assert.deepEqual(parseTfvars("broken.auto.tfvars.json", "{nope"), {});
});

test("provider を type の接頭辞から決め、azurerm は azure に正規化し module は module にすること", () => {
  assert.equal(terraformProvider("aws_instance"), "aws");
  assert.equal(terraformProvider("google_storage_bucket"), "google");
  assert.equal(terraformProvider("azurerm_resource_group"), "azure");
  const s = terraformStack("x", "x", [{ text: `module "m" { source = "./m" }` }]);
  assert.equal(s.resources[0].provider, "module");
});

test("`.tf.json` のリソース/変数も HCL と同じ形で取り込むこと", () => {
  const json = {
    resource: { aws_s3_bucket: { assets: { bucket: "x" } } },
    variable: { region: { default: "us-east-1" } },
  };
  const s = terraformStack("j", "j", [{ text: "", json }]);
  assert.equal(s.resources[0].id, "aws_s3_bucket.assets");
  assert.equal(s.variables[0].name, "region");
});

const CFN = {
  AWSTemplateFormatVersion: "2010-09-09",
  Parameters: { Stage: { Type: "String", Default: "prod" } },
  Resources: {
    Bucket: { Type: "AWS::S3::Bucket" },
    Queue: { Type: "AWS::SQS::Queue" },
    Func: {
      Type: "AWS::Lambda::Function",
      DependsOn: "Bucket",
      Properties: { Env: { Ref: "Queue" }, Name: { "Fn::Sub": "fn-${Stage}" } },
    },
  },
  Outputs: { FuncArn: { Value: { "Fn::GetAtt": ["Func", "Arn"] } } },
};

test("CloudFormation のリソースと DependsOn / Ref 依存を取り込むこと", () => {
  const s = cloudformationStack("app", "template.yaml", CFN);
  assert.deepEqual(s.resources.map((r) => r.id).sort(), ["Bucket", "Func", "Queue"]);
  const func = s.resources.find((r) => r.id === "Func")!;
  assert.deepEqual(func.dependsOn.sort(), ["Bucket", "Queue"]);
  assert.equal(func.type, "AWS::Lambda::Function");
  assert.equal(func.provider, "aws");
});

test("CFN の Ref がパラメータ/疑似パラメータを指すとき、エッジにしないこと", () => {
  const s = cloudformationStack("app", "template.yaml", CFN);
  const func = s.resources.find((r) => r.id === "Func")!;
  assert.ok(!func.dependsOn.includes("Stage")); // Stage は Parameter
  assert.equal(s.variables[0].name, "Stage");
  assert.equal(s.outputs[0].value, "!GetAtt Func.Arn");
});
