# Sample: Blog API

A tiny project to try Backend Studio against real services.

```bash
cd examples/blog
docker compose up -d      # starts Postgres (blog-db) on 127.0.0.1:5544, seeded from init.sql
```

Then open this `examples/blog` folder in VS Code and run **Backend Studio: Open**:

- **Database** — browses the seeded `users` / `posts` / `comments` tables, the ERD, and
  **Migrations** (read-only): `init.sql` seeds a dbmate-style `schema_migrations` table with
  `0001`–`0003` applied, leaving `0004_add_posts_published_index` pending.
- **Docker** — shows the `blog-db` container; start/stop it.
- **Environment** — lists the variables from this folder's `.env` (`PGPASSWORD` is masked).

`.backend.yml` connects as the `blog` role (`postgres://blog:devpassword@127.0.0.1:5544/blog`)
and reads the password from `.env` via `${PGPASSWORD}`.

The database is only reachable from this machine: the port is published on `127.0.0.1`,
`blog` owns the database but is not a superuser, and `init-db.sh` refuses the `postgres`
superuser over TCP. To get a superuser shell, go through the container's socket:

```bash
docker compose exec db psql -U postgres -d blog
```

> If you ran this sample before, the Postgres volume already exists and `init-db.sh` won't
> re-run, so the `blog` role is missing (the connection fails) or the `schema_migrations`
> table is (the Migrations tab says "not initialized"). Recreate the volume to seed it:
>
> ```bash
> docker compose down -v && docker compose up -d
> ```

```bash
docker compose down -v    # stop and remove the volume when done
```
