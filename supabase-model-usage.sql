-- Model usage / cost tracking for ShivanshAI.
-- Run this in Supabase SQL editor (service role inserts from server API).

create table if not exists public.model_usage (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid null,
  email text null,
  ip text null,
  device_id text null,
  display_model text not null,
  provider text not null,
  provider_model text not null,
  tier text null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cached_tokens integer not null default 0,
  cost_usd numeric(12,8) not null default 0,
  latency_ms integer not null default 0,
  status text not null default 'ok',
  error text null
);

create index if not exists model_usage_created_at_idx on public.model_usage (created_at desc);
create index if not exists model_usage_model_idx on public.model_usage (display_model, created_at desc);
create index if not exists model_usage_user_idx on public.model_usage (user_id, created_at desc);

alter table public.model_usage enable row level security;
-- No public policies: only service_role (server) should read/write.
