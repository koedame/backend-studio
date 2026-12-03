# Examples

Self-contained sample projects for trying Backend Studio against real services.
Open a sample folder in VS Code and run **Backend Studio: Open**.

| Sample | What it exercises |
|---|---|
| [`blog/`](blog) | Live Postgres (Database), a Docker container (Docker), `.env` vars (Environment) |
| [`node-api/`](node-api) | `package.json` dependencies (Packages), GitHub Actions workflows + a Cloud Build config (CI/CD) |
| [`go-svc/`](go-svc) | Go module dependencies — `go.mod`, direct vs `// indirect` (Packages) |
| [`php-app/`](php-app) | Composer dependencies — `composer.json` + `composer.lock` versions (Packages) |
| [`infra/`](infra) | Terraform (`.tf`) + CloudFormation/SAM (`cloudformation/app.yaml`) — resource dependency graph, grouped resources, inputs & outputs (Infrastructure) |
| [`deploy/`](deploy) | Deploy descriptors — `wrangler.toml` (Cloudflare) + `vercel.json` + `fly.toml`: bindings, routes, crons, vars, and Cloudflare Worker secrets from `.dev.vars*` (Platform) |
| [`next-app/`](next-app) | Next.js file-convention route map — App Router pages/API with render declarations and method exports, a leftover Pages Router page, and a client-exposed env secret in `.env.local` (Routes, Environment) |

Keep each sample focused on a few tools; add new samples rather than overloading one.

The Packages tool also reads Cargo (`Cargo.toml` + `Cargo.lock`), Python
(`pyproject.toml` / `requirements.txt` + `uv.lock`/`poetry.lock`) and Ruby
(`Gemfile` + `Gemfile.lock`) projects — point Backend Studio at any such repo.
