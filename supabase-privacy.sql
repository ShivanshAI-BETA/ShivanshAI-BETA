-- =========================================================
-- ShivanshAI — privacy cleanup for existing projects
-- Run once in Supabase → SQL Editor after the earlier schema,
-- admin, grants, and hardening migrations.
--
-- Removes the legacy guest chat snapshot table, drops the old
-- snapshot helper, and stops the server-side service_role key
-- from reading saved account chats/messages. Guest chats now
-- stay only in the browser; the owner console shows metadata
-- and moderation actions only.
-- =========================================================
begin;

drop function if exists public.replace_guest_snapshot(text, uuid, jsonb);
drop table if exists public.guest_chats;
alter table public.guest_sessions drop column if exists chat_count;

revoke select on table public.chats from service_role;
revoke select on table public.messages from service_role;

grant select on table public.profiles to service_role;
grant select, insert, update on table public.guest_sessions to service_role;

commit;

notify pgrst, 'reload schema';
