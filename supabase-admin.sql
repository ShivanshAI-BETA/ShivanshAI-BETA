-- =========================================================
-- ShivanshAI — admin / guest session tracking schema
-- Run this once in Supabase → SQL Editor.
--
-- SECURITY MODEL (read this):
-- - admin access is enforced by the SERVER endpoint (api/admin.js) which
--   verifies the caller's Supabase access token and only allows
--   shivanshprint11@gmail.com. It uses SUPABASE_SERVICE_ROLE_KEY (server env).
-- - the service_role key is NEVER put in client code.
-- - guest_sessions has RLS ON and NO client policies, so browsers
--   (anon/authenticated) cannot read or write it directly.
-- - guest chats stay in the browser; the server stores only guest session
--   metadata (device id, IP, browser user agent, timestamps) for moderation.
-- =========================================================

create table if not exists public.guest_sessions (
  id uuid primary key default gen_random_uuid(),
  device_id text not null unique,
  ip text,
  user_agent text,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now()
);

create index if not exists guest_sessions_last_seen_idx on public.guest_sessions (last_seen desc);

alter table public.guest_sessions enable row level security;

-- No policies on purpose: anon/authenticated clients get no access.
revoke all on public.guest_sessions from anon, authenticated;

-- The server-side secret key acts as service_role. Newer Supabase projects
-- no longer grant table access automatically, so grant it explicitly.
grant usage on schema public to service_role;
grant select, insert, update on public.guest_sessions to service_role;

notify pgrst, 'reload schema';
