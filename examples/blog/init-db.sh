#!/bin/sh
# Runs once, when the postgres image initialises an empty volume
# (/docker-entrypoint-initdb.d). Connections here go through the socket.
set -e

# The role the sample connects as: owns the blog database, not a superuser.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v pw="$BLOG_PASSWORD" <<'SQL'
create role blog login password :'pw';
alter database blog owner to blog;
SQL

# Seed the schema as that role, so it owns the tables it reads.
psql -v ON_ERROR_STOP=1 --username blog --dbname blog -f /blog/init.sql

# Refuse the superuser over TCP. Publishing the port on 127.0.0.1 still lets any
# process on this machine reach the container, and a superuser can run shell
# commands on the server (COPY ... TO PROGRAM). The first matching line wins.
hba="$PGDATA/pg_hba.conf"
{ printf 'host all %s all reject\n' "$POSTGRES_USER"; cat "$hba"; } >"$hba.new"
mv "$hba.new" "$hba"
