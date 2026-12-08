-- =========================================================
-- ShivanshAI — account bans
-- Run once in Supabase → SQL Editor, after supabase-schema.sql.
--
-- A row is an active ban while revoked_at is null and expires_at
-- is either null (permanent) or in the future (timed).
-- The owner console writes and clears these rows through the
-- server-side secret key only; clients have no access.
-- =========================================================

create table if not exists public.user_bans (
  user_id uuid primary key references auth.users(id) on delete cascade,
  reason text not null default '',
  banned_at timestamptz not null default now(),
  expires_at timestamptz,
  banned_by text,
  revoked_at timestamptz,
  revoked_by text,
  updated_at timestamptz not null default now()
);

create index if not exists user_bans_active_idx
  on public.user_bans (revoked_at, expires_at);

alter table public.user_bans enable row level security;

-- No policies on purpose: clients cannot read or write bans.
revoke all on public.user_bans from anon, authenticated;

-- Newer Supabase projects require an explicit grant even though
-- service_role bypasses RLS.
grant usage on schema public to service_role;
grant select, insert, update, delete on public.user_bans to service_role;

notify pgrst, 'reload schema';
