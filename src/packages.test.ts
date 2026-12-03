import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseManifest,
  depsFromPkg,
  installedInfo,
  normalizeRepository,
  isSafeDepName,
  workspaceGlobs,
  parseScripts,
  selectFallbackAnchors,
  npmLockInfo,
  packageLockInfo,
  yarnLockInfo,
  pnpmLockInfo,
  bunLockInfo,
  parseCargoManifest,
  cargoWorkspaceMembers,
  cargoWorkspaceVersion,
  cargoLockInfo,
  parsePep508,
  parsePyproject,
  parseRequirementsTxt,
  parsePipfile,
  uvWorkspaceMembers,
  pythonTomlLockInfo,
  pipfileLockInfo,
  parseGemfile,
  parseGemspec,
  mergeGemDeps,
  gemfileLockInfo,
  parseComposerJson,
  composerLockInfo,
  parseGoMod,
  goWorkUses,
  goModInfo,
} from "./packages.ts";

test("依存4テーブルがあるとき、prod/dev/peer/optional の種別付きで全部返すこと", () => {
  const m = parseManifest(
    "package.json",
    JSON.stringify({
      name: "app",
      version: "1.0.0",
      dependencies: { react: "^18.2.0" },
      devDependencies: { typescript: "5.4.0" },
      peerDependencies: { vue: "^3" },
      optionalDependencies: { fsevents: "^2" },
    }),
  );
  assert.equal(m?.name, "app");
  assert.equal(m?.version, "1.0.0");
  assert.deepEqual(m?.deps, [
    { name: "react", range: "^18.2.0", type: "prod" },
    { name: "typescript", range: "5.4.0", type: "dev" },
    { name: "vue", range: "^3", type: "peer" },
    { name: "fsevents", range: "^2", type: "optional" },
  ]);
});

test("依存テーブルが空のとき、deps は空配列になること", () => {
  const m = parseManifest("package.json", JSON.stringify({ name: "x", version: "0.0.1" }));
  assert.deepEqual(m?.deps, []);
});

test("同名が dependencies と optionalDependencies 両方にあるとき、optional として1回だけ出ること（リグレッション: npm は optional を両方に書く）", () => {
  const deps = depsFromPkg({
    dependencies: { fsevents: "^2.3.0", lodash: "^4" },
    optionalDependencies: { fsevents: "^2.3.0" },
  });
  // fsevents appears once as optional; lodash stays prod; first-seen order kept.
  assert.deepEqual(deps, [
    { name: "fsevents", range: "^2.3.0", type: "optional" },
    { name: "lodash", range: "^4", type: "prod" },
  ]);
});

test("宣言レンジが文字列でないとき、空文字レンジで取り込むこと", () => {
  const deps = depsFromPkg({ dependencies: { weird: 123 as unknown as string } });
  assert.deepEqual(deps, [{ name: "weird", range: "", type: "prod" }]);
});

test("JSON が壊れているとき、parseManifest は null を返すこと", () => {
  assert.equal(parseManifest("package.json", "{ not json"), null);
});

test("インストール済 package.json から version/description/license と依存マップを読むこと", () => {
  const info = installedInfo(
    JSON.stringify({
      name: "express",
      version: "4.19.2",
      description: "web framework",
      license: "MIT",
      homepage: "https://expressjs.com/",
      repository: { type: "git", url: "git+https://github.com/expressjs/express.git" },
      dependencies: { accepts: "~1.3.8", "body-parser": "1.20.2" },
      devDependencies: { mocha: "^10" },
    }),
  );
  assert.deepEqual(info, {
    version: "4.19.2",
    description: "web framework",
    license: "MIT",
    homepage: "https://expressjs.com/",
    repository: "https://github.com/expressjs/express",
    // only runtime dependencies feed the map; devDependencies are excluded
    deps: [
      { name: "accepts", range: "~1.3.8" },
      { name: "body-parser", range: "1.20.2" },
    ],
  });
});

test("license が旧形式（object.type / licenses 配列）のとき、型名を取り出すこと", () => {
  assert.equal(installedInfo(JSON.stringify({ license: { type: "Apache-2.0", url: "x" } })).license, "Apache-2.0");
  assert.equal(
    installedInfo(JSON.stringify({ licenses: [{ type: "MIT" }, { type: "GPL-3.0" }] })).license,
    "MIT OR GPL-3.0",
  );
});

test("インストール済 package.json が壊れているとき、空の InstalledInfo を返すこと", () => {
  assert.deepEqual(installedInfo("nope"), {
    version: "",
    description: "",
    license: "",
    homepage: "",
    repository: "",
    deps: [],
  });
});

test("repository を https の素の URL に正規化すること（git+/ssh/.git/shorthand）", () => {
  assert.equal(normalizeRepository("git+https://github.com/u/r.git"), "https://github.com/u/r");
  assert.equal(normalizeRepository("git://github.com/u/r.git"), "https://github.com/u/r");
  assert.equal(normalizeRepository("git+ssh://git@github.com/u/r.git"), "https://github.com/u/r");
  assert.equal(normalizeRepository("git@github.com:u/r.git"), "https://github.com/u/r");
  assert.equal(normalizeRepository("github:user/repo"), "https://github.com/user/repo");
  assert.equal(normalizeRepository("user/repo"), "https://github.com/user/repo");
  assert.equal(normalizeRepository({ url: "https://gitlab.com/g/p" }), "https://gitlab.com/g/p");
});

test("repository が解決できない値のとき、空文字を返して壊れたリンクを作らないこと", () => {
  assert.equal(normalizeRepository(""), "");
  assert.equal(normalizeRepository("not a url"), "");
  assert.equal(normalizeRepository(42), "");
});

test("npm の workspaces 配列のとき、ディレクトリ globs を返すこと", () => {
  assert.deepEqual(workspaceGlobs({ workspaces: ["apps/*", "packages/*"] }), {
    include: ["apps/*", "packages/*"],
    exclude: [],
  });
});

test("yarn の workspaces オブジェクト形式（{packages}）のとき、packages を読むこと", () => {
  assert.deepEqual(workspaceGlobs({ workspaces: { packages: ["libs/*"], nohoist: ["**/x"] } }), {
    include: ["libs/*"],
    exclude: [],
  });
});

test("pnpm-workspace.yaml の packages のとき、それも含めること", () => {
  assert.deepEqual(workspaceGlobs(null, ["apps/*", "packages/*", "vendor/x/packages/npm"]), {
    include: ["apps/*", "packages/*", "vendor/x/packages/npm"],
    exclude: [],
  });
});

test("! 始まりのエントリのとき、exclude に分けること（pnpm の除外）", () => {
  assert.deepEqual(workspaceGlobs(null, ["packages/*", "!packages/internal-tools", "!**/test/**"]), {
    include: ["packages/*"],
    exclude: ["packages/internal-tools", "**/test/**"],
  });
});

test("workspace 宣言が無いとき、include が空（単一パッケージ）になること", () => {
  assert.deepEqual(workspaceGlobs({ name: "app", dependencies: {} }, undefined), { include: [], exclude: [] });
});

test("末尾スラッシュや非文字列・重複が混じるとき、正規化・除去・重複排除すること", () => {
  assert.deepEqual(workspaceGlobs({ workspaces: ["apps/", "apps/*", "apps/*", 42, ".", ""] }), {
    include: ["apps", "apps/*"],
    exclude: [],
  });
});

test("フォールバック探索の dir 候補のとき、重複排除・最浅優先・名前順で並べること", () => {
  assert.deepEqual(selectFallbackAnchors(["services/api", "backend", "backend", "apps/web"], 8), [
    "backend",
    "apps/web",
    "services/api",
  ]);
});

test("ルート直下（dir が空文字）の候補のとき、除外すること（ルートは別途走査済み）", () => {
  assert.deepEqual(selectFallbackAnchors(["", "backend"], 8), ["backend"]);
});

test("maxDepth を超える深い候補のとき、暴走ガードとして落とすこと", () => {
  assert.deepEqual(selectFallbackAnchors(["a/b", "a/b/c/d/e"], 2), ["a/b"]);
});

test("依存名がパス区切りや .. を含むとき、isSafeDepName が拒否すること（パストラバーサル防止）", () => {
  assert.equal(isSafeDepName("react"), true);
  assert.equal(isSafeDepName("@scope/pkg"), true);
  assert.equal(isSafeDepName("lodash.merge"), true);
  assert.equal(isSafeDepName("../etc/passwd"), false);
  assert.equal(isSafeDepName(".."), false);
  assert.equal(isSafeDepName("a/b/c"), false);
  assert.equal(isSafeDepName("/abs"), false);
});

test("package.json を解析したとき、ecosystem=npm・resolution=locked が付くこと（lock 一次に統一）", () => {
  const m = parseManifest("package.json", JSON.stringify({ name: "x", version: "1", dependencies: { a: "^1" } }));
  assert.equal(m?.ecosystem, "npm");
  assert.equal(m?.resolution, "locked");
});

/* ------------------------------------------------------- npm lock files */

test("package-lock.json v3 の packages マップから、トップレベル依存の版とサブ依存を取ること", () => {
  const info = packageLockInfo(
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { name: "app" },
        "node_modules/express": { version: "4.18.2", dependencies: { "body-parser": "1.20.1" } },
        "node_modules/@scope/pkg": { version: "2.0.0" },
        "node_modules/express/node_modules/qs": { version: "6.11.0" }, // ネストは拾わない
      },
    }),
  );
  assert.equal(info.express.version, "4.18.2");
  assert.deepEqual(info.express.deps, [{ name: "body-parser", range: "1.20.1" }]);
  assert.equal(info["@scope/pkg"].version, "2.0.0");
  assert.equal("qs" in info, false);
});

test("package-lock.json v1（dependencies ネスト）でも版を取れること", () => {
  const info = packageLockInfo(
    JSON.stringify({ lockfileVersion: 1, dependencies: { lodash: { version: "4.17.21" } } }),
  );
  assert.equal(info.lodash.version, "4.17.21");
});

test("yarn.lock（クラシック）の複合キーと dependencies ブロックを解釈すること", () => {
  const info = yarnLockInfo(`
"@babel/core@^7.0.0", "@babel/core@^7.20.0":
  version "7.20.5"
  resolved "https://registry.yarnpkg.com/@babel/core/-/core-7.20.5.tgz"
  dependencies:
    "@babel/code-frame" "^7.18.6"
    semver "^6.3.0"

lodash@^4.17.0:
  version "4.17.21"
`);
  assert.equal(info["@babel/core"].version, "7.20.5");
  assert.deepEqual(info["@babel/core"].deps, [
    { name: "@babel/code-frame", range: "^7.18.6" },
    { name: "semver", range: "^6.3.0" },
  ]);
  assert.equal(info.lodash.version, "4.17.21");
});

test("pnpm-lock.yaml の packages キー（/name@ver・スコープ・peer 接尾辞・旧 /name/ver）を解釈すること", () => {
  const info = pnpmLockInfo(`
packages:
  /lodash@4.17.21:
    resolution: {integrity: sha512-x}
  /@babel/core@7.20.5:
    dependencies:
      semver: 6.3.0
  /react-dom@18.2.0(react@18.2.0):
    resolution: {integrity: sha512-y}
  /old-style/1.0.0:
    resolution: {integrity: sha512-z}
`);
  assert.equal(info.lodash.version, "4.17.21");
  assert.equal(info["@babel/core"].version, "7.20.5");
  assert.deepEqual(info["@babel/core"].deps, [{ name: "semver", range: "6.3.0" }]);
  assert.equal(info["react-dom"].version, "18.2.0"); // peer 接尾辞を除去
  assert.equal(info["old-style"].version, "1.0.0");
});

test("bun.lock（JSONC・末尾カンマ）の packages タプルから name@version を取ること", () => {
  const info = bunLockInfo(`{
  "lockfileVersion": 1,
  "packages": {
    "express": ["express@4.18.2", "", { "dependencies": { "qs": "6.11.0" } }, "sha512-aaa"],
    "@scope/pkg": ["@scope/pkg@2.0.0", "", {}, "sha512-bbb"],
  }
}`);
  assert.equal(info.express.version, "4.18.2");
  assert.deepEqual(info.express.deps, [{ name: "qs", range: "6.11.0" }]);
  assert.equal(info["@scope/pkg"].version, "2.0.0");
});

test("npmLockInfo は lock ファイル名で適切なパーサに振り分けること", () => {
  assert.equal(npmLockInfo("yarn.lock", 'lodash@^4:\n  version "4.17.21"\n').lodash.version, "4.17.21");
  assert.equal(
    npmLockInfo("package-lock.json", JSON.stringify({ packages: { "node_modules/a": { version: "1.0.0" } } })).a
      .version,
    "1.0.0",
  );
});

/* ----------------------------------------------------------------- Cargo */

test("Cargo.toml に dependencies/dev-dependencies/build-dependencies があるとき、prod/dev/build の種別で返すこと", () => {
  const m = parseCargoManifest(
    "crates/cli/Cargo.toml",
    `
[package]
name = "cli"
version = "0.5.0"

[dependencies]
clap = { version = "4", features = ["derive"] }
serde = "1.0"
local = { path = "../local" }
shared = { workspace = true }

[dev-dependencies]
assert_cmd = "2"

[build-dependencies]
cc = "1"
`,
  );
  assert.equal(m?.ecosystem, "cargo");
  assert.equal(m?.resolution, "locked");
  assert.equal(m?.name, "cli");
  assert.deepEqual(m?.deps, [
    { name: "clap", range: "4", type: "prod" },
    { name: "serde", range: "1.0", type: "prod" },
    { name: "local", range: "path:../local", type: "prod" },
    { name: "shared", range: "workspace", type: "prod" },
    { name: "assert_cmd", range: "2", type: "dev" },
    { name: "cc", range: "1", type: "build" },
  ]);
});

test("Cargo.toml に [target.'cfg(...)'.dependencies] があるとき、それも prod として取り込むこと", () => {
  const m = parseCargoManifest(
    "Cargo.toml",
    `
[package]
name = "p"
[dependencies]
core = "1"
[target.'cfg(windows)'.dependencies]
winapi = "0.3"
`,
  );
  assert.deepEqual(m?.deps.map((d) => d.name).sort(), ["core", "winapi"]);
});

test("仮想ワークスペースの Cargo.toml（[workspace] のみ・[package] 無し）のとき、deps 空・name 空になること（host が一覧から落とす）", () => {
  const m = parseCargoManifest(
    "Cargo.toml",
    `
[workspace]
members = ["crates/*"]
[workspace.package]
edition = "2024"
`,
  );
  assert.equal(m?.name, "");
  assert.deepEqual(m?.deps, []);
});

test("[workspace] members と exclude があるとき、include/exclude の glob に分けること", () => {
  assert.deepEqual(
    cargoWorkspaceMembers(
      `[workspace]\nmembers = ["crates/*", "apps/desktop/src-tauri"]\nexclude = ["apps/desktop/src-tauri"]\n`,
    ),
    { include: ["crates/*", "apps/desktop/src-tauri"], exclude: ["apps/desktop/src-tauri"] },
  );
});

test("Cargo.lock を解析したとき、name→version と '名前 バージョン' 形式の sub-deps を返すこと", () => {
  const info = cargoLockInfo(`
version = 4

[[package]]
name = "aho-corasick"
version = "1.1.4"
source = "registry+https://github.com/rust-lang/crates.io-index"
dependencies = [
 "memchr",
]

[[package]]
name = "clap"
version = "4.6.1"
dependencies = [
 "clap_builder",
 "clap_derive 4.5.0",
]
`);
  assert.equal(info["aho-corasick"].version, "1.1.4");
  assert.deepEqual(info["aho-corasick"].deps, [{ name: "memchr", range: "" }]);
  assert.deepEqual(info.clap.deps, [
    { name: "clap_builder", range: "" },
    { name: "clap_derive", range: "4.5.0" },
  ]);
});

/* ---------------------------------------------------------------- Python */

test("PEP 508 文字列のとき、名前と制約に分け、extras・環境マーカーを除くこと", () => {
  assert.deepEqual(parsePep508("brother-ql>=0.9.4"), { name: "brother-ql", range: ">=0.9.4" });
  assert.deepEqual(parsePep508("requests[security]==2.31.0"), { name: "requests", range: "==2.31.0" });
  assert.deepEqual(parsePep508('pytest >= 7 ; python_version < "3.9"'), { name: "pytest", range: ">= 7" });
  assert.deepEqual(parsePep508("flask"), { name: "flask", range: "" });
});

test("PEP 508 で options/コメント/素のURL のとき、null を返すこと", () => {
  assert.equal(parsePep508("# a comment"), null);
  assert.equal(parsePep508("--extra-index-url https://x"), null);
  assert.equal(parsePep508("-e ."), null);
  assert.equal(parsePep508("https://example.com/x.whl"), null);
});

test("pyproject(PEP621) のとき、dependencies=prod・optional-dependencies=optional・dependency-groups=dev で返すこと", () => {
  const m = parsePyproject(
    "pyproject.toml",
    `
[project]
name = "svc"
version = "0.1.0"
dependencies = ["fastapi>=0.110", "pydantic>=2"]

[project.optional-dependencies]
pg = ["psycopg[binary]>=3"]

[dependency-groups]
dev = ["pytest>=8", "ruff"]
`,
  );
  assert.equal(m?.ecosystem, "python");
  assert.deepEqual(m?.deps, [
    { name: "fastapi", range: ">=0.110", type: "prod" },
    { name: "pydantic", range: ">=2", type: "prod" },
    { name: "psycopg", range: ">=3", type: "optional" },
    { name: "pytest", range: ">=8", type: "dev" },
    { name: "ruff", range: "", type: "dev" },
  ]);
});

test("pyproject(Poetry) のとき、tool.poetry.dependencies=prod（python 除外）・group.dev=dev で返すこと", () => {
  const m = parsePyproject(
    "pyproject.toml",
    `
[tool.poetry]
name = "svc"
version = "1.0.0"

[tool.poetry.dependencies]
python = "^3.12"
requests = "^2.31"
httpx = { version = "^0.27", optional = true }

[tool.poetry.group.dev.dependencies]
pytest = "^8"
`,
  );
  assert.deepEqual(m?.deps, [
    { name: "requests", range: "^2.31", type: "prod" },
    { name: "httpx", range: "^0.27", type: "prod" },
    { name: "pytest", range: "^8", type: "dev" },
  ]);
});

test("requirements.txt のとき、各行を prod 依存にし、options/コメント/インラインコメントを除くこと", () => {
  const m = parseRequirementsTxt(
    "requirements.txt",
    `
slack-bolt==1.21.3
torch==2.5.1+cpu  # CPU build
--extra-index-url https://download.pytorch.org/whl/cpu
# a comment
faster-whisper==1.1.0
`,
  );
  assert.deepEqual(m?.deps, [
    { name: "slack-bolt", range: "==1.21.3", type: "prod" },
    { name: "torch", range: "==2.5.1+cpu", type: "prod" },
    { name: "faster-whisper", range: "==1.1.0", type: "prod" },
  ]);
});

test("Pipfile のとき、[packages]=prod・[dev-packages]=dev で返すこと", () => {
  const m = parsePipfile(
    "Pipfile",
    `
[packages]
flask = "*"
requests = "==2.31.0"

[dev-packages]
pytest = "*"
`,
  );
  assert.deepEqual(m?.deps, [
    { name: "flask", range: "*", type: "prod" },
    { name: "requests", range: "==2.31.0", type: "prod" },
    { name: "pytest", range: "*", type: "dev" },
  ]);
});

test("uv.lock 形式（[[package]] + dependencies=[{name}]）のとき、version と sub-deps を返すこと", () => {
  const info = pythonTomlLockInfo(`
[[package]]
name = "brother-ql"
version = "0.9.4"
dependencies = [
    { name = "attrs" },
    { name = "pillow" },
]
`);
  assert.equal(info["brother-ql"].version, "0.9.4");
  assert.deepEqual(info["brother-ql"].deps, [
    { name: "attrs", range: "" },
    { name: "pillow", range: "" },
  ]);
});

test("Pipfile.lock のとき、default/develop から version を読み == を外すこと", () => {
  const info = pipfileLockInfo(
    JSON.stringify({
      default: { flask: { version: "==3.0.3" } },
      develop: { pytest: { version: "==8.2.0" } },
    }),
  );
  assert.equal(info.flask.version, "3.0.3");
  assert.equal(info.pytest.version, "8.2.0");
});

test("[tool.uv.workspace] members があるとき、glob を返すこと", () => {
  assert.deepEqual(
    uvWorkspaceMembers(`[tool.uv.workspace]\nmembers = ["packages/*"]\nexclude = ["packages/legacy"]\n`),
    { include: ["packages/*"], exclude: ["packages/legacy"] },
  );
});

/* ------------------------------------------------------------------ Ruby */

test("Gemfile のとき、gem 行を読み、group ブロック/インライン group の test・development を dev に割り当てること", () => {
  const m = parseGemfile(
    "Gemfile",
    `
source "https://rubygems.org"
gem "rails", "~> 7.1"
gem "puma"
gem "pry", group: :development

group :test do
  gem "rspec"
  gem "factory_bot"
end
`,
  );
  assert.equal(m.ecosystem, "ruby");
  assert.deepEqual(m.deps, [
    { name: "rails", range: "~> 7.1", type: "prod" },
    { name: "puma", range: "", type: "prod" },
    { name: "pry", range: "", type: "dev" },
    { name: "rspec", range: "", type: "dev" },
    { name: "factory_bot", range: "", type: "dev" },
  ]);
});

test("gemspec の add_dependency/add_development_dependency のとき、prod/dev で取り出すこと", () => {
  assert.deepEqual(
    parseGemspec(`
  spec.add_dependency "rails", ">= 5.2"
  spec.add_development_dependency "pg"
  spec.add_runtime_dependency("zeitwerk", "~> 2.6")
`),
    [
      { name: "rails", range: ">= 5.2", type: "prod" },
      { name: "pg", range: "", type: "dev" },
      { name: "zeitwerk", range: "~> 2.6", type: "prod" },
    ],
  );
});

test("Gemfile と gemspec をマージするとき、名前で重複排除し Gemfile を優先すること", () => {
  const merged = mergeGemDeps(
    [{ name: "rake", range: "", type: "prod" }],
    [
      { name: "rails", range: ">= 5.2", type: "prod" },
      { name: "rake", range: "13", type: "dev" },
    ],
  );
  assert.deepEqual(merged, [
    { name: "rake", range: "", type: "prod" },
    { name: "rails", range: ">= 5.2", type: "prod" },
  ]);
});

test("Gemfile.lock の specs を解析したとき、name→version と 6 スペース下位行の sub-deps を返すこと", () => {
  const info = gemfileLockInfo(`PATH
  remote: .
  specs:
    my_gem (0.8.0)
      rails (>= 5.2)

GEM
  remote: https://rubygems.org/
  specs:
    actionpack (8.1.3)
      actionview (= 8.1.3)
      rack (>= 2.2.4)
    rack (3.1.8)

PLATFORMS
  ruby
`);
  assert.equal(info.actionpack.version, "8.1.3");
  assert.deepEqual(info.actionpack.deps, [
    { name: "actionview", range: "= 8.1.3" },
    { name: "rack", range: ">= 2.2.4" },
  ]);
  assert.equal(info.rack.version, "3.1.8");
  assert.equal(info.my_gem.version, "0.8.0"); // PATH specs too
});

/* -------------------------------------------------------------- Composer */

test("composer.json のとき、require=prod・require-dev=dev で、php/ext-* を除くこと", () => {
  const m = parseComposerJson(
    "composer.json",
    JSON.stringify({
      name: "acme/app",
      require: { php: ">=8.2", "ext-json": "*", "laravel/framework": "^11.0" },
      "require-dev": { "phpunit/phpunit": "^11.0" },
    }),
  );
  assert.equal(m?.ecosystem, "composer");
  assert.deepEqual(m?.deps, [
    { name: "laravel/framework", range: "^11.0", type: "prod" },
    { name: "phpunit/phpunit", range: "^11.0", type: "dev" },
  ]);
});

test("composer.lock のとき、version・license(配列)・homepage/source・require を読むこと", () => {
  const info = composerLockInfo(
    JSON.stringify({
      packages: [
        {
          name: "laravel/framework",
          version: "v11.9.2",
          description: "The Laravel Framework.",
          license: ["MIT"],
          homepage: "https://laravel.com",
          source: { url: "https://github.com/laravel/framework.git" },
          require: { php: "^8.2", "guzzlehttp/guzzle": "^7.8" },
        },
      ],
      "packages-dev": [{ name: "phpunit/phpunit", version: "11.2.0", license: ["BSD-3-Clause"] }],
    }),
  );
  assert.deepEqual(info["laravel/framework"], {
    version: "v11.9.2",
    description: "The Laravel Framework.",
    license: "MIT",
    homepage: "https://laravel.com",
    repository: "https://github.com/laravel/framework",
    deps: [{ name: "guzzlehttp/guzzle", range: "^7.8" }], // php filtered out
  });
  assert.equal(info["phpunit/phpunit"].version, "11.2.0");
});

/* -------------------------------------------------------------------- Go */

test("go.mod のとき、単一/ブロック require を読み、// indirect を indirect 種別にすること", () => {
  const m = parseGoMod(
    "go.mod",
    `module github.com/acme/svc

go 1.22

require github.com/joho/godotenv v1.5.1

require (
	github.com/gin-gonic/gin v1.10.0
	golang.org/x/sys v0.20.0 // indirect
)
`,
  );
  assert.equal(m.ecosystem, "go");
  assert.equal(m.name, "github.com/acme/svc");
  assert.deepEqual(m.deps, [
    { name: "github.com/joho/godotenv", range: "v1.5.1", type: "prod" },
    { name: "github.com/gin-gonic/gin", range: "v1.10.0", type: "prod" },
    { name: "golang.org/x/sys", range: "v0.20.0", type: "indirect" },
  ]);
});

test("go.mod は自身が版を固定するので、goModInfo が require の版を resolved として返すこと", () => {
  const info = goModInfo(`module x\nrequire github.com/a/b v1.2.3\n`);
  assert.equal(info["github.com/a/b"].version, "v1.2.3");
});

test("go.work の use（単一/ブロック）のとき、相対モジュールディレクトリを返すこと", () => {
  assert.deepEqual(goWorkUses(`go 1.22\n\nuse ./api\n\nuse (\n\t./worker\n\t./shared\n)\n`), [
    "api",
    "worker",
    "shared",
  ]);
});

test("npm の scripts を宣言順で name→command に取り出すこと", () => {
  assert.deepEqual(parseScripts("npm", `{"scripts":{"build":"tsc","test":"node --test","start":"node ."}}`), [
    { name: "build", command: "tsc" },
    { name: "test", command: "node --test" },
    { name: "start", command: "node ." },
  ]);
});

test("composer の scripts で配列コマンドは改行連結すること", () => {
  assert.deepEqual(parseScripts("composer", `{"scripts":{"ci":["@lint","phpunit"]}}`), [
    { name: "ci", command: "@lint\nphpunit" },
  ]);
});

test("scripts を持たないエコシステム（Cargo/Go 等）は空配列を返すこと", () => {
  assert.deepEqual(parseScripts("cargo", `{"scripts":{"x":"y"}}`), []);
  assert.deepEqual(parseScripts("go", "module x"), []);
});

test("scripts キーが無い / 不正 JSON のとき空配列を返すこと", () => {
  assert.deepEqual(parseScripts("npm", `{"name":"x"}`), []);
  assert.deepEqual(parseScripts("npm", "not json"), []);
});

test("Cargo.toml の version.workspace = true のとき、versionInherited を立て version は空にすること", () => {
  const m = parseCargoManifest(
    "crates/a/Cargo.toml",
    `
[package]
name = "a"
version.workspace = true

[dependencies]
serde = "1"
`,
  );
  assert.equal(m?.version, "");
  assert.equal(m?.versionInherited, true);
});

test("cargoWorkspaceVersion は [workspace.package] の version を返し、無ければ空を返すこと", () => {
  assert.equal(
    cargoWorkspaceVersion(`
[workspace]
members = ["crates/*"]

[workspace.package]
version = "2.1.0"
edition = "2024"
`),
    "2.1.0",
  );
  assert.equal(cargoWorkspaceVersion(`[workspace]\nmembers = []\n`), "");
});
