create extension if not exists pgcrypto;

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_name text not null check (char_length(project_name) between 1 and 80),
  key_prefix text not null,
  key_hash text not null unique,
  permissions jsonb not null default '[]'::jsonb,
  quota_daily integer not null default 100 check (quota_daily between 1 and 100000),
  status text not null default 'active' check (status in ('active', 'revoked')),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create table if not exists public.api_request_logs (
  id bigint generated always as identity primary key,
  api_key_id uuid not null references public.api_keys(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  method text not null,
  path text not null,
  status_code integer not null,
  duration_ms integer not null default 0,
  ip_hash text not null default '',
  user_agent text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists api_keys_user_created_idx on public.api_keys (user_id, created_at desc);
create index if not exists api_keys_hash_status_idx on public.api_keys (key_hash, status);
create index if not exists api_request_logs_key_created_idx on public.api_request_logs (api_key_id, created_at desc);
create index if not exists api_request_logs_user_created_idx on public.api_request_logs (user_id, created_at desc);

alter table public.api_keys enable row level security;
alter table public.api_request_logs enable row level security;

drop policy if exists api_keys_select_own on public.api_keys;
create policy api_keys_select_own on public.api_keys for select to authenticated using (auth.uid() = user_id);
drop policy if exists api_keys_insert_own on public.api_keys;
create policy api_keys_insert_own on public.api_keys for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists api_keys_update_own on public.api_keys;
create policy api_keys_update_own on public.api_keys for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists api_request_logs_select_own on public.api_request_logs;
create policy api_request_logs_select_own on public.api_request_logs for select to authenticated using (auth.uid() = user_id);

revoke all on public.api_keys from anon;
revoke all on public.api_request_logs from anon;
