# Database setup — read this first

We need a place to store **users, chat threads, messages, and preferences**. The site is static (HTML/CSS/JS) and is hosted on Vercel, so the database must be reachable from the browser.

## My recommendation: Supabase (free tier)

**Supabase** gives us a free PostgreSQL database, user accounts, and a JavaScript SDK that works directly from the browser. It also lets us keep the **Google button you already set up** — we can exchange the Google ID token for a Supabase session instead of rebuilding sign-in.

Free tier highlights (check <https://supabase.com/pricing> for current limits):
- PostgreSQL database with a generous free allowance
- User authentication, including Google
- Row Level Security so each user can only read their own chats
- Works with Vercel static deployments
- Free projects pause after a period of inactivity and wake on request

I'm choosing Supabase over Firebase because SQL tables are easier to inspect and extend, and because it can reuse the Google sign-in you already configured.

---

## Step 1 — Create the Supabase project

1. Go to <https://database.new> (or <https://supabase.com/dashboard> → **New project**).
2. Choose a name: `ShivanshAI-BETA`.
3. Create a **strong database password** and save it somewhere safe.
4. Pick a region close to you.
5. Click **Create new project** and wait for it to finish provisioning.

## Step 2 — Get the two public values

In the Supabase dashboard:

1. Open **Project Settings → API**.
2. Copy:
   - **Project URL** — looks like `https://abcdefghijklmno.supabase.co`
   - **anon / public key** — a long `eyJ...` string

> The anon key is safe to put in frontend code. **Never** give me or commit the `service_role` key — it bypasses security rules and would let anyone read/write all data.

## Step 3 — Enable Google in Supabase

1. Go to **Authentication → Providers → Google**.
2. Enable it.
3. Paste the **Google Client ID** you already created:
   `8950263460-ksteolaf1srlib3d076uoo1s9potakln.apps.googleusercontent.com`
4. If Supabase asks for a Client Secret, paste the one you got from Google **into the Supabase dashboard only**. Do not put it in this repo.
5. Save.

This is needed because Supabase verifies the Google ID token that our existing Google button returns.

## Step 4 — Add your site URLs

Go to **Authentication → URL Configuration**:

- **Site URL:** `http://localhost:8000` for now, then your Vercel URL when live
- **Redirect URLs:** add
  - `http://localhost:8000/**`
  - `http://localhost:8123/**`
  - `https://<your-vercel-app>.vercel.app/**`

## Step 5 — Create the tables

I've saved the exact code in `supabase-schema.sql`. Do this:

1. In Supabase, click **SQL Editor** in the left sidebar.
2. Click **New query**.
3. Open `supabase-schema.sql` in this project, select everything, and paste it into the query box.
4. Click **Run** (or press `Cmd/Ctrl + Enter`).
5. You should see a green **Success** message.

The full code is also below for reference:

```sql
create extension if not exists pgcrypto;

-- One public profile per signed-in user
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  avatar_url text,
  provider text,
  created_at timestamptz not null default now()
);

-- A chat thread
create table if not exists public.chats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'New conversation',
  model text not null default 'ShivanshAI-1.1',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Messages inside a thread
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.chats(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  created_at timestamptz not null default now()
);

create index if not exists chats_user_updated_idx
  on public.chats (user_id, updated_at desc);

create index if not exists messages_chat_created_idx
  on public.messages (chat_id, created_at);

-- Row Level Security: users can only touch their own rows
alter table public.profiles enable row level security;
alter table public.chats enable row level security;
alter table public.messages enable row level security;

drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles
  for all using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "own chats" on public.chats;
create policy "own chats" on public.chats
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "own messages" on public.messages;
create policy "own messages" on public.messages
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Automatically create a profile when a user signs in the first time
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name, avatar_url, provider)
  values (
    new.id,
    new.raw_user_meta_data ->> 'full_name',
    new.raw_user_meta_data ->> 'avatar_url',
    coalesce(new.raw_user_meta_data ->> 'provider', 'google')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
```

If the SQL Editor shows any error, copy the error message and send it to me.

---

## What I will do after you send me the details

1. Create `db-config.js` with your **Project URL** and **anon key**.
2. Add the Supabase JS SDK to the pages.
3. When the Google button returns an ID token, exchange it with
   `supabase.auth.signInWithIdToken({ provider: 'google', token })`.
4. Save chats and messages to `public.chats` / `public.messages` instead of only `localStorage`.
5. Load a signed-in user's history from the database, with a local fallback while signed out.
6. Add sign-out that clears both the Supabase session and local UI state.

## What I need from you

Please reply with:

1. **Supabase Project URL**
2. **anon / public key** (not the service_role key)
3. Confirmation that the **Google provider is enabled** in Supabase
4. Whether you want existing `localStorage` chats migrated into the database for signed-in users (I recommend **yes**)
5. Whether the database should be **private per user** (I recommend **yes** — that's what the SQL above enforces)

Once I have those, I'll wire it up, commit, and push so Vercel redeploys automatically.
