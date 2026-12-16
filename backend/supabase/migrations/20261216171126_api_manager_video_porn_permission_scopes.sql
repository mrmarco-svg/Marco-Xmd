-- Applied to Supabase Production on 2026-12-16.
-- Expands the allow-list for future per-service Video and Porn API scopes.
-- This does not publish endpoints; backend routes must still enforce service_id and scope.

alter table public.api_keys
  drop constraint if exists api_keys_permissions_valid;

alter table public.api_keys
  add constraint api_keys_permissions_valid
  check (
    jsonb_typeof(permissions) = 'array'
    and jsonb_array_length(permissions) > 0
    and permissions <@ '[
      "lyrics:read",
      "voice:read",
      "voice:generate",
      "video:info",
      "video:download",
      "video:status",
      "porn:info",
      "porn:download",
      "porn:status"
    ]'::jsonb
  );
