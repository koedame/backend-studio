import { test } from "node:test";
import assert from "node:assert/strict";
import { scanBlocks, topLevelAttrs, extractRefs } from "./iac-hcl.ts";

// Spec: extract Terraform/HCL structure (blocks, labels, attrs, references) for
// the IaC visualization, robust to strings/comments/heredocs/interpolation.

test("resource/variable/output ブロックを type とラベルに分解すること", () => {
  const blocks = scanBlocks(`
resource "aws_instance" "web" {
  instance_type = "t3.micro"
}
variable "ami" { default = "ami-1" }
output "ip" { value = aws_instance.web.public_ip }
`);
  assert.deepEqual(
    blocks.map((b) => [b.type, b.labels]),
    [
      ["resource", ["aws_instance", "web"]],
      ["variable", ["ami"]],
      ["output", ["ip"]],
    ],
  );
});

test("ネストしたブロック内の波括弧で本体の境界を誤らないこと", () => {
  const blocks = scanBlocks(`
resource "aws_instance" "web" {
  tags = { Name = "web", Env = "prod" }
  root_block_device {
    volume_size = 20
  }
}
resource "aws_s3_bucket" "b" { bucket = "x" }
`);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[1].labels[1], "b");
});

test("文字列内の波括弧と ${} 補間（ネストした引用符含む）で境界を誤らないこと", () => {
  // The HCL text has a real ${…} interpolation with nested quotes and braces
  // (`join(",", x)`), plus a literal `}` inside a plain string. `${"${"}` emits
  // a literal "${" without a backslash escape in the template.
  const blocks = scanBlocks(`
resource "aws_x" "a" {
  name   = "literal-with-brace-}-inside"
  policy = "prefix-${"${"}jsonencode({ s = join(",", x) })}-suffix"
}
resource "aws_x" "b" { name = "b" }
`);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[1].labels[1], "b");
});

test("# // /* */ コメント内の波括弧を無視すること", () => {
  const blocks = scanBlocks(`
# a comment with { brace
resource "aws_x" "a" {
  // line comment }
  /* block comment { } */
  name = "a"
}
resource "aws_x" "b" { name = "b" }
`);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[1].labels[1], "b");
});

test("ヒアドキュメント内の波括弧を無視すること", () => {
  const blocks = scanBlocks(`
resource "aws_x" "a" {
  policy = <<-EOT
    { "Statement": [{ "Effect": "Allow" }] }
  EOT
  name = "a"
}
resource "aws_x" "b" { name = "b" }
`);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[1].labels[1], "b");
});

test("トップレベル属性を key=value で読み、引用符を外しネストブロックは飛ばすこと", () => {
  const [block] = scanBlocks(`
variable "size" {
  type        = string
  default     = "t3.micro"
  description = "instance size"
  validation { condition = true }
}
`);
  const attrs = topLevelAttrs(block.body);
  assert.equal(attrs.type, "string");
  assert.equal(attrs.default, "t3.micro");
  assert.equal(attrs.description, "instance size");
  assert.equal("condition" in attrs, false); // ネストブロックの中は拾わない
});

test("複数行のリスト/マップの default を1属性としてまとめて読むこと", () => {
  const [block] = scanBlocks(`
variable "azs" {
  default = [
    "us-east-1a",
    "us-east-1b",
  ]
}
`);
  const attrs = topLevelAttrs(block.body);
  assert.match(attrs.default, /us-east-1a/);
  assert.match(attrs.default, /us-east-1b/);
});

test("属性でもブロックでもない行を読み飛ばし、次の行の属性は読むこと", () => {
  const attrs = topLevelAttrs(`
  stray words here
  lonely
  type = string
`);
  assert.deepEqual(attrs, { type: "string" });
});

test("1 行に識別子が大量に並ぶ入力でも、入力の長さに比例する時間で読み終えること", () => {
  const line = "a ".repeat(200_000);
  const t0 = performance.now();
  assert.deepEqual(topLevelAttrs(`${line}\ntype = string\n`), { type: "string" });
  assert.deepEqual(scanBlocks(`variable "x" {\n${line}\n}\n`).length, 1);
  assert.ok(performance.now() - t0 < 1000, `took ${Math.round(performance.now() - t0)} ms`);
});

test("参照（resource/data/module/var）を抽出し builtin と属性パスを除くこと", () => {
  const refs = extractRefs(`
  subnet_id  = aws_subnet.a.id
  ami        = data.aws_ami.ubuntu.id
  vpc        = module.network.vpc_id
  size       = var.instance_size
  index      = count.index
  tags       = local.common_tags
`);
  assert.ok(refs.includes("aws_subnet.a"));
  assert.ok(refs.includes("data.aws_ami.ubuntu"));
  assert.ok(refs.includes("module.network"));
  assert.ok(refs.includes("var.instance_size"));
  assert.ok(!refs.some((r) => r.startsWith("count")));
  assert.ok(!refs.some((r) => r.startsWith("local")));
});

test("depends_on の明示参照も抽出できること", () => {
  const refs = extractRefs(`depends_on = [aws_iam_role.exec, module.vpc]`);
  assert.ok(refs.includes("aws_iam_role.exec"));
  assert.ok(refs.includes("module.vpc"));
});
