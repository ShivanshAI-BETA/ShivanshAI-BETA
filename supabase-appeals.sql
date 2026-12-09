-- =========================================================
-- ShivanshAI — AI ban appeals (human review tickets)
-- Run once in Supabase → SQL Editor, after supabase-bans.sql
-- and supabase-ip-bans.sql.
--
-- When automatic moderation bans someone, it now saves the exact
-- message that triggered the ban and the whole conversation around
-- it. The banned person can open one ticket per ban for the owner to
-- review. The owner console reads and resolves tickets only through
-- the server-side secret key; clients have no access.
-- =========================================================

-- The exact message that triggered an automatic ban. Manual bans
-- leave this empty.
alter table public.user_bans
  add column if not exists evidence text not null default '';
alter table public.ip_bans
  add column if not exists evidence text not null default '';

-- The whole conversation that led to the ban, saved as an array of
-- {"role","content"} turns so the owner can read the missed context.
alter table public.user_bans
  add column if not exists transcript jsonb not null default '[]'::jsonb;
alter table public.ip_bans
  add column if not exists transcript jsonb not null default '[]'::jsonb;

create table if not exists public.ban_appeals (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('account', 'ip')),
  user_id uuid,
  ip text not null default '',
  email text not null default '',
  evidence text not null default '',
  transcript jsonb not null default '[]'::jsonb,
  ban_reason text not null default '',
  ban_banned_at timestamptz,
  message text not null default '',
  status text not null default 'open' check (status in ('open', 'accepted', 'denied')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text,
  decision_note text not null default ''
);

-- Existing projects created the table before transcripts were saved.
alter table public.ban_appeals
  add column if not exists transcript jsonb not null default '[]'::jsonb;

-- One open ticket per ban, not one per person. A person who is banned
-- again can open a fresh ticket even if an older one is still open.
-- Dropping the old per-person indexes makes this file safe to rerun on
-- projects created before re-bans were supported.
drop index if exists public.ban_appeals_open_account_idx;
drop index if exists public.ban_appeals_open_ip_idx;

create unique index if not exists ban_appeals_open_account_ban_idx
  on public.ban_appeals (user_id, ban_banned_at)
  where status = 'open' and scope = 'account' and ban_banned_at is not null;
create unique index if not exists ban_appeals_open_ip_ban_idx
  on public.ban_appeals (ip, ban_banned_at)
  where status = 'open' and scope = 'ip' and ban_banned_at is not null;

create index if not exists ban_appeals_created_idx
  on public.ban_appeals (created_at desc);

alter table public.ban_appeals enable row level security;

-- No policies on purpose: clients cannot read or write tickets.
revoke all on public.ban_appeals from anon, authenticated;

-- Newer Supabase projects require an explicit grant even though
-- service_role bypasses RLS.
grant usage on schema public to service_role;
grant select, insert, update, delete on public.ban_appeals to service_role;

notify pgrst, 'reload schema';
