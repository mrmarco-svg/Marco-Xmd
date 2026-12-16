-- Applied to Supabase Production on 2026-12-16.
-- Adds service-scoped API keys, optional expiry, and concurrency-safe UTC daily quotas.
-- Safe for existing rows: service_id defaults to 'legacy'; expires_at remains nullable.

alter table public.api_keys
  add column if not exists service_id text not null default 'legacy',
  add column if not exists expires_at timestamptz;

alter table public.api_keys
  drop constraint if exists api_keys_service_id_check;
alter table public.api_keys
  add constraint api_keys_service_id_check
  check (service_id in ('legacy','lyrics','voice','video_downloader','porn_downloader'));

alter table public.api_keys
  drop constraint if exists api_keys_permissions_valid;
alter table public.api_keys
  add constraint api_keys_permissions_valid
  check (
    jsonb_typeof(permissions) = 'array'
    and jsonb_array_length(permissions) > 0
    and permissions <@ '["lyrics:read","voice:read","voice:generate","video:download","porn:download"]'::jsonb
  );

create index if not exists api_keys_service_user_created_idx
  on public.api_keys (service_id, user_id, created_at desc);
create index if not exists api_keys_expiration_idx
  on public.api_keys (expires_at)
  where status = 'active' and expires_at is not null;

create table if not exists private.api_key_usage_daily (
  api_key_id uuid not null references public.api_keys(id) on delete cascade,
  usage_date date not null,
  request_count integer not null default 0 check (request_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (api_key_id, usage_date)
);

revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;
revoke all on private.api_key_usage_daily from public, anon, authenticated;
grant select, insert, update, delete on private.api_key_usage_daily to service_role;

create or replace function public.consume_api_quota(p_api_key_id uuid)
returns table(allowed boolean, used integer, quota integer)
language plpgsql
security invoker
set search_path = pg_catalog, public, private
as $$
declare
  v_quota integer;
  v_status text;
  v_expires_at timestamptz;
  v_count integer;
  v_today date := (now() at time zone 'UTC')::date;
begin
  select k.quota_daily, k.status, k.expires_at
    into v_quota, v_status, v_expires_at
    from public.api_keys k
   where k.id = p_api_key_id;

  if not found or v_status <> 'active' or (v_expires_at is not null and v_expires_at <= now()) then
    return query select false, 0, coalesce(v_quota, 0);
    return;
  end if;

  insert into private.api_key_usage_daily as usage (api_key_id, usage_date, request_count, updated_at)
  values (p_api_key_id, v_today, 1, now())
  on conflict (api_key_id, usage_date)
  do update
     set request_count = usage.request_count + 1,
         updated_at = now()
   where usage.request_count < v_quota
  returning request_count into v_count;

  if not found then
    select usage.request_count into v_count
      from private.api_key_usage_daily usage
     where usage.api_key_id = p_api_key_id
       and usage.usage_date = v_today;
    return query select false, coalesce(v_count, v_quota), v_quota;
    return;
  end if;

  return query select true, v_count, v_quota;
end;
$$;

revoke all on function public.consume_api_quota(uuid) from public, anon, authenticated;
grant execute on function public.consume_api_quota(uuid) to service_role;
