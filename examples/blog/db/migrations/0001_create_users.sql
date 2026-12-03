-- migrate:up
create table users (
  id serial primary key,
  name text not null,
  email text unique not null,
  status text not null default 'active',
  created_at date not null default current_date
);

-- migrate:down
drop table users;
