import test from "node:test";
import assert from "node:assert/strict";
import { cachedRequest, cacheKey, shouldCache, isCachedChannel } from "./request-cache.ts";

const counter = (result: () => unknown) => {
  let calls = 0;
  const send = (_channel: string, _params?: unknown) => {
    calls += 1;
    return Promise.resolve(result());
  };
  return { send, count: () => calls };
};

test("ネットワーク系チャネルは同一パラメータの2回目以降、送信せずキャッシュを返すこと", async () => {
  const cache = new Map<string, Promise<unknown>>();
  const { send, count } = counter(() => ({ available: true, vulns: {} }));
  const a = await cachedRequest(cache, send, "packages.audit", { manifest: "package.json" });
  const b = await cachedRequest(cache, send, "packages.audit", { manifest: "package.json" });
  assert.equal(count(), 1);
  assert.deepEqual(a, b);
});

test("パラメータが異なる要求は別エントリとしてそれぞれ送信すること", async () => {
  const cache = new Map<string, Promise<unknown>>();
  const { send, count } = counter(() => ({ available: true, latest: {} }));
  await cachedRequest(cache, send, "packages.outdated", { manifest: "a/package.json" });
  await cachedRequest(cache, send, "packages.outdated", { manifest: "b/Cargo.toml" });
  assert.equal(count(), 2);
});

test("キャッシュ対象外のチャネル（ローカル即時系）は毎回送信すること", async () => {
  const cache = new Map<string, Promise<unknown>>();
  const { send, count } = counter(() => ({ tables: [] }));
  await cachedRequest(cache, send, "db.tables");
  await cachedRequest(cache, send, "db.tables");
  assert.equal(count(), 2);
  assert.equal(cache.size, 0);
  assert.ok(!isCachedChannel("packages.list")); // manifest 列挙はローカル fs → 常に新鮮
  assert.ok(!isCachedChannel("packages.installed"));
});

test("同時に同じ要求が走ったとき、進行中の promise を共有して送信は1回になること", async () => {
  const cache = new Map<string, Promise<unknown>>();
  const { send, count } = counter(() => ({ available: true, updates: {} }));
  const [a, b] = await Promise.all([
    cachedRequest(cache, send, "cicd.actionUpdates"),
    cachedRequest(cache, send, "cicd.actionUpdates"),
  ]);
  assert.equal(count(), 1);
  assert.deepEqual(a, b);
});

test("要求が失敗したときはキャッシュに残さず、次回再試行すること", async () => {
  const cache = new Map<string, Promise<unknown>>();
  let calls = 0;
  const send = () => {
    calls += 1;
    return calls === 1 ? Promise.reject(new Error("boom")) : Promise.resolve({ available: true, vulns: {} });
  };
  await assert.rejects(() => cachedRequest(cache, send, "image.vulns"));
  const ok = await cachedRequest(cache, send, "image.vulns");
  assert.equal(calls, 2);
  assert.deepEqual(ok, { available: true, vulns: {} });
});

test("available:false（オフライン/スキャナ無し）はキャッシュせず、次回再試行すること", async () => {
  const cache = new Map<string, Promise<unknown>>();
  let calls = 0;
  const send = () => {
    calls += 1;
    return Promise.resolve(calls === 1 ? { available: false, updates: {} } : { available: true, updates: {} });
  };
  const first = await cachedRequest(cache, send, "infra.imageUpdates");
  assert.deepEqual(first, { available: false, updates: {} }); // 結果自体はそのまま返す
  const second = await cachedRequest(cache, send, "infra.imageUpdates");
  assert.equal(calls, 2);
  assert.deepEqual(second, { available: true, updates: {} });
  // 成功後はキャッシュされる
  await cachedRequest(cache, send, "infra.imageUpdates");
  assert.equal(calls, 2);
});

test("packages.overview は全 manifest が unavailable のときだけキャッシュしないこと", () => {
  const allDown = {
    manifests: {
      a: { vulnAvailable: false, outdatedAvailable: false },
      b: { vulnAvailable: false, outdatedAvailable: false },
    },
  };
  const partial = {
    manifests: {
      a: { vulnAvailable: false, outdatedAvailable: false },
      b: { vulnAvailable: true, outdatedAvailable: false },
    },
  };
  assert.equal(shouldCache("packages.overview", allDown), false);
  assert.equal(shouldCache("packages.overview", partial), true);
  assert.equal(shouldCache("packages.overview", { manifests: {} }), true);
});

test("cacheKey はオブジェクトのキー順に依存しないこと", () => {
  assert.equal(
    cacheKey("packages.advisories", { name: "pg", ids: ["A", "B"] }),
    cacheKey("packages.advisories", { ids: ["A", "B"], name: "pg" }),
  );
  assert.notEqual(
    cacheKey("packages.advisories", { name: "pg", ids: ["A"] }),
    cacheKey("packages.advisories", { name: "pg", ids: ["B"] }),
  );
});
