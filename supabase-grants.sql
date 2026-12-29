-- =========================================================
-- ShivanshAI — service-role grants for the owner console
-- Run once in Supabase → SQL Editor, after supabase-schema.sql
-- and supabase-admin.sql.
--
-- Why: newer Supabase projects no longer grant table access to
-- service_role automatically. RLS still protects anon/authenticated,
-- and the guest tables stay unreachable from clients because their
-- grants are revoked and they have no policies.
-- =========================================================

grant usage on schema public to service_role;

-- Read-only: the console counts profiles and manages bans/devices.
grant select on table public.profiles to service_role;

-- The owner API must not read account chat or message content.
revoke select on table public.chats from service_role;
revoke select on table public.messages from service_role;

-- Read/write: guest sync upserts session metadata only.
grant select, insert, update on table public.guest_sessions to service_role;
