-- migrate:up
create table posts (
  id serial primary key,
  user_id integer not null references users(id),
  title text not null,
  published boolean not null default false,
  created_at timestamptz not null default now()
);

-- migrate:down
drop table posts;
