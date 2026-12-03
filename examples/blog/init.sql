create table users (
  id serial primary key,
  name text not null,
  email text unique not null,
  status text not null default 'active',
  created_at date not null default current_date
);

insert into users (name, email, status, created_at) values
  ('Taro Tanaka',     'tanaka@example.com',    'active',    '2024-12-15'),
  ('Hanako Sato',     'sato@example.com',      'active',    '2024-12-14'),
  ('Ichiro Suzuki',   'suzuki@example.com',    'suspended', '2024-12-10'),
  ('Misaki Yamada',   'yamada@example.com',    'active',    '2024-11-28'),
  ('Kenta Takahashi', 'takahashi@example.com', 'pending',   '2024-11-20');

create table posts (
  id serial primary key,
  user_id integer not null references users(id),
  title text not null,
  published boolean not null default false,
  created_at timestamptz not null default now()
);

insert into posts (user_id, title, published) values
  (1, 'Hello world',            true),
  (1, 'Draft about Postgres',   false),
  (2, 'Designing a dark theme', true),
  (4, 'On backend tooling',     true);

create table comments (
  id serial primary key,
  post_id integer not null references posts(id),
  author text not null,
  body text not null,
  created_at timestamptz not null default now()
);

insert into comments (post_id, author, body) values
  (1, 'Hanako Sato',   'Nice first post!'),
  (1, 'Ichiro Suzuki', 'Welcome aboard.'),
  (3, 'Taro Tanaka',   'Love the palette.');

-- One profile per user: user_id is UNIQUE, so this is a 1:1 relation.
create table user_profiles (
  id serial primary key,
  user_id integer unique not null references users(id),
  bio text,
  avatar_url text
);

insert into user_profiles (user_id, bio) values
  (1, 'Writes about Postgres.'),
  (2, 'Designer.');

-- Column comments surface in the ERD viewer.
comment on column users.email is 'Unique login email';
comment on column posts.user_id is 'Author of the post';
comment on column posts.published is 'Visible to readers when true';
comment on column user_profiles.user_id is 'One profile per user (1:1)';

-- dbmate-style migration tracking. Backend Studio's Migrations tab reads the
-- files in db/migrations/ and the versions recorded here. 0001-0003 are marked
-- applied; 0004 (the posts published index) is left out, so it shows as pending
-- — and indeed that index is not created above.
create table schema_migrations (
  version varchar(255) primary key
);
insert into schema_migrations (version) values ('0001'), ('0002'), ('0003');
