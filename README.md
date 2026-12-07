# Backend Studio (VS Code extension)

GUI backend developer tools inside VS Code — a read-only database browser with ERD,
Docker containers, environment variables, routes, packages, infrastructure as code,
CI/CD and schedules. Each project configures itself via a `.backend.yml` at its root.
Early scaffold (`v0.0.1`). Logs, an API client and a server area are planned and
not available yet (see [Areas](#areas-design-system-7)).

UI follows the design system in [`docs/design-system.md`](docs/design-system.md);
reference mockups are in [`docs/mockups/`](docs/mockups).

## Per-project config: `.backend.yml`

Backend Studio reads `.backend.yml` from the open project's root and adapts to it.
The extension watches the file and reloads on change. Invalid or unknown keys are
reported in a banner at the top of the webview.

```yaml
tools:                 # areas to show, in order. Omit the key to show every area.
  - database
  - containers
  - env
database:
  connections:
    - name: Production
      kind: PostgreSQL
      url: ${DATABASE_URL}   # ${VAR} is read from the project's env files
containers:
  compose: docker-compose.yml
```

Area ids for `tools`: `database containers routes env platform iac packages i18n
cicd schedule agent`. (`logs`, `api` and `server` are accepted but planned: they
open a "coming soon" screen.) Tabs *inside* an area (ER図 / migrations /
drift / … inside `database`) come with the area and are not listed separately.

Top-level keys are `tools` plus a section named exactly after an area id that needs
configuration — `database`, `containers`, `env`, `packages`. Everything else reads
project files directly and needs no section. Command **Backend Studio: Open
.backend.yml** opens the file (creating a template if missing).

The repo's own [`.backend.yml`](.backend.yml) is the demo config the Extension
Development Host loads; [`examples/`](examples) holds runnable sample projects.

## Database connection security

A connection sends its password and your data over the network, so Backend Studio
checks who it is talking to — by default, with no setting needed.

**TLS.** A connection to a host across a network verifies the server certificate and
host name even when `ssl` is not set. Turning verification off, or TLS off, has to be
written out:

| `ssl` | What it checks |
|---|---|
| `true` / `verify-full` | certificate chain and host name |
| `verify-ca` | certificate chain against `sslRootCert` (host name not checked) |
| `require` | nothing — encrypted, but anyone between you and the server can read it (flagged in the config banner) |
| `false` | no TLS |
| unset | `verify-full` for a remote host; no TLS for `localhost`, loopback addresses, a single-label name such as a compose service (`db`) and a connection through an SSH tunnel |

```yaml
database:
  connections:
    - name: Staging
      host: db.staging.example.com
      ssl: true
      sslRootCert: certs/ca.pem   # CA that signed the server certificate (project-relative or absolute)
```

A connection `url` that says anything about TLS (`sslmode`, `ssl`, `sslrootcert`,
`sslcert`, `sslkey`) is decided by the url (`pg` semantics) — `?ssl=0` means no TLS
even with `ssl: true` — and the Connection tab shows what is really checked. With
a `url`, the host, port, user and database also come from the url alone (a `host=`
query parameter wins over the host after `@`), and the Connection tab shows that
target. A remote
database that has no TLS refuses the connection with a message that says so; write
`ssl: false` to connect in plain text anyway.

**SSH tunnel.** The server's host key must match `~/.ssh/known_hosts` (the file `ssh`
uses), or the fingerprint pinned in `ssh.hostKey` (`SHA256:…`, as `ssh-keygen -l`
prints it). An unknown or changed key refuses the connection and says how to fix it.

**Untrusted workspaces.** In a workspace you have not trusted (VS Code Restricted
Mode), Backend Studio does not connect to databases, run docker or show environment
values. A project's `.backend.yml` could otherwise send the passwords from your
`.env` to its own server.

**Containers.** Stop, restart and create-and-start ask for confirmation naming the
container and the machine. When `docker` points at a remote host or a non-default
context (`DOCKER_HOST` / `docker context`), the Containers screen says so.

## Language (i18n)

UI language is a per-user preference, not a project setting. Precedence:

1. `backendStudio.language` setting (`en` / `ja`; `auto` defers)
2. VS Code display language
3. English

Add a locale by adding a dictionary to `webview/i18n.ts` (English is the base; missing
keys fall back to it). Currently shipped: English, Japanese.

## Network access and privacy

Backend Studio has no server of its own: **nothing is ever sent to its publisher,
and it collects no telemetry or usage data.** It can also look up vulnerabilities
and newer versions on public services, but **that is off by default — until you
turn on `backendStudio.onlineChecks`, the extension makes no request to any of the
services below.** The setting is read from your user settings only, so a project's
own `.vscode/settings.json` cannot turn it on. Once on, these requests are made by the extension host (the
screens themselves cannot reach the network), start on their own when you open the
screen, and are the only network traffic apart from the databases, SSH hosts and
Docker daemon you configure yourself:

| Screen | Destination | What is sent |
|---|---|---|
| Packages | `api.osv.dev` | Name, ecosystem and resolved version of each dependency, including the transitive ones drawn in the dependency graph. Advisory ids when you open a package's details |
| Packages | `registry.npmjs.org` `index.crates.io` `pypi.org` `rubygems.org` `repo.packagist.org` `proxy.golang.org` | The name of each dependency, one request each, to the registry of the manifest's ecosystem. Names of private packages go out as lookups on the public registry |
| Containers (resources, diagram) | `hub.docker.com` | The repository name of each Docker Hub image in your compose file |
| CI/CD | `api.github.com` | `owner/repo` of each action your workflows use, to read its public tags through GitHub's REST API (no token, so GitHub's limit of 60 requests an hour per IP address applies; the answers are kept for an hour) |

Every request is a plain HTTPS lookup with the user agent
`backend-studio/<version> (VS Code extension; +https://github.com/koedame/backend-studio)`, so each
service can tell whose traffic it is, and sees your IP address like any other client.
No credentials are sent; database passwords and SSH keys are read and used only
inside the extension host, to connect to the databases you configured, and never
reach the screens or any service above.

The extension keeps to each service's published usage terms. Requests to one
service are capped in number in flight and, where the service sets a rate, spaced
(for example RubyGems allows 10 a second and Packagist 10 at a time); the same
lookup is not repeated for ten minutes (an hour for GitHub), and when a service asks
to be left alone (HTTP 429, or GitHub's exhausted limit) nothing more is sent to it
until the time it names. Versions of Rust crates are read from the static
[sparse index](https://index.crates.io) that crates.io asks tools to use, not from its rate-limited API.
Advisory text comes from [OSV.dev](https://osv.dev), which republishes databases
such as the GitHub Advisory Database (CC BY 4.0); the advisory panel names the
originating database and its licence next to the OSV credit.

If you have [Trivy](https://trivy.dev) or [Grype](https://github.com/anchore/grype)
installed, Containers also runs it on base images already present on your machine
once online checks are on; those tools download their own vulnerability database.

### Turning it on

Tick **Online checks** in Backend Studio's own Settings screen, or set
**`backendStudio.onlineChecks`** to `true`. It is off by default. While it is off:

- none of the requests above are made, and the image scanners are not run;
- the affected screens say *not checked* instead of showing badges, so a missing
  badge never reads as "no vulnerabilities" or "up to date";
- everything else (databases, containers, ERD, routes, …) works as before.

The code enforces this: all outbound requests go through [`src/net.ts`](src/net.ts),
which refuses to run while the setting is off and refuses any host not in its list,
and a test fails if that list and the table above disagree.

## Stack

- TypeScript + esbuild (extension host + webview bundled separately)
- React 18 webview, `lucide-react` icons, a built-in layered layout for the diagrams. Extension host:
  `yaml` (config), `pg` (Postgres), `ssh2` (tunnels), the `docker` CLI (containers),
  and direct reads of project files (manifests, workflows, IaC, `.env`)
- Webview ↔ extension talk over a typed request/response bridge; live data (DB rows,
  containers, env vars) is fetched in the extension host and rendered with UI-Stack
  states (loading skeleton / empty / partial / error / ideal)
- Fixed dark theme from the design system (tokens in `webview/styles.css`),
  independent of the user's VS Code color theme so it matches the mockups

## Try it (live)

```bash
cd examples/blog && docker compose up -d   # seeded Postgres + a container
```

Open `examples/blog` in VS Code → **Backend Studio: Open**. Database browses the live
DB, Containers shows the `blog-db` container, Environment lists `.env`. See
[`examples/`](examples).

## Develop

Requires **Node 22.18+** (the toolchain runs TypeScript directly via `node --test`,
which needs unflagged type stripping). `.nvmrc` pins the major version.

```bash
npm install                    # also installs the hooks in .githooks (pre-push gate)
npx playwright install chromium  # once — the gate renders the UI in a browser
npm run build                  # one-shot build → dist/
npm run watch                  # rebuild on change
npm run ci                     # the gate — run this before you push
```

Press **F5** in VS Code (Run Extension) to launch an Extension Development Host.
This repo ships a demo `.backend.yml`, so the dev host shows a configured subset.
Commands: **Backend Studio: Open**, **Open Component Catalog**, **Open .backend.yml**.

The Marketplace icon (a PNG, which the Marketplace requires) must be drawn from
scratch: do not put any other company's logo, or the VS Code icon, in it. The
connection badges in `webview/logos.tsx` follow the same rule — they are
initials on a coloured tile, not vendor logos.
`media/icon.svg` (the activity-bar icon) was drawn for this project — a database
cylinder made of one ellipse and two paths, not taken from an icon set — and is
covered by the MIT license like the rest of the repository.
The PNGs in `docs/mockups/` were generated with Gemini from the author's own prompts
and are covered by the MIT license too.

### The gate

`npm run ci` **is** the build. `.githooks/pre-push` runs it on every push, and the
`CI` workflow (`ci.yml`) runs the same command on GitHub-hosted runners for every pull
request and every push to `main`, so a pull request from a fork is checked without
anyone installing its code on their own machine. The workflow has a read-only token
and no secrets, and never uses `pull_request_target`. The other Actions workflows are the
weekly dependency audit (`audit.yml`) and static analysis (`semgrep.yml` and
`codeql.yml`). `npm install` installs a copy of the hook (run it again after `.githooks`
changes); `git push --no-verify` skips it when you
know it is red (the `CI` workflow still runs). The whole gate takes about a minute.

`npm run ci` = `lint` → `typecheck` → `test` → `smoke` (which builds first).

| | |
|---|---|
| `npm run lint` | formatting + lint rules (Biome), read-only. `npm run format` fixes what it can |
| `npm run typecheck` | `tsc --noEmit` over `src/` and `webview/` |
| `npm test` | unit tests (`node:test`, every `*.test.ts` under `src/` and `webview/`) |
| `npm run smoke` | builds, then renders **every** screen in headless Chromium and fails on a crash, a console error, a screen that paints nothing, or chrome whose children escape their bars — at editor width and at sidebar width |
| `npm run test:vscode` | opens a real VS Code (downloaded into `.vscode-test/`, under xvfb on a headless Linux box) on a throwaway project and runs `src/vscode-tests` inside its extension host: Workspace Trust — in a project you have not trusted, database / docker / env requests are refused; granting trust redraws the panel and lets them through. Not part of the gate (needs the download and a display) |
| `npm run test:live` | `*.live-test.ts` — spins up real Postgres/MySQL containers. Needs docker, not part of the gate or the `CI` workflow |
| `npm run render [target...]` | renders the given screens to `.shot-<target>.png` for a human to look at |

Adding a test file or a screen is enough for it to be covered: the test script
globs, and the smoke walks the activity bar the app actually renders. Neither has
a list to update.

**The smoke is not a substitute for looking.** It catches breakage, not ugliness —
anything visual still has to be seen: run `npm run render '<target>'` and open the
PNG it writes (e.g. `npm run render '@database#erd'`, `'^loading'` for skeleton
states).

Lint rules the codebase deliberately does not follow are turned off in
[`biome.jsonc`](biome.jsonc), each with the reason next to it.

## Component catalog

**Backend Studio: Open Component Catalog** renders every shared component
(`webview/ui.tsx`) with the design tokens, so the design system stays consistent.
New shared components must be added there.

## Areas (design-system §7)

Available: Database · Containers · Routes · Environment · Platform · IaC · Packages ·
i18n · CI/CD · Schedule · AI agent config (reads the hooks, skills, slash commands and
subagents in a project's `.claude/` folder — the configuration format of Claude Code)

Planned, not available yet (they open a "coming soon" screen): Logs · API Client ·
Server. Container logs are already available inside Containers.

Each area owns its tabs — e.g. Database holds データ / スキーマ(ERD) / マイグレーション /
ドリフト / 接続 / ユーザー / 設定 / SQLログ.

### Read-only, and what does change things

Data and schema are **read-only**: Backend Studio never edits rows and never applies
or rolls back a migration. Every statement it sends to a database is a `SELECT`,
`SHOW` or `SET`, and each connection is opened with
`SET default_transaction_read_only = on`, so the server itself refuses an
`INSERT` / `UPDATE` / `DELETE` / DDL even if one were ever sent. `npm run test:live`
runs every screen's data fetch against a real PostgreSQL and checks both.

What Backend Studio does change, each on an explicit action:

- **Containers** — `docker start` / `stop` / `restart` on a container you click.
- **Containers** — `docker compose -f <file> up -d <service>` for a service that has
  no container yet. This **creates the container and may pull or build its image**.
- **`.backend.yml`** — creates it and rewrites it when you add or remove a tool or a
  database connection.
- **VS Code user settings** — `backendStudio.language`, `backendStudio.timezone` and
  `backendStudio.twoFingerScroll` from the Settings screen.

## Layout

```
src/                        extension host (Node): reads project files, talks to
                            databases and the docker CLI, dispatches bridge channels
  extension.ts              activation, panels, channel dispatch, config watch
  config-lint.ts            .backend.yml validation (pure) → banner problems
  db.ts  docker.ts          live data: pg queries (instrumented → SQL log); docker CLI
  migrations.ts  schema*.ts  packages.ts  iac*.ts  workflows.ts  routes.ts …
                            one pure module per source format (+ a .test.ts each)
webview/                    React UI (bundled separately)
  App.tsx  Shell.tsx        mode → Shell (panel) / Catalog / Launcher (sidebar)
  screens.tsx               AREAS: the area/tab metadata the activity bar renders
  screens/                  one component per tab (DatabaseManager, ErdViewer, …)
  bridge.ts  useAsync.ts    typed request() to the host; loading/error/ready hook
  ui.tsx  styles.css        shared parts + design tokens · Catalog.tsx
scripts/render.mjs          headless screenshot harness (Playwright)
examples/                   runnable sample projects
docs/design-system.md       design system (source of truth) · docs/mockups/ PNGs
```

## Contributing

Issues and pull requests are welcome. [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) says
what to send, how to keep third-party code and secrets out, and that a contribution is
provided under the same MIT license. Report security problems privately, as described in
[docs/SECURITY.md](docs/SECURITY.md).

## License

Backend Studio is MIT-licensed ([LICENSE](LICENSE)). The packaged extension also contains third-party software; every third-party license is in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md), which ships in the `.vsix`.

## Trademarks

Backend Studio is an independent project. It is not affiliated with, sponsored
by or endorsed by any of the companies and projects named here; their names are
used only to say which tools Backend Studio reads or talks to.

- Visual Studio Code and VS Code are trademarks of Microsoft Corporation.
- Docker and the Docker logo are trademarks or registered trademarks of Docker, Inc. in the United States and/or other countries. Docker, Inc. and other parties may also have trademark rights in other terms used herein.
- Postgres, PostgreSQL and the Slonik Logo are trademarks or registered trademarks of the PostgreSQL Community Association of Canada, and used with their permission.
- Claude and Claude Code are trademarks of Anthropic, PBC.
- Cloudflare, the Cloudflare logo, and Cloudflare Workers are trademarks and/or registered trademarks of Cloudflare, Inc. in the United States and other jurisdictions.
- MySQL is a trademark of Oracle and/or its affiliates.
- Terraform is a trademark of HashiCorp, Inc.
- GitHub and GitHub Actions are trademarks of GitHub, Inc.
- Amazon Web Services, AWS and AWS CloudFormation are trademarks of Amazon.com, Inc. or its affiliates.
- Google Cloud and Cloud Build are trademarks of Google LLC.
- Kubernetes is a registered trademark of The Linux Foundation.
- All other names — including SQLite, Redis, Vercel, Fly.io, Neon, Supabase, Railway, Next.js, Nuxt, SvelteKit, Astro, Remix, Hono, Prisma, Drizzle, Trivy and Grype — belong to their respective owners.
