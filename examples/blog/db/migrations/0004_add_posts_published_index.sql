-- migrate:up
create index posts_published_idx on posts (published);

-- migrate:down
drop index posts_published_idx;
