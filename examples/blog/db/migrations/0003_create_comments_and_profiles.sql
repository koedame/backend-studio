-- migrate:up
create table comments (
  id serial primary key,
  post_id integer not null references posts(id),
  author text not null,
  body text not null,
  created_at timestamptz not null default now()
);

create table user_profiles (
  id serial primary key,
  user_id integer unique not null references users(id),
  bio text,
  avatar_url text
);

-- migrate:down
drop table user_profiles;
drop table comments;
