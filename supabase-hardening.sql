-- =========================================================
-- ShivanshAI hardening migration
-- Run once in the Supabase SQL Editor after the existing schema,
-- guest, ban, device-ban and share migrations. Safe to rerun.
-- =========================================================
begin;

-- A shared atomic counter for API quotas. Only the server service role
-- may read or change these rows.
create table if not exists public.api_rate_limit_windows (
  key_hash text not null check (key_hash ~ '^[a-f0-9]{64}$'),
  window_start bigint not null,
  hit_count integer not null check (hit_count > 0),
  primary key (key_hash, window_start)
);
alter table public.api_rate_limit_windows enable row level security;
revoke all on public.api_rate_limit_windows from public, anon, authenticated;
grant select, insert, update, delete on public.api_rate_limit_windows to service_role;

create or replace function public.consume_api_rate_limits(
  p_key_hashes text[], p_limit integer, p_window_seconds integer
)
returns table (key_hash text, allowed boolean, retry_after_ms bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text;
  v_now bigint := floor(extract(epoch from clock_timestamp()))::bigint;
  v_start bigint;
  v_hits integer;
begin
  if p_limit < 1 or p_limit > 10000 or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'Invalid rate limit';
  end if;
  v_start := v_now - mod(v_now, p_window_seconds);
  for v_key in
    select distinct keys.item from unnest(coalesce(p_key_hashes, array[]::text[])) as keys(item)
    where keys.item ~ '^[a-f0-9]{64}$'
  loop
    insert into public.api_rate_limit_windows as existing_row (key_hash, window_start, hit_count)
    values (v_key, v_start, 1)
    on conflict (key_hash, window_start)
    do update set hit_count = existing_row.hit_count + 1
    returning hit_count into v_hits;
    key_hash := v_key;
    allowed := v_hits <= p_limit;
    retry_after_ms := greatest(1000, (p_window_seconds - mod(v_now, p_window_seconds)) * 1000);
    return next;
  end loop;
  if random() < 0.01 then
    delete from public.api_rate_limit_windows where window_start < v_start - 86400;
  end if;
end;
$$;
revoke all on function public.consume_api_rate_limits(text[], integer, integer) from public, anon, authenticated;
grant execute on function public.consume_api_rate_limits(text[], integer, integer) to service_role;

-- Guest snapshot storage was removed; guest chats stay in the browser.
-- Existing projects should also run supabase-privacy.sql to drop legacy
-- guest_chats tables and remove service-role access to chat content.

-- Link device restrictions to the exact account ban version. A later ban
-- cannot inherit a previous ban's device list, and revoking one account ban
-- cannot clear another account's restriction on the same browser.
create table if not exists public.account_ban_devices (
  user_id uuid not null references public.user_bans(user_id) on delete cascade,
  banned_at timestamptz not null,
  device_id text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, banned_at, device_id)
);
create index if not exists account_ban_devices_device_idx
  on public.account_ban_devices (device_id, banned_at desc);
alter table public.account_ban_devices enable row level security;
revoke all on public.account_ban_devices from public, anon, authenticated;
grant select, insert, update, delete on public.account_ban_devices to service_role;

-- Recover ownership of account device bans created by earlier releases.
insert into public.account_ban_devices (user_id, banned_at, device_id)
select b.user_id, b.banned_at, d.device_id
from public.user_bans b
join public.account_devices a on a.user_id = b.user_id
join public.device_bans d on d.device_id = a.device_id and d.banned_at = b.banned_at
where b.revoked_at is null
on conflict do nothing;

create or replace function public.link_account_ban_devices(
  p_user_id uuid, p_banned_at timestamptz
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare v_count integer;
begin
  if not exists (
    select 1 from public.user_bans
    where user_id = p_user_id and banned_at = p_banned_at and revoked_at is null
  ) then raise exception 'Account ban changed'; end if;
  insert into public.account_ban_devices (user_id, banned_at, device_id)
  select p_user_id, p_banned_at, a.device_id
  from public.account_devices a
  where a.user_id = p_user_id and a.device_id ~ '^[a-zA-Z0-9._-]{8,120}$'
  on conflict do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.link_account_ban_devices(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.link_account_ban_devices(uuid, timestamptz) to service_role;

create or replace function public.account_device_ban_for(p_device_id text)
returns table (device_id text, reason text, banned_at timestamptz, expires_at timestamptz,
               banned_by text, revoked_at timestamptz, last_ip text, last_email text)
language sql
security definer
set search_path = public
as $$
  select d.device_id, b.reason, b.banned_at, b.expires_at, b.banned_by, b.revoked_at,
         coalesce(a.ip, ''), coalesce(u.email, '')
  from public.account_ban_devices d
  join public.user_bans b on b.user_id = d.user_id and b.banned_at = d.banned_at
  left join public.account_devices a on a.user_id = d.user_id and a.device_id = d.device_id
  left join auth.users u on u.id = d.user_id
  where d.device_id = p_device_id and b.revoked_at is null
    and (b.expires_at is null or b.expires_at > now())
  order by b.banned_at desc limit 1;
$$;
revoke all on function public.account_device_ban_for(text) from public, anon, authenticated;
grant execute on function public.account_device_ban_for(text) to service_role;

-- Existing share creation already snapshots messages atomically. The row
-- lock and unique index serialize simultaneous creates from other devices.
with duplicate_links as (
  select id, row_number() over (partition by chat_id order by created_at desc, id desc) as position
  from public.chat_shares where revoked_at is null
)
update public.chat_shares s set revoked_at = now()
from duplicate_links d where s.id = d.id and d.position > 1;
create unique index if not exists chat_shares_one_unrevoked_per_chat
  on public.chat_shares (chat_id) where revoked_at is null;

create or replace function public.create_chat_share(
  p_chat_id uuid, p_token text, p_expires_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_share public.chat_shares;
  v_title text;
begin
  if auth.uid() is null then raise exception 'Sign in to share a conversation'; end if;
  if p_token is null or length(p_token) < 16 then raise exception 'Invalid share token'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_chat_id::text, 0));
  select c.title into v_title from public.chats c
  where c.id = p_chat_id and c.user_id = auth.uid() for update;
  if not found then raise exception 'Conversation not found'; end if;

  update public.chat_shares set revoked_at = now()
  where chat_id = p_chat_id and user_id = auth.uid() and revoked_at is null;
  insert into public.chat_shares (chat_id, user_id, token, title, expires_at)
  values (p_chat_id, auth.uid(), p_token, coalesce(v_title, 'Conversation'), p_expires_at)
  returning * into v_share;
  insert into public.chat_share_messages (share_id, position, role, content)
  select v_share.id, (row_number() over (order by m.created_at, m.id) - 1)::integer,
         m.role, m.content
  from public.messages m
  where m.chat_id = p_chat_id and m.user_id = auth.uid() and length(btrim(m.content)) > 0;
  return jsonb_build_object('id', v_share.id, 'chatId', v_share.chat_id,
    'token', v_share.token, 'createdAt', v_share.created_at,
    'expiresAt', v_share.expires_at, 'revokedAt', v_share.revoked_at);
end;
$$;
revoke all on function public.create_chat_share(uuid, text, timestamptz) from public;
grant execute on function public.create_chat_share(uuid, text, timestamptz) to authenticated;

notify pgrst, 'reload schema';
commit;
