import test from "node:test";
import assert from "node:assert/strict";
import { openapiRoutes } from "./openapi.ts";

test("OpenAPI 3 の paths × operations をルートにし、{id} を :id に正規化すること", () => {
  const routes = openapiRoutes(
    {
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
      paths: {
        "/users": { get: { summary: "list" }, post: { summary: "create" } },
        "/users/{id}": { get: {}, delete: {}, parameters: [{ name: "id", in: "path" }] },
      },
    },
    "openapi.yaml",
  )!;
  assert.deepEqual(
    routes.map((r) => [r.path, r.methods]),
    [
      ["/users", ["GET", "POST"]],
      ["/users/:id", ["GET", "DELETE"]],
    ],
  );
  assert.equal(routes[0].kind, "api");
  assert.equal(routes[0].methodsKnown, true);
  assert.equal(routes[0].file, "openapi.yaml");
});

test("Swagger 2 のとき、basePath を全パスの接頭辞にすること", () => {
  const routes = openapiRoutes(
    {
      swagger: "2.0",
      basePath: "/v1",
      paths: { "/pets": { get: {} } },
    },
    "swagger.json",
  )!;
  assert.deepEqual(
    routes.map((r) => r.path),
    ["/v1/pets"],
  );
});

test("OpenAPI 3 の servers は接頭辞にしないこと（絶対 URL でありうるため推測しない）", () => {
  const routes = openapiRoutes(
    {
      openapi: "3.0.0",
      servers: [{ url: "https://api.example.com/v2" }],
      paths: { "/x": { get: {} } },
    },
    "openapi.yaml",
  )!;
  assert.deepEqual(
    routes.map((r) => r.path),
    ["/x"],
  );
});

test("operation の無い path item は methods 空のルートとして残ること（apiNoMethods lint の対象）", () => {
  const routes = openapiRoutes({ openapi: "3.0.0", paths: { "/empty": {} } }, "openapi.yaml")!;
  assert.deepEqual(
    routes.map((r) => [r.path, r.methods]),
    [["/empty", []]],
  );
});

test("バージョンマーカーや paths の無い JSON/YAML は OpenAPI 文書でないとして null を返すこと", () => {
  assert.equal(openapiRoutes({ paths: {} }, "x.yaml"), null);
  assert.equal(openapiRoutes({ openapi: "3.0.0" }, "x.yaml"), null);
  assert.equal(openapiRoutes("not an object", "x.yaml"), null);
  assert.equal(openapiRoutes(null, "x.yaml"), null);
});
