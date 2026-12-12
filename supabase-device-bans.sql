-- =========================================================
-- ShivanshAI — device bans and signed-in device/IP history
-- Run once in Supabase → SQL Editor, after supabase-bans.sql,
-- supabase-ip-bans.sql, and supabase-appeals.sql. Safe to rerun.
--
-- Signing out, creating a new account, or continuing as a guest
-- must not lift a moderation ban. Every request now carries the
-- browser's random device id, and signed-in requests also record
-- their IP so the owner can see and block a device or network.
--
-- Device bans are secondary enforcement: an automatic ban still
-- writes the account or IP ban that owns the reason, message, and
-- transcript. The owner console writes these rows only through the
-- server-side secret key; clients have no access.
-- =========================================================

create table if not exists public.device_bans (
  device_id text primary key,
  reason text not null default '',
  evidence text not null default '',
  transcript jsonb not null default '[]'::jsonb,
  last_ip text not null default '',
  last_email text not null default '',
  banned_at timestamptz not null default now(),
  expires_at timestamptz,
  banned_by text,
  revoked_at timestamptz,
  revoked_by text,
  updated_at timestamptz not null default now()
);

create index if not exists device_bans_active_idx
  on public.device_bans (revoked_at, expires_at);
create index if not exists device_bans_banned_at_idx
  on public.device_bans (banned_at);

alter table public.device_bans enable row level security;

-- No policies on purpose: clients cannot read or write device bans.
revoke all on public.device_bans from anon, authenticated;

-- Appeals can now be filed for a device too, so a new account on a
-- banned browser can still ask the owner for a review.
alter table public.ban_appeals
  add column if not exists device_id text not null default '';

alter table public.ban_appeals
  drop constraint if exists ban_appeals_scope_check;
alter table public.ban_appeals
  add constraint ban_appeals_scope_check
  check (scope in ('account', 'ip', 'device'));

create unique index if not exists ban_appeals_open_device_ban_idx
  on public.ban_appeals (device_id, ban_banned_at)
  where status = 'open' and scope = 'device' and ban_banned_at is not null;

-- One row per account + browser. IP and browser are updated on
-- every signed-in request so the owner can see where an account
-- is being used and ban that device or network.
create table if not exists public.account_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id text not null,
  ip text not null default '',
  user_agent text not null default '',
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  unique (user_id, device_id)
);

create index if not exists account_devices_user_idx
  on public.account_devices (user_id, last_seen desc);
create index if not exists account_devices_device_idx
  on public.account_devices (device_id);
create index if not exists account_devices_ip_idx
  on public.account_devices (ip);

alter table public.account_devices enable row level security;

revoke all on public.account_devices from anon, authenticated;

-- Newer Supabase projects require an explicit grant even though
-- service_role bypasses RLS.
grant usage on schema public to service_role;
grant select, insert, update, delete on public.device_bans to service_role;
grant select, insert, update, delete on public.account_devices to service_role;

notify pgrst, 'reload schema';
