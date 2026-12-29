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

- **Site URL:** `https://shivanshai-beta.vercel.app`
- **Redirect URLs:** add
  - `https://shivanshai-beta.vercel.app/**`
  - `http://localhost:8000/**`
  - `http://localhost:8010/**`

The Site URL is what confirmation and recovery links fall back to. If it is still `http://localhost:3000`, confirmation emails will open a dead localhost page instead of the live site.

## Step 5 — Create the tables

I've saved the exact code in `supabase-schema.sql`. Do this:

1. In Supabase, click **SQL Editor** in the left sidebar.
2. Click **New query**.
3. Delete anything already in the query box.
4. On your Mac, open this file in TextEdit or VS Code:
   `/Users/Shivansh/Desktop/ShivanshAI-BETA/supabase-schema.sql`
5. Select all (`Cmd + A`), copy (`Cmd + C`), then paste into the Supabase query box.
6. Click **Run**. You should see a green **Success** message.

> Important: copy from the actual `.sql` file, not from a chat message or a numbered list. Extra text like `10:` or `line 10` will cause a syntax error.

If the SQL Editor shows any error, copy the error message and send it to me.

**Already created the tables before sharing existed?** Run [`supabase-share.sql`](supabase-share.sql) once the same way. It is idempotent and adds only the `chat_shares` table, its owner-only policy, and the `get_shared_chat()` public read function. Running the full `supabase-schema.sql` again is also safe.

After running the existing guest, ban, device, and share setup SQL files, also run [`supabase-hardening.sql`](supabase-hardening.sql). It creates shared API rate counters, account-ban/device links, and a database lock for share creation. Older projects that still store guest chat snapshots should also run [`supabase-privacy.sql`](supabase-privacy.sql) once to drop `guest_chats` and revoke service-role access to chats and messages.

**Account theme sync:** existing projects also need the `theme` column on `profiles`. Running the updated `supabase-schema.sql` adds it safely, or run just:

```sql
alter table public.profiles
  add column if not exists theme text check (theme in ('dark', 'light'));
notify pgrst, 'reload schema';
```

---

## What is connected

1. `db-config.js` holds the **Project URL** and **publishable key**.
2. Both pages load the Supabase JS SDK and `db.js`.
3. The Google button's ID token is exchanged with
   `supabase.auth.signInWithIdToken({ provider: 'google', token })`.
4. Chats and messages are saved to `public.chats` / `public.messages` for signed-in users.
5. On load, a signed-in user's history is pulled from the database; existing browser chats are migrated once.
6. Sign-out clears both the Supabase session and local UI state, but keeps saved chats.
7. Email/password signup and login use `supabase.auth.signUp` and `signInWithPassword`. If **Confirm email** is enabled, the user must click the confirmation email before their first login.
8. Share links use `public.chat_shares`, `public.chat_share_messages`, and the `public.create_chat_share()` / `public.get_shared_chat(token)` functions. Creating a share freezes the current conversation. Only the owner can create, change, or revoke a share; anonymous visitors can read just that one active snapshot.

> For quick local testing, you can temporarily disable **Confirm email** in Supabase → Authentication → Providers → Email. Re-enable it before launch.

## Remaining step

Enable **Google** in Supabase → **Authentication → Providers → Google**, paste the **same Client ID** from `auth-config.js` there, and save. If Supabase asks for the Client Secret, use the one from Google Cloud — it belongs only in Supabase, never in this repo.

After that, sign in on the site, send a message, reload, and confirm your chat reappears.

## Password reset email (free code flow)

`reset.html` sends an 8-digit code instead of a reset link. Add the code to Supabase's **Recovery** email template:

1. Supabase → **Authentication → Email Templates** → **Recovery**
2. Replace the body with:

```html
<h2>Reset your password</h2>
<p>Your ShivanshAI password reset code is:</p>
<p style="font-size:32px;font-weight:700;letter-spacing:6px">{{ .Token }}</p>
<p>Enter this code on the reset page to choose a new password. If you didn't request this, you can ignore this email.</p>
```

3. Save the template.

The **Forgot password?** link on the signup page opens `reset.html`. The user enters their email, receives the code, enters it plus a new password, and the password is updated through Supabase Auth.

`reset.html` also accepts the default Recovery **link**: if the email contains a link instead of a code, clicking it returns to the reset page with a recovery session and the user only has to choose a new password.

> Supabase's free built-in email service is rate-limited (about 2 emails/hour), only sends to project team addresses, and always shows Supabase as the sender. For real users and **SHIVANSH AI** branding, configure a custom SMTP provider (Resend, Brevo, etc.) under **Authentication → SMTP Settings**, then set the sender name and From address there.

## Branded email with Resend (recommended)

Resend's free tier includes 3,000 emails/month. A verified domain is required to send to anyone other than your own address.

1. In [Resend → Domains](https://resend.com/domains), add your domain and copy the DNS records it gives you into your registrar (Cloudflare, Namecheap, etc.). Wait for the domain to show **Verified**.
2. In [Resend → API Keys](https://resend.com/api-keys), create a key with **Sending access**, restricted to that domain. Copy the key — it starts with `re_`.
3. In Supabase, open **Authentication → Email → SMTP Settings**:
   - **Host:** `smtp.resend.com`
   - **Port:** `465`
   - **Username:** `resend`
   - **Password:** your Resend API key
   - **Sender email:** `no-reply@yourdomain.com`
   - **Sender name:** `SHIVANSH AI`
4. In Supabase → **Authentication → URL Configuration**, set:
   - **Site URL:** `https://shivanshai-beta.vercel.app`
   - **Redirect URLs:** `https://shivanshai-beta.vercel.app/**`, `http://localhost:8000/**`, and `http://localhost:8010/**`
5. Save, then request a new password reset email. The sender should now be **SHIVANSH AI**.

Never put the Resend API key in this repo. Supabase stores it server-side.

### Free no-domain route: Brevo + Gmail

If you do not want to buy a domain yet, Brevo's free plan allows 300 emails/day and can send from a verified Gmail address. The sender will show as **SHIVANSH AI &lt;yourgmail@gmail.com&gt;**, not a custom domain.

1. Create a free Brevo account.
2. In Brevo → **Settings → Senders, Domains, IPs → Senders**, add a sender:
   - **From name:** `SHIVANSH AI`
   - **From email:** your Gmail address
   - Enter the 6-digit code Brevo emails you to verify the sender.
3. In Brevo → **SMTP & API → SMTP**, copy the SMTP login and generate an **SMTP key** (not an API key).
4. In Supabase → **Authentication → Email → SMTP Settings**:
   - **Host:** `smtp-relay.brevo.com`
   - **Port:** `587` (or `465` with SSL)
   - **Username:** the SMTP login from Brevo
   - **Password:** the Brevo SMTP key
   - **Sender email:** the verified Gmail address
   - **Sender name:** `SHIVANSH AI`
5. Save and send a test reset email.

Brevo will warn that a Gmail sender domain cannot be authenticated. That is expected on the free route; it works for testing, but a custom domain is better for launch.

If an SMTP key is ever exposed, rotate it immediately in Brevo, update Supabase, and check the provider's send logs. The full runbook is in [SECURITY.md](SECURITY.md).
