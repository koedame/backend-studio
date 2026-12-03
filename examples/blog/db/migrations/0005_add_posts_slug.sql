-- migrate:up
-- NOTE: intentionally flawed to demonstrate Backend Studio's warnings.
-- It stays pending (not in schema_migrations), so it never touches the DB:
--   * `slug` is NOT NULL with no DEFAULT — the per-file linter flags this
--     ("would fail on the existing posts rows")
--   * `author_id` looks like a foreign key but has no REFERENCES — this is NOT a
--     per-file warning; it surfaces in the resulting-schema warnings (id-no-fk),
--     which replay every migration into a schema, since a later migration could
--     still add the FK.
alter table posts add column slug text not null;
alter table posts add column author_id integer;

-- migrate:down
alter table posts drop column author_id;
alter table posts drop column slug;
