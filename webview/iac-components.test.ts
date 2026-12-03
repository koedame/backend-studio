import test from "node:test";
import assert from "node:assert/strict";
import { buildArchitecture, type ArchStackInput } from "./iac-arch.ts";
import {
  aggregateComponents,
  contractEdges,
  liftedParent,
  moduleRepresentatives,
  productLabel,
  humanizeType,
  EXTERNAL_ENTRY,
} from "./iac-components.ts";

const res = (
  id: string,
  type: string,
  opts: Partial<{ mode: string; dependsOn: string[]; provider: string; source: string }> = {},
) => ({
  id,
  type,
  name: id.split(".").pop() ?? id,
  provider: opts.provider ?? type.split("_")[0],
  mode: opts.mode ?? "managed",
  dependsOn: opts.dependsOn ?? [],
  ...(opts.source ? { source: opts.source } : {}),
});
const stack = (file: string, resources: ReturnType<typeof res>[]): ArchStackInput => ({
  name: file.split("/").pop() ?? file,
  file,
  resources,
});

// A realistic GCP LB family: 7 resources referencing each other.
const lbStack = () =>
  stack("lb", [
    res("google_compute_global_address.ip", "google_compute_global_address"),
    res("google_compute_region_network_endpoint_group.neg", "google_compute_region_network_endpoint_group"),
    res("google_compute_backend_service.backend", "google_compute_backend_service", {
      dependsOn: ["google_compute_region_network_endpoint_group.neg"],
    }),
    res("google_compute_url_map.https", "google_compute_url_map", {
      dependsOn: ["google_compute_backend_service.backend"],
    }),
    res("google_compute_managed_ssl_certificate.cert", "google_compute_managed_ssl_certificate"),
    res("google_compute_target_https_proxy.https", "google_compute_target_https_proxy", {
      dependsOn: ["google_compute_url_map.https", "google_compute_managed_ssl_certificate.cert"],
    }),
    res("google_compute_global_forwarding_rule.https", "google_compute_global_forwarding_rule", {
      dependsOn: ["google_compute_target_https_proxy.https", "google_compute_global_address.ip"],
    }),
  ]);

test("LB ファミリー7リソースが、url_map をアンカーに1つの Cloud Load Balancing コンポーネントへ集約されること", () => {
  const a = buildArchitecture(lbStack(), [lbStack()]);
  const { components } = aggregateComponents(a.nodes, a.edges);
  assert.equal(components.length, 1);
  assert.equal(components[0].product, "Cloud Load Balancing");
  assert.equal(components[0].members.length, 7);
});

test("Cloud SQL の instance＋database＋user が1コンポーネントになり、無関係リソースは巻き込まれないこと", () => {
  const s = stack("db", [
    res("google_sql_database_instance.main", "google_sql_database_instance"),
    res("google_sql_database.app", "google_sql_database", { dependsOn: ["google_sql_database_instance.main"] }),
    res("google_sql_user.app", "google_sql_user", { dependsOn: ["google_sql_database_instance.main"] }),
    res("google_storage_bucket.backup", "google_storage_bucket"),
  ]);
  const a = buildArchitecture(s, [s]);
  const { components } = aggregateComponents(a.nodes, a.edges);
  const sql = components.find((c) => c.product === "Cloud SQL")!;
  assert.equal(sql.members.length, 3);
  assert.equal(sql.name, "main");
  assert.ok(components.some((c) => c.product === "Cloud Storage"));
});

test("同一スコープに SQL インスタンスが2つあるとき、database/user は参照で繋がっている方のコンポーネントに入ること", () => {
  const s = stack("db", [
    res("google_sql_database_instance.a", "google_sql_database_instance"),
    res("google_sql_database_instance.b", "google_sql_database_instance"),
    res("google_sql_database.on_a", "google_sql_database", { dependsOn: ["google_sql_database_instance.a"] }),
    res("google_sql_database.on_b", "google_sql_database", { dependsOn: ["google_sql_database_instance.b"] }),
  ]);
  const a = buildArchitecture(s, [s]);
  const { components, memberOf } = aggregateComponents(a.nodes, a.edges);
  assert.equal(components.filter((c) => c.product === "Cloud SQL").length, 2);
  assert.equal(memberOf.get("db::google_sql_database.on_a"), "comp:db::google_sql_database_instance.a");
  assert.equal(memberOf.get("db::google_sql_database.on_b"), "comp:db::google_sql_database_instance.b");
});

test("単独リソースはプロダクト名のコンポーネントになること（Cloud Run / Service Account / 未知型は人間可読化）", () => {
  assert.equal(productLabel("google_cloud_run_v2_service"), "Cloud Run");
  assert.equal(productLabel("google_cloud_run_v2_job"), "Cloud Run job");
  assert.equal(productLabel("google_service_account"), "Service Account");
  assert.equal(productLabel("somecloud_widget_thing"), "somecloud widget thing");
  assert.equal(humanizeType("AWS::SQS::Queue"), "SQS Queue");
});

test("glue はコンポーネントに参加せず、エッジ縮約でコンポーネント内エッジが消え重複が畳まれること", () => {
  const s = stack("db", [
    res("google_sql_database_instance.main", "google_sql_database_instance"),
    res("google_sql_database.app", "google_sql_database", { dependsOn: ["google_sql_database_instance.main"] }),
    res("google_project_iam_member.x", "google_project_iam_member", {
      dependsOn: ["google_sql_database_instance.main"],
    }),
    res("google_cloud_run_v2_service.app", "google_cloud_run_v2_service", {
      dependsOn: ["google_sql_database_instance.main", "google_sql_database.app"],
    }),
  ]);
  const a = buildArchitecture(s, [s]);
  const { components, memberOf } = aggregateComponents(a.nodes, a.edges);
  assert.ok(!components.some((c) => c.members.some((m) => m.glue)), "glue must not join components");
  const edges = contractEdges(a.edges, memberOf);
  // run→sql twice (instance + database) folds to one; sql-internal edge vanishes.
  const runToSql = edges.filter(
    (e) =>
      e.from === "comp:db::google_cloud_run_v2_service.app" && e.to === "comp:db::google_sql_database_instance.main",
  );
  assert.equal(runToSql.length, 1);
  assert.ok(!edges.some((e) => e.from === e.to));
});

test("EXTERNAL_ENTRY は外部入口（global forwarding rule / CFn LB）に一致し、内部リソースに一致しないこと", () => {
  assert.ok(EXTERNAL_ENTRY.test("google_compute_global_forwarding_rule"));
  assert.ok(EXTERNAL_ENTRY.test("AWS::ElasticLoadBalancingV2::LoadBalancer"));
  assert.ok(!EXTERNAL_ENTRY.test("google_compute_backend_service"));
  assert.ok(!EXTERNAL_ENTRY.test("google_sql_database_instance"));
});

test("衛星が VPC 箱の中・アンカーが module 直下でも、同じ module スコープとして集約されること（PSA＋予約レンジの実例）", () => {
  const env = stack("envs/stg", [res("module.net", "module", { mode: "module", source: "../../net" })]);
  const net = stack("net", [
    res("google_compute_network.vpc", "google_compute_network"),
    // The reserved range references the VPC → it sits in the VPC box; the PSA
    // connection references the range → it sits directly in the module box.
    res("google_compute_global_address.private_ip", "google_compute_global_address", {
      dependsOn: ["google_compute_network.vpc"],
    }),
    res("google_service_networking_connection.psa", "google_service_networking_connection", {
      dependsOn: ["google_compute_global_address.private_ip"],
    }),
  ]);
  const a = buildArchitecture(env, [env, net]);
  const { components } = aggregateComponents(a.nodes, a.edges, a.boxes);
  const psa = components.find((c) => c.product === "Private Service Access")!;
  assert.equal(psa.members.length, 2, "the reserved range must fold into the PSA component across the VPC box");
});

test("moduleRepresentatives は module 箱ごとに最多リソースのコンポーネントを代表に選ぶこと", () => {
  const env = stack("envs/stg", [
    res("module.db", "module", { mode: "module", source: "../../db" }),
    res("module.run", "module", { mode: "module", source: "../../run", dependsOn: ["module.db"] }),
  ]);
  const db = stack("db", [
    res("google_sql_database_instance.main", "google_sql_database_instance"),
    res("google_sql_database.app", "google_sql_database", { dependsOn: ["google_sql_database_instance.main"] }),
    res("google_secret_manager_secret.pw", "google_secret_manager_secret"),
  ]);
  const run = stack("run", [res("google_cloud_run_v2_service.app", "google_cloud_run_v2_service")]);
  const a = buildArchitecture(env, [env, db, run]);
  const { components } = aggregateComponents(a.nodes, a.edges, a.boxes);
  const reps = moduleRepresentatives(components, a.boxes);
  assert.equal(reps.get("envs/stg::module.db"), "comp:envs/stg::module.db::google_sql_database_instance.main");
  assert.equal(reps.get("envs/stg::module.run"), "comp:envs/stg::module.run::google_cloud_run_v2_service.app");
});

test("liftedParent はモジュール箱だけをスキップし、ネットワーク/サブネット箱には留まること", () => {
  const env = stack("envs/stg", [res("module.net", "module", { mode: "module", source: "../../net" })]);
  const net = stack("net", [
    res("google_compute_network.vpc", "google_compute_network"),
    res("google_compute_instance.web", "google_compute_instance", { dependsOn: ["google_compute_network.vpc"] }),
    res("google_storage_bucket.assets", "google_storage_bucket"),
  ]);
  const a = buildArchitecture(env, [env, net]);
  const boxById = new Map(a.boxes.map((b) => [b.id, b]));
  const web = a.nodes.find((n) => n.resourceId === "google_compute_instance.web")!;
  const bucket = a.nodes.find((n) => n.resourceId === "google_storage_bucket.assets")!;
  // web sits in the VPC box (kept); bucket sits in the module box (lifted to top).
  assert.equal(liftedParent(web.parent, boxById), "envs/stg::module.net::google_compute_network.vpc");
  assert.equal(liftedParent(bucket.parent, boxById), undefined);
});
