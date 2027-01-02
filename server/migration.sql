create table if not exists sb_devices (id text primary key, secret_hash text not null, names jsonb not null default '[]'::jsonb, expo text, calls int not null default 0, calls_since timestamptz not null default now(), updated_at timestamptz not null default now());
create table if not exists sb_pending (to_id text not null, from_id text not null, names jsonb not null default '[]'::jsonb, at timestamptz not null default now(), primary key (to_id, from_id));
alter table sb_devices enable row level security;
alter table sb_pending enable row level security;
-- 2026-11-24 待ちあわせ
create table if not exists sb_waits (host_id text primary key, to_ids text[] not null, room text not null, n int not null default 1, names jsonb not null default '[]'::jsonb, at timestamptz not null default now());
alter table sb_waits enable row level security;
grant select, insert, update, delete on sb_waits to service_role;
-- 2027-01-02 お誘いの番号（リバーシの rv_codes を 3人向けに。24時間・4人まで）
create table if not exists sb_codes (code text primary key check (code ~ '^[0-9]{6}$'), host_id text not null, names jsonb not null default '[]'::jsonb, uses int not null default 0, at timestamptz not null default now());
create index if not exists sb_codes_host on sb_codes (host_id, at desc);
create table if not exists sb_code_tries (id bigserial primary key, ip text not null default '', at timestamptz not null default now());
create index if not exists sb_code_tries_ip on sb_code_tries (ip, at desc);
alter table sb_codes enable row level security;
alter table sb_code_tries enable row level security;
revoke all on sb_codes from anon, authenticated;
revoke all on sb_code_tries from anon, authenticated;
grant select, insert, update, delete on sb_codes to service_role;
grant select, insert, update, delete on sb_code_tries to service_role;
grant usage, select on sequence sb_code_tries_id_seq to service_role;
-- 2027-01-02 iPhone の 電話のような 着信
alter table sb_devices add column if not exists voip text;
create table if not exists sb_rings (from_id text not null, to_id text not null, state text not null default 'ring', at timestamptz not null default now(), primary key (from_id, to_id));
alter table sb_rings enable row level security;
revoke all on sb_rings from anon, authenticated;
grant select, insert, update, delete on sb_rings to service_role;
