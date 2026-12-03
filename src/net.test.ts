import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  HOST_POLICY,
  OnlineHttpError,
  ONLINE_HOSTS,
  OnlineChecksOff,
  buildUserAgent,
  createOnline,
  type OnlineOptions,
} from "./net.ts";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  redirect?: string;
  at: number;
}

interface Reply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/** A fetch that records each call and answers from `reply` (default: 200 with `{}`).
 *  `holdMs` keeps the request "in flight" for that long, so concurrency is observable. */
function fakeFetch(calls: Call[], reply: (call: Call) => Reply = () => ({}), holdMs = 0) {
  const state = { active: 0, maxActive: 0 };
  const impl = (async (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; redirect?: string },
  ) => {
    const call = {
      url,
      method: init?.method ?? "GET",
      headers: init?.headers ?? {},
      redirect: init?.redirect,
      at: Date.now(),
    };
    calls.push(call);
    state.active++;
    state.maxActive = Math.max(state.maxActive, state.active);
    if (holdMs) await new Promise((r) => setTimeout(r, holdMs));
    state.active--;
    const r = reply(call);
    const status = r.status ?? 200;
    const text = typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {});
    return { ok: status >= 200 && status < 300, status, headers: new Headers(r.headers), text: async () => text };
  }) as unknown as typeof fetch;
  return Object.assign(impl, { state });
}

/** A clock the test moves by hand. */
function manualClock(start = 1_000_000) {
  const clock = { t: start, now: () => clock.t, sleep: async (ms: number) => void (clock.t += ms) };
  return clock;
}

const OPTS = { timeoutMs: 1000 };

function make(options: OnlineOptions, enabled = true) {
  return createOnline(() => enabled, options);
}

test("オンライン確認が無効なとき、どの宛先にも通信せず OnlineChecksOff で失敗すること", async () => {
  const calls: Call[] = [];
  const online = make({ fetch: fakeFetch(calls) }, false);
  for (const host of ONLINE_HOSTS) {
    await assert.rejects(online.json(`https://${host}/x`, OPTS), OnlineChecksOff);
    await assert.rejects(online.text(`https://${host}/x`, OPTS), OnlineChecksOff);
  }
  assert.equal(calls.length, 0);
});

test("設定を切り替えたとき、結果を取り置いていても次の要求から反映されること", async () => {
  const calls: Call[] = [];
  let enabled = true;
  const online = createOnline(() => enabled, { fetch: fakeFetch(calls, () => ({ body: { ok: 1 } })) });
  assert.deepEqual(await online.json("https://api.osv.dev/v1/vulns/X", OPTS), { ok: 1 });
  enabled = false;
  await assert.rejects(online.json("https://api.osv.dev/v1/vulns/X", OPTS), OnlineChecksOff);
  assert.equal(calls.length, 1);
});

test("どの宛先のときも、同じ User-Agent（名前・版・連絡先の URL）を付け、呼び出し側のヘッダを足すこと", async () => {
  const calls: Call[] = [];
  const online = make({ fetch: fakeFetch(calls), userAgent: () => buildUserAgent("1.2.3") });
  for (const host of ONLINE_HOSTS)
    await online.json(`https://${host}/x`, { ...OPTS, headers: { accept: "application/json" } });
  await online.json("https://api.osv.dev/v1/querybatch", { ...OPTS, method: "POST", body: "{}" });
  assert.equal(calls.length, ONLINE_HOSTS.length + 1);
  for (const c of calls)
    assert.equal(
      c.headers["user-agent"],
      "backend-studio/1.2.3 (VS Code extension; +https://github.com/koedame/backend-studio)",
    );
  assert.equal(calls[0].headers.accept, "application/json");
});

test("一覧にないホストや https 以外のとき、通信せずに失敗すること", async () => {
  const calls: Call[] = [];
  const online = make({ fetch: fakeFetch(calls) });
  await assert.rejects(online.json("https://example.com/x", OPTS), /not a listed destination/);
  await assert.rejects(online.text("http://api.github.com/x/y/tags", OPTS), /not a listed destination/);
  await assert.rejects(online.json("https://github.com.evil.example/x", OPTS), /not a listed destination/);
  assert.equal(calls.length, 0);
});

test("要求を出すとき、リダイレクトを自動では辿らない設定にすること", async () => {
  const calls: Call[] = [];
  await make({ fetch: fakeFetch(calls) }).json("https://pypi.org/pypi/x/json", OPTS);
  assert.equal(calls[0].redirect, "manual");
});

test("リダイレクト先が一覧にあるホストの https のとき、辿って最後の応答を返すこと", async () => {
  const calls: Call[] = [];
  const online = make({
    fetch: fakeFetch(calls, (c) =>
      c.url === "https://pypi.org/pypi/Foo/json"
        ? { status: 301, headers: { location: "/pypi/foo/json" } }
        : { body: { ok: true } },
    ),
  });
  assert.deepEqual(await online.json("https://pypi.org/pypi/Foo/json", OPTS), { ok: true });
  assert.deepEqual(
    calls.map((c) => c.url),
    ["https://pypi.org/pypi/Foo/json", "https://pypi.org/pypi/foo/json"],
  );
});

test("リダイレクト先が一覧にないホストや https 以外のとき、そこへ通信せずに失敗すること", async () => {
  for (const location of [
    "https://example.com/x",
    "http://pypi.org/x",
    "https://pypi.org.evil.example/x",
    "file:///etc/passwd",
  ]) {
    const calls: Call[] = [];
    const online = make({ fetch: fakeFetch(calls, () => ({ status: 302, headers: { location } })) });
    await assert.rejects(
      online.json("https://pypi.org/pypi/x/json", OPTS),
      /not a listed destination|Invalid URL/,
      location,
    );
    assert.equal(calls.length, 1, location);
  }
});

test("リダイレクトが続き過ぎるとき、打ち切って失敗すること", async () => {
  const calls: Call[] = [];
  const online = make({
    fetch: fakeFetch(calls, () => ({ status: 302, headers: { location: "https://pypi.org/loop" } })),
  });
  await assert.rejects(online.json("https://pypi.org/pypi/x/json", OPTS), /Too many redirects/);
  assert.ok(calls.length <= 7);
});

test("POST がリダイレクトで返されたとき、辿らずに OnlineHttpError で失敗すること", async () => {
  const calls: Call[] = [];
  const online = make({
    fetch: fakeFetch(calls, () => ({ status: 307, headers: { location: "https://api.osv.dev/v1/other" } })),
  });
  await assert.rejects(
    online.json("https://api.osv.dev/v1/query", { ...OPTS, method: "POST", body: "{}" }),
    (e: unknown) => e instanceof OnlineHttpError && e.status === 307,
  );
  assert.equal(calls.length, 1);
});

test("応答が 2xx でないとき、ステータス付きの OnlineHttpError として投げること", async () => {
  const online = make({ fetch: fakeFetch([], () => ({ status: 404 })) });
  await assert.rejects(online.json("https://pypi.org/pypi/x/json", OPTS), (e: unknown) => {
    return e instanceof OnlineHttpError && e.status === 404 && /404/.test(e.message);
  });
});

test("同じ宛先へ同時に出す要求のとき、宛先ごとの同時実行数の上限を超えないこと", async () => {
  const calls: Call[] = [];
  const f = fakeFetch(calls, () => ({}), 10);
  const online = make({ fetch: f, policy: { "repo.packagist.org": { maxConcurrent: 3 } } });
  await Promise.all(
    Array.from({ length: 12 }, (_, i) => online.json(`https://repo.packagist.org/p2/a/b${i}.json`, OPTS)),
  );
  assert.equal(calls.length, 12);
  assert.equal(f.state.maxActive, 3);
});

test("別々の画面が同じ宛先へ出す要求のとき、宛先の上限は画面をまたいで共有されること", async () => {
  const f = fakeFetch([], () => ({}), 10);
  const online = make({ fetch: f, policy: { "rubygems.org": { maxConcurrent: 2, minIntervalMs: 0 } } });
  const screen = (n: number) =>
    Array.from({ length: 8 }, (_, i) =>
      online.json(`https://rubygems.org/api/v1/versions/g${n}-${i}/latest.json`, OPTS),
    );
  await Promise.all([...screen(1), ...screen(2), ...screen(3)]);
  assert.equal(f.state.maxActive, 2);
});

test("宛先に最小間隔があるとき、要求の開始が間隔以上あくこと", async () => {
  const calls: Call[] = [];
  const online = make({ fetch: fakeFetch(calls), policy: { "rubygems.org": { maxConcurrent: 4, minIntervalMs: 40 } } });
  await Promise.all(
    Array.from({ length: 4 }, (_, i) => online.json(`https://rubygems.org/api/v1/versions/g${i}/latest.json`, OPTS)),
  );
  const starts = calls.map((c) => c.at).sort((a, b) => a - b);
  // `at` is when the fake fetch ran, not when the gate released the request, so
  // a busy event loop can shift one start by several ms. Without the interval
  // the gaps would be ~0ms, so half the interval still proves it is enforced.
  for (let i = 1; i < starts.length; i++)
    assert.ok(starts[i] - starts[i - 1] >= 20, `gap ${starts[i] - starts[i - 1]}ms`);
});

test("ある宛先の上限で待たされているとき、別の宛先の要求は待たされないこと", async () => {
  const calls: Call[] = [];
  const online = make({
    fetch: fakeFetch(calls),
    policy: { "rubygems.org": { maxConcurrent: 1, minIntervalMs: 200 } },
  });
  await online.json("https://rubygems.org/api/v1/versions/a/latest.json", OPTS);
  const slow = online.json("https://rubygems.org/api/v1/versions/b/latest.json", OPTS);
  const before = Date.now();
  await online.json("https://pypi.org/pypi/x/json", OPTS);
  assert.ok(Date.now() - before < 100);
  await slow;
});

test("提供元が定めた上限のとき、宛先ごとの既定の上限がそれを超えないこと", () => {
  // Packagist: at most 10 concurrent requests.
  assert.ok(HOST_POLICY["repo.packagist.org"].maxConcurrent <= 10);
  // RubyGems: 10 requests per second for the API.
  const rg = HOST_POLICY["rubygems.org"];
  assert.ok(1000 / rg.minIntervalMs <= 10);
  // GitHub REST without a token: 60 requests an hour, so answers are kept for an hour.
  assert.ok(HOST_POLICY["api.github.com"].cacheTtlMs >= 60 * 60 * 1000);
  for (const host of ONLINE_HOSTS) assert.ok(HOST_POLICY[host].maxConcurrent >= 1, host);
});

test("同じ URL を取り置き期間内にもう一度頼むとき、通信せずに前の結果を返すこと", async () => {
  const calls: Call[] = [];
  const clock = manualClock();
  const online = make({ fetch: fakeFetch(calls, () => ({ body: { version: "4.0.0" } })), clock });
  assert.deepEqual(await online.json("https://registry.npmjs.org/express/latest", OPTS), { version: "4.0.0" });
  clock.t += 60_000;
  assert.deepEqual(await online.json("https://registry.npmjs.org/express/latest", OPTS), { version: "4.0.0" });
  assert.equal(calls.length, 1);
});

test("同じ URL を同時に頼むとき、1 回の通信を共有すること", async () => {
  const calls: Call[] = [];
  const online = make({ fetch: fakeFetch(calls, () => ({ body: "x" }), 10) });
  const results = await Promise.all(Array.from({ length: 5 }, () => online.text("https://pypi.org/pypi/x/json", OPTS)));
  assert.equal(calls.length, 1);
  assert.deepEqual(results, ["x", "x", "x", "x", "x"]);
});

test("取り置き期間が過ぎたとき、ETag と Last-Modified を付けて問い直し、304 なら前の結果を返すこと", async () => {
  const calls: Call[] = [];
  const clock = manualClock();
  const online = make({
    fetch: fakeFetch(calls, (c) =>
      c.headers["if-none-match"]
        ? { status: 304 }
        : {
            body: { info: { version: "1.0" } },
            headers: { etag: '"abc"', "last-modified": "Wed, 01 Oct 2026 00:00:00 GMT" },
          },
    ),
    clock,
    policy: { "pypi.org": { cacheTtlMs: 1000 } },
  });
  await online.json("https://pypi.org/pypi/x/json", OPTS);
  clock.t += 5000;
  assert.deepEqual(await online.json("https://pypi.org/pypi/x/json", OPTS), { info: { version: "1.0" } });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].headers["if-none-match"], '"abc"');
  assert.equal(calls[1].headers["if-modified-since"], "Wed, 01 Oct 2026 00:00:00 GMT");
  // The 304 renewed the entry: no third request right after.
  await online.json("https://pypi.org/pypi/x/json", OPTS);
  assert.equal(calls.length, 2);
});

test("POST のとき、結果を取り置かず毎回通信すること", async () => {
  const calls: Call[] = [];
  const online = make({ fetch: fakeFetch(calls, () => ({ body: { results: [] } })) });
  const init = { ...OPTS, method: "POST", body: "{}" };
  await online.json("https://api.osv.dev/v1/querybatch", init);
  await online.json("https://api.osv.dev/v1/querybatch", init);
  assert.equal(calls.length, 2);
});

test("失敗した応答のとき、取り置かずに次の要求で問い直すこと", async () => {
  const calls: Call[] = [];
  let status = 500;
  const online = make({ fetch: fakeFetch(calls, () => ({ status })) });
  await assert.rejects(online.json("https://pypi.org/pypi/x/json", OPTS));
  status = 200;
  await online.json("https://pypi.org/pypi/x/json", OPTS);
  assert.equal(calls.length, 2);
});

test("429 と Retry-After を受けたとき、その間は同じ宛先へ通信せず、別の宛先と期間後は通信すること", async () => {
  const calls: Call[] = [];
  const clock = manualClock();
  const online = make({
    fetch: fakeFetch(calls, (c) =>
      c.url.includes("limited") ? { status: 429, headers: { "retry-after": "120" } } : {},
    ),
    clock,
  });
  await assert.rejects(online.json("https://rubygems.org/api/v1/versions/limited/latest.json", OPTS), /429/);
  await assert.rejects(online.json("https://rubygems.org/api/v1/versions/other/latest.json", OPTS), /429/);
  assert.equal(calls.length, 1);
  await online.json("https://pypi.org/pypi/x/json", OPTS);
  assert.equal(calls.length, 2);
  clock.t += 121_000;
  await online.json("https://rubygems.org/api/v1/versions/other/latest.json", OPTS);
  assert.equal(calls.length, 3);
});

test("GitHub が上限切れ（403 と x-ratelimit-remaining 0）を返したとき、リセット時刻まで通信しないこと", async () => {
  const calls: Call[] = [];
  const clock = manualClock(1_000_000);
  const reset = String(Math.ceil(clock.now() / 1000) + 600);
  const online = make({
    fetch: fakeFetch(calls, () => ({
      status: 403,
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset },
    })),
    clock,
  });
  await assert.rejects(online.json("https://api.github.com/repos/a/b/tags", OPTS), /403/);
  await assert.rejects(online.json("https://api.github.com/repos/c/d/tags", OPTS), /429/);
  assert.equal(calls.length, 1);
  clock.t += 601_000;
  await assert.rejects(online.json("https://api.github.com/repos/c/d/tags", OPTS), /403/);
  assert.equal(calls.length, 2);
});

test("宛先を README の表と突き合わせたとき、過不足がないこと", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const start = readme.indexOf("## Network access and privacy");
  assert.ok(start >= 0, "README に 'Network access and privacy' の節がない");
  const section = readme.slice(start, readme.indexOf("\n## ", start + 1));
  const documented = new Set<string>();
  for (const line of section.split("\n")) {
    if (!line.startsWith("|")) continue;
    const destination = line.split("|")[2] ?? "";
    for (const m of destination.matchAll(/`([^`]+)`/g)) documented.add(m[1]);
  }
  assert.deepEqual([...documented].sort(), [...ONLINE_HOSTS].sort());
});

test("src のほかのファイルのとき、net.ts を通さない fetch を呼んでいないこと", () => {
  const dir = new URL("./", import.meta.url);
  const offenders = readdirSync(dir)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".live-test.ts") && f !== "net.ts")
    .filter((f) => /(?<![\w.])fetch\s*\(|\bXMLHttpRequest\b|node:https?/.test(readFileSync(new URL(f, dir), "utf8")));
  assert.deepEqual(offenders, []);
});

test("利用者が何も設定していないとき、オンライン確認が既定でオフであること", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.contributes.configuration.properties["backendStudio.onlineChecks"].default, false);
  const host = readFileSync(new URL("./extension.ts", import.meta.url), "utf8");
  assert.match(host, /get<boolean>\("onlineChecks"\) \?\? false/);
});
