import test from "node:test";
import assert from "node:assert/strict";
import {
  classify,
  isGlue,
  resolveDir,
  rootStacks,
  buildArchitecture,
  resolveProviderContexts,
  type ArchStackInput,
} from "./iac-arch.ts";

const res = (
  id: string,
  type: string,
  opts: Partial<{ mode: string; dependsOn: string[]; provider: string; source: string }> = {},
) => ({
  id,
  type,
  name: id.split(".").pop() ?? id,
  provider: opts.provider ?? (type.startsWith("AWS::") ? "aws" : type.split("_")[0]),
  mode: opts.mode ?? "managed",
  dependsOn: opts.dependsOn ?? [],
  ...(opts.source ? { source: opts.source } : {}),
});
const stack = (file: string, resources: ReturnType<typeof res>[]): ArchStackInput => ({
  name: file.split("/").pop() ?? file,
  file,
  resources,
});

// --- classify --------------------------------------------------------------

test("Terraform の VPC/サブネット型のとき、network/subnet に分類されること", () => {
  assert.equal(classify("aws_vpc", "managed"), "network");
  assert.equal(classify("google_compute_network", "managed"), "network");
  assert.equal(classify("aws_subnet", "managed"), "subnet");
  assert.equal(classify("google_compute_subnetwork", "managed"), "subnet");
});

test("CloudFormation の型でも同じ分類になること（プロバイダ非依存のテーブル）", () => {
  assert.equal(classify("AWS::EC2::VPC", "managed"), "network");
  assert.equal(classify("AWS::Serverless::Function", "managed"), "serverless");
  assert.equal(classify("AWS::RDS::DBInstance", "managed"), "database");
  assert.equal(classify("AWS::S3::Bucket", "managed"), "storage");
});

test("Cloud Run / Cloud SQL のとき、serverless / database に分類されること", () => {
  assert.equal(classify("google_cloud_run_v2_service", "managed"), "serverless");
  assert.equal(classify("google_sql_database_instance", "managed"), "database");
});

test("aws_lambda が lb でなく serverless に分類されること（プレフィックス衝突のリグレッション）", () => {
  assert.equal(classify("aws_lambda_function", "managed"), "serverless");
  assert.equal(classify("aws_lb_target_group", "managed"), "lb");
});

test("module モードのとき、型に関わらず module に分類されること", () => {
  assert.equal(classify("module", "module"), "module");
});

test("azurerm_log_analytics は monitoring に分類されること（書き換え時の脱落リグレッション）", () => {
  assert.equal(classify("azurerm_log_analytics_workspace", "managed"), "monitoring");
});

// --- glue ------------------------------------------------------------------

test("IAM バインディング・secret_version・project_service・random は glue（配線）と判定されること", () => {
  for (const ty of [
    "google_project_iam_member",
    "google_secret_manager_secret_iam_member",
    "google_artifact_registry_repository_iam_member",
    "google_kms_crypto_key_iam_member",
    "google_secret_manager_secret_version",
    "aws_secretsmanager_secret_version",
    "google_project_service",
    "random_password",
    "null_resource",
    "time_sleep",
    "aws_iam_role_policy_attachment",
  ])
    assert.equal(isGlue(ty), true, ty);
});

test("本体リソース（DB・Run・SA・KMS鍵・secret 本体）は glue と判定しないこと", () => {
  for (const ty of [
    "google_sql_database_instance",
    "google_cloud_run_v2_service",
    "google_service_account",
    "google_kms_crypto_key",
    "google_secret_manager_secret",
    "aws_iam_role",
  ])
    assert.equal(isGlue(ty), false, ty);
});

// --- resolveDir / rootStacks -------------------------------------------------

test("module の source が相対パスのとき、スタックのディレクトリ基準で解決されること", () => {
  assert.equal(resolveDir("infra/envs/stg", "../../modules/cloud-sql"), "infra/modules/cloud-sql");
  assert.equal(resolveDir(".", "./modules/x"), "modules/x");
  assert.equal(resolveDir("a/b", "./c"), "a/b/c");
});

test("レジストリ source やプロジェクト外へ脱出する source のとき、null（リンクしない）になること", () => {
  assert.equal(resolveDir("infra/envs/stg", "terraform-aws-modules/vpc/aws"), null);
  assert.equal(resolveDir("a", "../../escape"), null);
});

test("他スタックから module source として参照されるディレクトリは、ルートスタックにならないこと", () => {
  const env = stack("infra/envs/stg", [res("module.db", "module", { mode: "module", source: "../../modules/db" })]);
  const mod = stack("infra/modules/db", [res("google_sql_database_instance.main", "google_sql_database_instance")]);
  const roots = rootStacks([env, mod]);
  assert.deepEqual(
    roots.map((s) => s.file),
    ["infra/envs/stg"],
  );
});

test("どのスタックも module 参照を持たないとき、全スタックがルートになること", () => {
  const a = stack("infra", [res("aws_vpc.main", "aws_vpc")]);
  const b = stack("app.template.yaml", [res("Bucket", "AWS::S3::Bucket")]);
  assert.deepEqual(
    rootStacks([a, b]).map((s) => s.file),
    ["infra", "app.template.yaml"],
  );
});

// --- provider context (project / region) --------------------------------------

test("provider 属性がリテラルのとき、そのまま解決されること（google の project / region）", () => {
  const ctx = resolveProviderContexts({
    providerConfigs: [{ provider: "google", attrs: { project: "my-proj", region: "asia-northeast1" } }],
  });
  assert.deepEqual(ctx.get("google"), [
    ["project", "my-proj"],
    ["region", "asia-northeast1"],
  ]);
});

test("var 参照のとき、tfvars が variable default より優先して解決されること（Terraform の優先順位）", () => {
  const ctx = resolveProviderContexts({
    providerConfigs: [{ provider: "google", attrs: { project: "var.project_id", region: "var.region" } }],
    variables: [
      { name: "project_id", default: "from-default" },
      { name: "region", default: "asia-northeast1" },
    ],
    tfvars: { project_id: "from-tfvars" },
  });
  assert.deepEqual(ctx.get("google"), [
    ["project", "from-tfvars"],
    ["region", "asia-northeast1"],
  ]);
});

test("値がリポジトリのどこにも無いとき（実行時指定）、その属性は表示されないこと", () => {
  const ctx = resolveProviderContexts({
    providerConfigs: [{ provider: "google", attrs: { project: "var.project_id", region: "${local.region}" } }],
    variables: [{ name: "project_id" }],
  });
  assert.equal(ctx.get("google"), undefined);
});

test("azurerm は azure キーに正規化され subscription_id を、aws は region を解決すること", () => {
  const ctx = resolveProviderContexts({
    providerConfigs: [
      { provider: "azurerm", attrs: { subscription_id: "sub-123", features: "{}" } },
      { provider: "aws", attrs: { region: "us-east-1" } },
    ],
  });
  assert.deepEqual(ctx.get("azure"), [["subscription_id", "sub-123"]]);
  assert.deepEqual(ctx.get("aws"), [["region", "us-east-1"]]);
});

test("alias 付きの複数 provider ブロックのとき、最初に解決できたブロックの値が勝つこと", () => {
  const ctx = resolveProviderContexts({
    providerConfigs: [
      { provider: "google", attrs: { project: "var.unknowable" } },
      { provider: "google", attrs: { project: "beta-proj", alias: "beta" } },
    ],
    variables: [],
  });
  assert.deepEqual(ctx.get("google"), [["project", "beta-proj"]]);
});

// --- buildArchitecture: module expansion --------------------------------------

const moduleRepo = () => {
  const env = stack("infra/envs/stg", [
    res("module.cloud_run", "module", {
      mode: "module",
      source: "../../modules/cloud-run",
      dependsOn: ["module.cloud_sql"],
    }),
    res("module.cloud_sql", "module", { mode: "module", source: "../../modules/cloud-sql" }),
    res("google_service_account.runtime", "google_service_account"),
  ]);
  const run = stack("infra/modules/cloud-run", [res("google_cloud_run_v2_service.app", "google_cloud_run_v2_service")]);
  const sql = stack("infra/modules/cloud-sql", [
    res("google_sql_database_instance.main", "google_sql_database_instance"),
    res("google_sql_user.app", "google_sql_user", {
      dependsOn: ["google_sql_database_instance.main", "random_password.db"],
    }),
    res("random_password.db", "random_password", { provider: "random" }),
    res("google_project_iam_member.client", "google_project_iam_member", { dependsOn: [] }),
  ]);
  return { env, run, sql, all: [env, run, sql] };
};

test("module 呼び出しが箱になり、source スタックのリソースがその中に展開されること", () => {
  const { env, all } = moduleRepo();
  const a = buildArchitecture(env, all);
  const box = a.boxes.find((b) => b.id === "infra/envs/stg::module.cloud_sql");
  assert.ok(box);
  assert.equal(box!.kind, "module");
  const db = a.nodes.find((n) => n.id === "infra/envs/stg::module.cloud_sql::google_sql_database_instance.main");
  assert.equal(db?.parent, box!.id);
});

test("module 間の依存（env の配線）が、箱と箱のエッジになること", () => {
  const { env, all } = moduleRepo();
  const a = buildArchitecture(env, all);
  assert.ok(
    a.edges.some((e) => e.from === "infra/envs/stg::module.cloud_run" && e.to === "infra/envs/stg::module.cloud_sql"),
  );
});

test("glue リソースに glue フラグが付き、箱の glueCount と全体 glueTotal に集計されること", () => {
  const { env, all } = moduleRepo();
  const a = buildArchitecture(env, all);
  const iam = a.nodes.find((n) => n.resourceId === "google_project_iam_member.client");
  const rand = a.nodes.find((n) => n.resourceId === "random_password.db");
  assert.equal(iam?.glue, true);
  assert.equal(rand?.glue, true);
  assert.equal(a.boxes.find((b) => b.id.endsWith("module.cloud_sql"))!.glueCount, 2);
  assert.equal(a.glueTotal, 2);
});

test("module 箱のプロバイダは中身（glue・ユーティリティ除く）の多数派クラウドになり、providers にユーティリティが混ざらないこと", () => {
  const { env, all } = moduleRepo();
  const a = buildArchitecture(env, all);
  assert.equal(a.boxes.find((b) => b.id.endsWith("module.cloud_sql"))!.provider, "google");
  assert.deepEqual(a.providers, ["google"]);
});

test("ルートスタック直下のリソースは parent なし（プロバイダ直下）になること", () => {
  const { env, all } = moduleRepo();
  const a = buildArchitecture(env, all);
  assert.equal(a.nodes.find((n) => n.resourceId === "google_service_account.runtime")?.parent, undefined);
});

test("同じ source を2回インスタンス化したとき、別々の箱に中身が複製されること（デプロイ実体と同じ）", () => {
  const env = stack("envs/stg", [
    res("module.a", "module", { mode: "module", source: "../../m" }),
    res("module.b", "module", { mode: "module", source: "../../m" }),
  ]);
  const m = stack("m", [res("google_storage_bucket.x", "google_storage_bucket")]);
  const a = buildArchitecture(env, [env, m]);
  assert.equal(a.boxes.filter((b) => b.kind === "module").length, 2);
  assert.deepEqual(a.nodes.map((n) => n.id).sort(), [
    "envs/stg::module.a::google_storage_bucket.x",
    "envs/stg::module.b::google_storage_bucket.x",
  ]);
});

test("レジストリ source の module はリポジトリに中身が無いため、箱でなく葉ノードとして残ること", () => {
  const env = stack("envs/stg", [
    res("module.vpc", "module", { mode: "module", source: "terraform-aws-modules/vpc/aws" }),
  ]);
  const a = buildArchitecture(env, [env]);
  assert.equal(a.boxes.length, 0);
  const n = a.nodes.find((x) => x.resourceId === "module.vpc");
  assert.equal(n?.category, "module");
  assert.equal(n?.type, "terraform-aws-modules/vpc/aws");
});

test("module が相互参照（循環）するとき、無限展開せず2周目を葉として止めること", () => {
  const a1 = stack("a", [res("module.b", "module", { mode: "module", source: "../b" })]);
  const b1 = stack("b", [res("module.a", "module", { mode: "module", source: "../a" })]);
  const a = buildArchitecture(a1, [a1, b1]);
  assert.equal(a.boxes.filter((b) => b.kind === "module").length, 1, "b box expands once");
  assert.ok(
    a.nodes.some((n) => n.resourceId === "module.a"),
    "the cycle back to a stays a leaf",
  );
});

// --- buildArchitecture: containment (per stack) -------------------------------

test("VPC/サブネットだけの networking module でも、箱のプロバイダが決まり providers に載ること", () => {
  const env = stack("envs/stg", [res("module.net", "module", { mode: "module", source: "../../net" })]);
  const net = stack("net", [
    res("google_compute_network.vpc", "google_compute_network"),
    res("google_compute_subnetwork.app", "google_compute_subnetwork", { dependsOn: ["google_compute_network.vpc"] }),
  ]);
  const a = buildArchitecture(env, [env, net]);
  assert.equal(a.boxes.find((b) => b.kind === "module")?.provider, "google");
  assert.deepEqual(a.providers, ["google"]);
});

test("サブネットの中の glue は、最寄りの module 箱の glueCount に集計されること（バッジは module 箱にしか出ないため）", () => {
  const env = stack("envs/stg", [res("module.net", "module", { mode: "module", source: "../../net" })]);
  const net = stack("net", [
    res("google_compute_network.vpc", "google_compute_network"),
    res("google_compute_subnetwork.app", "google_compute_subnetwork", { dependsOn: ["google_compute_network.vpc"] }),
    res("time_sleep.wait", "time_sleep", { provider: "time", dependsOn: ["google_compute_subnetwork.app"] }),
  ]);
  const a = buildArchitecture(env, [env, net]);
  assert.equal(a.boxes.find((b) => b.kind === "module")?.glueCount, 1);
  assert.equal(a.boxes.find((b) => b.kind === "subnet")?.glueCount, 0);
});

test("module 内の VPC/サブネットは、その module 箱の中の入れ子の箱になること", () => {
  const env = stack("envs/stg", [res("module.net", "module", { mode: "module", source: "../../net" })]);
  const net = stack("net", [
    res("google_compute_network.vpc", "google_compute_network"),
    res("google_compute_subnetwork.app", "google_compute_subnetwork", { dependsOn: ["google_compute_network.vpc"] }),
    res("google_compute_instance.web", "google_compute_instance", { dependsOn: ["google_compute_subnetwork.app"] }),
  ]);
  const a = buildArchitecture(env, [env, net]);
  const modBox = a.boxes.find((b) => b.kind === "module")!;
  const vpc = a.boxes.find((b) => b.kind === "network")!;
  const sn = a.boxes.find((b) => b.kind === "subnet")!;
  assert.equal(vpc.parent, modBox.id);
  assert.equal(sn.parent, vpc.id);
  assert.equal(a.nodes.find((n) => n.resourceId === "google_compute_instance.web")?.parent, sn.id);
});

test("data ソースのサブネットを参照するとき、消えずに包含へフォールバックすること（消失バグのリグレッション）", () => {
  const s = stack("app", [
    res("data.aws_subnet.shared", "aws_subnet", { mode: "data" }),
    res("aws_instance.web", "aws_instance", { dependsOn: ["data.aws_subnet.shared"] }),
  ]);
  const a = buildArchitecture(s, [s]);
  const web = a.nodes.find((n) => n.resourceId === "aws_instance.web");
  assert.ok(web, "instance must stay drawable");
  assert.equal(web?.parent, undefined);
  assert.deepEqual(a.boxes, []);
});

test("data ソースは描画されず、data へのエッジも作られないこと", () => {
  const s = stack("app", [
    res("data.aws_ami.ubuntu", "aws_ami", { mode: "data" }),
    res("aws_instance.web", "aws_instance", { dependsOn: ["data.aws_ami.ubuntu"] }),
  ]);
  const a = buildArchitecture(s, [s]);
  assert.ok(!a.nodes.some((n) => n.id.includes("aws_ami")));
  assert.deepEqual(a.edges, []);
});

test("コンテナ（VPC/サブネット）への参照は、エッジでなく包含として表現されること", () => {
  const s = stack("infra", [
    res("aws_vpc.main", "aws_vpc"),
    res("aws_subnet.a", "aws_subnet", { dependsOn: ["aws_vpc.main"] }),
    res("aws_instance.web", "aws_instance", { dependsOn: ["aws_subnet.a"] }),
  ]);
  const a = buildArchitecture(s, [s]);
  assert.deepEqual(a.edges, []);
});

test("コンテナでも data でもない同一スタック内の参照は、エッジとして残ること", () => {
  const s = stack("app", [
    res("aws_s3_bucket.assets", "aws_s3_bucket"),
    res("aws_lambda_function.fn", "aws_lambda_function", { dependsOn: ["aws_s3_bucket.assets"] }),
  ]);
  const a = buildArchitecture(s, [s]);
  assert.deepEqual(a.edges, [{ from: "app::aws_lambda_function.fn", to: "app::aws_s3_bucket.assets" }]);
});
