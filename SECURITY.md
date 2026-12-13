# Security

ShivanshAI is a beta. This page covers how to report a problem and how to rotate anything that has been exposed.

## Report a vulnerability

Email **privacy@shivanshai.app** with:

- what you found and where;
- the steps to reproduce it;
- whether any user data or keys may have been exposed.

Please do not open a public issue for a live vulnerability, and do not test against other people's accounts or data.

## Secrets stay out of the repo

Only the publishable Supabase key belongs in `db-config.js`. Everything else lives in environment variables:

| Secret | Where it belongs |
| --- | --- |
| `GROQ_API_KEY` | Vercel → Settings → Environment Variables (and local `.env.local`) |
| Supabase `service_role` key (`SUPABASE_SERVICE_ROLE_KEY`) | Vercel → Settings → Environment Variables (and local `.env.local` for testing). Never in `db-config.js`, client code, or git. |
| SMTP password (Brevo/Resend) | Supabase → Authentication → SMTP Settings |
| Google OAuth client secret | Supabase → Authentication → Providers → Google |
| Google OAuth client ID | Public; `auth-config.js` is fine |

`.env`, `.env.*`, `.vercel/` and logs are git-ignored. If a secret is ever committed, rotate it first and clean history second — deleting the commit alone does not revoke it.

## Rotate a leaked secret

### Brevo SMTP key

1. Brevo → **SMTP & API → SMTP** → deactivate the old SMTP key and generate a new one.
2. Supabase → **Authentication → Emails → SMTP Settings** → replace the password.
3. Save, then request a password-reset email and confirm delivery.
4. Check Brevo → **Statistics → Email** for unexpected sends from the old key.

### Groq API key

1. Groq Console → **API Keys** → delete the old key and create a new one.
2. Update `GROQ_API_KEY` in Vercel for Production, Preview and Development.
3. Update `.env.local` locally, then redeploy.
4. Check usage in the Groq console for requests you did not make.

### Supabase keys

1. Rotate the `service_role` and publishable keys in Supabase → **Project Settings → API**.
2. Update `db-config.js` for the publishable key and Vercel env vars for anything server-side.
3. Redeploy and sign in again to confirm sessions still work.

## Supabase dashboard checklist

These settings cannot be changed from this repo:

- **Authentication → URL Configuration**
  - Site URL: `https://shivanshai-beta.vercel.app`
  - Redirect URLs: `https://shivanshai-beta.vercel.app/**`, `http://localhost:8000/**`, `http://localhost:8010/**`
- **Authentication → Email Templates**
  - Brand every template as **SHIVANSH AI**.
  - Recovery must include the 8-digit `{{ .Token }}` code used by `reset.html`; do not rely on a reset link.
- **Authentication → SMTP Settings**
  - Verified sender, sender name `SHIVANSH AI`, current SMTP key.
- **Authentication → Providers → Google**
  - Client ID and secret match the Google Cloud project; authorized origin includes the Vercel URL and localhost.
  - The hosted OAuth fallback returns to `signup.html`; keep the Supabase callback (`https://<project>.supabase.co/auth/v1/callback`) in Google Cloud's **Authorized redirect URIs**, and keep the site URL / redirect allowlist in Supabase pointing at the deployed domain.
- **Database → Row Level Security**
  - `profiles`, `chats`, `messages`, `chat_shares`, and `chat_share_messages` have RLS enabled and the policies from `supabase-schema.sql`.
  - Share rows are owner-only. Anonymous readers can only call `get_shared_chat(token)`, which returns a frozen snapshot and nothing after revocation or expiry.
  - Run the schema again after any manual dashboard edits to restore the policies. Existing projects need `supabase-share.sql` once.
- **Database → SQL Editor**
  - Run `supabase-admin.sql` once to create `guest_sessions` and `guest_chats` with RLS enabled and no client policies.
  - Run `supabase-bans.sql` once to create `user_bans` with RLS enabled and no client policies.
  - Run `supabase-ip-bans.sql` once to create `ip_bans` for guest IP bans, with RLS enabled and no client policies.
  - Run `supabase-appeals.sql` once to add the `evidence`/`transcript` columns and `ban_appeals` for human review tickets, with RLS enabled and no client policies.
  - Run `supabase-device-bans.sql` once to create `device_bans` and `account_devices`, and to let appeals name a device. Both have RLS enabled and no client policies.
  - Run `supabase-grants.sql` once so the server-side secret key can read profiles, chats and messages and read/write the guest tables. The ban and appeal migrations grant their own tables to the service role.

## Owner console

The console lives at `admin.html` but is inert without a server-verified owner session.

1. Add `SUPABASE_SERVICE_ROLE_KEY` to Vercel → Settings → Environment Variables (and local `.env.local`). Without it, `/api/admin`, `/api/guest-sync`, and `/api/ban-status` return `503` instead of leaking data or guessing at account state.
2. Run `supabase-admin.sql`, `supabase-bans.sql`, `supabase-ip-bans.sql`, `supabase-appeals.sql`, and `supabase-device-bans.sql` in Supabase.
3. Sign in at `signup.html?mode=login&next=admin.html` with `shivanshprint11@gmail.com`.
4. Open `admin.html`.

Passwords are stored by Supabase as one-way hashes. The console can set a new password but can never display an existing one. “Sign in as user” creates a one-time magic link, opens it in a new tab, and offers a restore button for the owner session. Bans are issued from the account detail pane; `banned.html` shows the reason and end date and re-checks so a revoked or expired ban restores access automatically. Automatic bans can be appealed once from that screen: the **Tickets** tab shows each request with the exact flagged message, and accepting it lifts the ban.

## Application safeguards already in place

- API keys are read only inside `api/` serverless functions.
- `/api/chat`, `/api/image`, and `/api/transcribe` reject cross-origin calls, cap request sizes, and rate-limit per IP. Image creation additionally verifies the account/device/IP ban state and moderates the prompt before returning a same-origin image link; the image provider is only reachable through the server proxy.
- Model/provider metadata is stripped from streamed replies, and the assistant is instructed to identify only as ShivanshAI.
- Chat and profile rows are private per user through Supabase RLS.
- `/api/admin` is gated on the server: it verifies the caller's Supabase access token and allows only `shivanshprint11@gmail.com`. Bypassing the UI with JavaScript grants nothing.
- Bans are stored in `user_bans` and mirrored to Supabase Auth's `ban_duration`. Guest bans are stored in `ip_bans`. Every automatic ban, and every account ban set from the console, also writes a `device_bans` row for the browser's random device id, so signing out, switching accounts, or continuing as a guest cannot lift it, and signed-in requests record their IP/browser/device in `account_devices`. `/api/ban-status`, `/api/chat`, `/api/guest-sync`, and `/api/appeal` verify all three server-side, so an active session is blocked immediately even if the browser skips the notice. Accepting an appeal or revoking a ban clears the sibling rows written for the same offense. The owner account cannot be banned from the console.
- `/api/chat` screens each user message with `api/_moderation.js` before calling the model and bans the sender only for clear, serious violations. Direct slurs and explicit body-concealment requests are matched locally; other messages go to a small Groq classifier with a high confidence bar and a short timeout that fails open. Normal profanity, insults, dark humor, sexual jokes, fiction, and discussion of crime, drugs, law, or medicine are allowed. Automatic bans are written with `banned_by = 'auto-moderation'`, store the exact message and full chat transcript, appear in the console like any other ban, and are never applied to the owner account.
- `/api/appeal` lets a banned account, guest IP, or device open one review ticket per automatic ban. The caller is verified with the same server-side token/IP/device checks as `/api/ban-status`; tickets are stored in `ban_appeals` with RLS enabled and no client policies. The exact flagged message and chat transcript are copied from the ban row at request time, and only `/api/admin` can list or resolve tickets. A later ban gets its own ticket even if an earlier ticket is still open; the older open ticket is closed automatically so it cannot block the new one.
- Admin responses are allow-listed and never return password hashes, refresh tokens, or raw provider metadata.
- `/api/guest-sync` is write-only from the public side, rate-limited, and uses the service role server-side. Guest tables have RLS enabled with no client policies.
- Share links use a random 192-bit URL token, are read-only, and can be revoked or given an expiry. The snapshot is frozen when the link is created, so later messages are never exposed through an old link. The public database function returns only the snapshot and never exposes user ids, emails, or profiles.
- `vercel.json` sets `nosniff`, a strict referrer policy, a microphone-only permissions policy, frame denial, a popup-safe opener policy, and HSTS.
