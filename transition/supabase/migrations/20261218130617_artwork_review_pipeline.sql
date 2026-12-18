-- 비공개 수집·검수 전용. 로그인과 비밀번호는 운영 단계에서 따로 준비한다.
create role synapse_artwork_job nologin nobypassrls;
create role synapse_artwork_review nologin nobypassrls;
create schema artwork;
revoke all on schema artwork from public;
grant usage on schema artwork to synapse_artwork_job, synapse_artwork_review, synapse_transition_api;
grant usage on schema catalog to synapse_artwork_job, synapse_artwork_review;
grant select on catalog.artwork_sources, catalog.printing_variants to synapse_artwork_job, synapse_artwork_review;
grant select on catalog.card_localizations to synapse_artwork_job;
create policy artwork_sources_read on catalog.artwork_sources for select to synapse_artwork_job, synapse_artwork_review using (true);
create policy artwork_prints_read on catalog.printing_variants for select to synapse_artwork_job, synapse_artwork_review using (true);
create policy artwork_names_read on catalog.card_localizations for select to synapse_artwork_job using (true);

create table artwork.state (
  singleton boolean primary key default true check(singleton),
  generation bigint not null default 0,
  index_hash text check(index_hash ~ '^[0-9a-f]{64}$'),
  run_id uuid, lease_until timestamptz
);
insert into artwork.state default values;
create table artwork.tasks (
  key text primary key, payload jsonb not null check(payload->>'key' = key)
);
create table artwork.runs (
  id uuid primary key, started_at timestamptz not null default now(),
  finished_at timestamptz, summary jsonb
);
create index on artwork.runs(started_at desc);
create table artwork.decisions (
  key text primary key, revision integer not null check(revision>0),
  decision jsonb not null check((decision->>'revision')::int = revision)
);
create table artwork.history (
  key text not null, revision integer not null, event jsonb not null,
  created_at timestamptz not null default now(), primary key(key, revision)
);
create table artwork.published (
  key text primary key, source_id bigint unique not null,
  sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'), overframe boolean not null,
  check(key ~ '^[1-9][0-9]*:(ko|ja|en|ae|cn|de|es|fr|it|pt):[1-9][0-9]*$')
);
revoke all on all tables in schema artwork from public;
alter table artwork.state enable row level security;
alter table artwork.tasks enable row level security;
alter table artwork.runs enable row level security;
alter table artwork.decisions enable row level security;
alter table artwork.history enable row level security;
alter table artwork.published enable row level security;
grant select,update on artwork.state to synapse_artwork_job;
grant select,insert,update,delete on artwork.tasks to synapse_artwork_job;
grant select,insert,update on artwork.runs to synapse_artwork_job;
grant select on artwork.published to synapse_artwork_job, synapse_transition_api;
grant select on artwork.tasks, artwork.runs to synapse_artwork_review;
grant select(generation,singleton) on artwork.state to synapse_artwork_review;
grant select,insert,update on artwork.decisions to synapse_artwork_review;
grant insert on artwork.history to synapse_artwork_review;
grant select,insert,update,delete on artwork.published to synapse_artwork_review;
create policy job_state on artwork.state to synapse_artwork_job using(true) with check(true);
create policy job_tasks on artwork.tasks to synapse_artwork_job using(true) with check(true);
create policy job_runs on artwork.runs to synapse_artwork_job using(true) with check(true);
create policy read_published on artwork.published for select to synapse_transition_api,synapse_artwork_job using(true);
create policy review_state on artwork.state for select to synapse_artwork_review using(true);
create policy review_tasks on artwork.tasks for select to synapse_artwork_review using(true);
create policy review_runs on artwork.runs for select to synapse_artwork_review using(true);
create policy review_decide on artwork.decisions to synapse_artwork_review using(true) with check(true);
create policy review_history on artwork.history for insert to synapse_artwork_review with check(true);
create policy review_publish on artwork.published to synapse_artwork_review using(true) with check(true);
