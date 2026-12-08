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

-- Read-only: the console counts and inspects these.
grant select on table public.profiles to service_role;
grant select on table public.chats to service_role;
grant select on table public.messages to service_role;

-- Read/write: guest sync upserts sessions and replaces snapshots.
grant select, insert, update, delete on table public.guest_sessions to service_role;
grant select, insert, update, delete on table public.guest_chats to service_role;
