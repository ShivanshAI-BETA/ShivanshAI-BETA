# ShivanshAI — Website Preview (v1.1)

A responsive chat workspace for ShivanshAI, with account sync and a companion Chrome extension.

## Run it

For the chat and API routes, run the local server:

```bash
cp .env.example .env.local
node dev-server.mjs
# then visit http://localhost:8000
```

The local server binds to `127.0.0.1` and does not serve hidden files. A plain static server can preview the landing page only.

## What's included

- A scrollable landing page at the root URL with a sky-and-cloud hero, floating browser-window chat mockup, feature cards, FAQ, and CTA (Newsreader + IBM Plex Sans, monochrome ink)
- Sidebar with new chat, searchable chat history, and delete chats
- ShivanshAI-1.1 chat and a separate Browser Use agent mode in the extension
- Welcome screen with prompt suggestion cards
- Real streaming answers from Groq, with lightweight markdown formatting and LaTeX math via KaTeX (inline `$…$`, display `$$…$$`)
- Image generation: describe a picture in chat and it is painted inline, with the size inferred from words like “wide” or “portrait”
- AI Humanizer in the sidebar for rewriting a passage with Clever AI
- Voice input: tap the mic, speak, and the transcript is added to your message (up to 2 minutes)
- Read-only share links with copy, expiry (24 hours / 7 days / 30 days / never), and revoke
- Copy and regenerate actions on replies
- Light/dark theme saved to your account when signed in, or to this device (random device id + `localStorage`) as a guest, with responsive mobile drawer
- Keyboard shortcuts: `⌘/Ctrl + K` for new chat, `Enter` to send, `Shift + Enter` for newline
- Chat history saved to Supabase for signed-in users, with account-separated local backups

## AI Humanizer

The sidebar opens Clever AI in a sandboxed, cross-origin iframe. The first-party chat page creates the frame and exchanges only sizing and credit-visibility messages with it. Clever processes text entered in the frame under its own terms. The public embed ID is in `app.js`. The production domain and development hosts must be on the widget’s allowed list in Clever.

## Browser Use extension

The Chrome extension can read the active page and perform DOM actions when Agent mode is enabled. It sends the active page URL without query or fragment, title, visible text and control descriptions to the chat API; visible text can include personal data. Password and marked sensitive fields are omitted. Ordinary navigation, typing, clicking, and form submissions run autonomously; payment, destructive, and sensitive actions remain blocked and require the user to complete them. The side panel shows an action/result trace. History, bookmark, download, and automatic tab-group permissions are not requested.

Agent mode can optionally use a user's ChatGPT plan through OpenAI's supported **Sign in with ChatGPT** flow. This requires running the bundled local Node.js helper (`node chatgpt-helper/server.mjs`) from the extracted extension folder. The helper handles loopback OAuth and keeps credentials under the local user profile; ChatGPT-plan requests go directly from the local helper to OpenAI, not through the ShivanshAI server. The feature is opt-in and subject to account eligibility, OpenAI plan limits and terms. OpenAI's current plan-usage flow does not support its native Computer Use tool; ShivanshAI continues to run its own DOM action loop. See `ShivanshAI-BrowerUse/chatgpt-helper/README.md`.

Extension chats are stored in separate local buckets for guest use and each signed-in account. Remote sync reads messages in batches instead of issuing one request per chat. Install or update the unpacked extension from `ShivanshAI-BrowerUse/dist` after running its build.

## Signup / login page

`signup.html` includes **Google sign-in** as the primary option, plus an email + password form, password strength, validation, and a toggle to login mode. It shares the same theme as the chat page and carries the signed-in profile into `app.html`.

The Google button uses Google Identity Services first. If a browser profile blocks the GSI iframe (third-party cookies, an extension, or stale Google session state), the **Sign in with a redirect** link under the buttons sends the browser through Supabase's hosted Google OAuth flow instead. Both routes create the same Supabase session, and a successful redirect returns straight to the chat.

**Google setup:** follow [GOOGLE_SETUP.md](GOOGLE_SETUP.md), then paste your Client ID into `auth-config.js`.

Password reset is live at `reset.html`: enter your email, receive an 8-digit code, then choose a new password. It uses Supabase Auth's Recovery OTP — see [setup.md](setup.md) for the email template. Email/password signup and login are also connected to Supabase Auth. If **Confirm email** is enabled in Supabase, new users must confirm their address before logging in. The Terms of Service and Privacy Policy links open an in-page reader (`legal.js`) that describes the live AI, voice, and storage flows; review it with a lawyer before launch.

## GitHub + Vercel deployment

This folder is a Git repo pushed to <https://github.com/ShivanshAI-BETA/ShivanshAI-BETA>.

1. Go to <https://vercel.com/new> and choose **Import Git Repository**.
2. Select `ShivanshAI-BETA/ShivanshAI-BETA`.
3. Framework preset: **Other** (static site). Build command: leave empty. Output directory: `.` (root).
4. Click **Deploy**. Vercel will redeploy automatically on every push to `main`.
5. After deployment, add the Vercel URL (e.g. `https://shivanshai-beta.vercel.app`) to **Authorized JavaScript origins** in Google Cloud, otherwise Google sign-in will fail on the live site.

## Database setup

The free Supabase backend is connected via `db-config.js` and `db.js`. See [setup.md](setup.md) and `supabase-schema.sql` for setup details. Google sign-in is exchanged for a Supabase session, and profiles, chats, and messages are private per user through Row Level Security. Never put the `service_role` key in the repo — only the publishable key belongs in `db-config.js`.

## Share links

Sharing requires an account because the snapshot is stored in Supabase. Open a conversation, tap the share icon, then create a link. Shared pages live at `share.html?t=<token>`; the token is random, read-only, and returns a frozen copy of that conversation while the link is active. Messages added to the chat later are not included. You can change the expiry, copy the link, or revoke it at any time. Revoked and expired links show the unavailable state.

**Existing projects:** run [`supabase-share.sql`](supabase-share.sql) once in Supabase → **SQL Editor** to add the `chat_shares` table and the `get_shared_chat()` public read function. Fresh projects get the same block from `supabase-schema.sql`. Guest chats stay in the browser and are not uploaded to the server. Only saved account chats can be shared. Signing in keeps guest history separate.

After the guest, account-ban, device-ban, and share tables exist, run [`supabase-hardening.sql`](supabase-hardening.sql) once in Supabase → **SQL Editor**. It adds shared API counters, exact account-ban/device links, and a database lock that keeps one active share per chat. If the shared counter RPC is unavailable, the server falls back to temporary per-instance counters. Existing projects should also run [`supabase-privacy.sql`](supabase-privacy.sql) once to drop legacy guest snapshots and revoke service-role access to chats and messages.

## Owner console and moderation

The owner console is embedded in `app.html` at `app.html?view=admin` (with `admin.html` redirecting there), so the app sidebar stays available; it is inert without a server-verified owner session. Accounts, guest session metadata, password resets, impersonation, and bans are handled through `POST /api/admin`; every action is re-checked on the server against `shivanshprint11@gmail.com`. The owner console does not load or display chat history, and the server-side admin API does not read chat or message content.

**Existing projects:** run [`supabase-admin.sql`](supabase-admin.sql) once to add the guest sessions table, then [`supabase-bans.sql`](supabase-bans.sql) for `user_bans`, [`supabase-ip-bans.sql`](supabase-ip-bans.sql) for guest IP bans, [`supabase-device-bans.sql`](supabase-device-bans.sql) for device bans and signed-in device/IP history, and [`supabase-grants.sql`](supabase-grants.sql) so the server-side secret key can read profiles and manage guest sessions and bans without access to chats or messages. Each ban migration grants its own table to the server-side key. Run [`supabase-hardening.sql`](supabase-hardening.sql) last, after the guest, ban, and share tables exist, then [`supabase-privacy.sql`](supabase-privacy.sql) on older projects to remove legacy guest snapshots.

Bans can last any length from one minute to five years, or be permanent, and can be revoked at any time. An account ban is written to `user_bans` and mirrored to Supabase Auth's `ban_duration`, so it blocks new sign-ins and active sessions immediately. Guest sessions are not tied to an account, so guest bans use IP blocks (`ip_bans`) and device blocks (`device_bans`). After the hardening migration, account device restrictions are linked to the exact account ban that created them. Signed-in requests record their IP, browser, and device id in `account_devices` so the owner can see where an account is used and ban a device directly. Banned people see `banned.html`, which shows the reason, the end date, and returns them to the app within about two seconds once the ban is revoked or expires. The owner account cannot be banned from the console.

Bans are manual only. Messages and image prompts are not screened automatically and no automatic bans are issued.

## Security

See [SECURITY.md](SECURITY.md) for the secret-rotation runbook, the Supabase dashboard checklist, and how to report a vulnerability. Security headers (`nosniff`, referrer policy, microphone-only permissions, frame denial) are set in `vercel.json`.

## AI model (Groq)

Answers now stream from **Groq**. The browser calls `/api/chat`; [`api/chat.js`](api/chat.js) adds the key on the server, so it never reaches the client.

| Mode | Groq model | Reasoning effort |
| --- | --- | --- |
| Website chat | `openai/gpt-oss-20b` | medium |
| Extension Agent mode | `openai/gpt-oss-120b` | medium |

**Connect it on Vercel**

1. Open the project → **Settings → Environment Variables**.
2. Set `SUPABASE_SERVICE_ROLE_KEY` for server-side moderation and add `GROQ_API_KEY` with your key from <https://console.groq.com/keys>.
3. Redeploy. The key is read only by the serverless function; never put it in `app.js` or commit it.

The optional `GROQ_BASE_URL` setting changes the API endpoint. The model IDs are defined in `api/chat.js`.

**Image generation**

Describe a picture in an ordinary chat message and it is generated automatically. The browser calls `POST /api/image`, which checks account, device and IP bans, then returns a same-origin link. `GET /api/image` streams the picture from Supabase Storage. If storage fails, the request returns an error instead of creating a chat image that cannot be saved. The migration in [`supabase-hardening.sql`](supabase-hardening.sql) enables shared counters for image, chat, transcription, guest-sync and ban-status limits. If the shared counter RPC is unavailable, the server logs a warning and uses temporary per-instance limits.

Providers are tried in order:

1. **Cloudflare Workers AI** — FLUX.1 schnell, primary. Its free Workers plan includes 10,000 Neurons every day (roughly 170–200 pictures, reset at 00:00 UTC) and it never watermarks. Add `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` (a token with the *Workers AI* permission). Override the model with `CLOUDFLARE_IMAGE_MODEL`; `CLOUDFLARE_IMAGE_STEPS` (1–8, default 4) trades speed and quota for detail.
2. **Vercel AI Gateway** — clean, unwatermarked images, used only if Cloudflare is unavailable. On Vercel it authenticates with the deployment's automatic `VERCEL_OIDC_TOKEN`, so there is nothing to paste; every team gets $5 of free credits each month. Locally, set `AI_GATEWAY_API_KEY`. Override the model with `GATEWAY_IMAGE_MODEL` (default `openai/gpt-image-2`).
3. **Google Gemini** — used when `GEMINI_API_KEY` (or `GOOGLE_AI_API_KEY`) is set. Override the model with `GEMINI_IMAGE_MODEL`.

Set `IMAGE_PROVIDER` to `cloudflare`, `gateway`, or `gemini` to pin one provider instead of the chain. FLUX paints a square, so Wide and Tall ask for that framing and crop the centre to the chosen ratio in the transcript.

**Voice input**

The mic button records with the browser's `MediaRecorder`, then POSTs the clip to `/api/transcribe`, which forwards it to `whisper-large-v3-turbo` on the server. The transcript is added to the composer so it can be edited before sending. Recordings are capped at 2 minutes and 4 MB; the key stays server-side. Override the model with `GROQ_TRANSCRIBE_MODEL`. Requires a secure context (HTTPS or `localhost`) and microphone permission; the browser must support `MediaRecorder` (current Chrome, Edge, Firefox, Safari).

**Rate limits**

When Groq returns `429`, the proxy reads `Retry-After` / `x-ratelimit-reset-*` and returns the wait time. The chat then shows "ShivanshAI usage over — reset in: m:ss", disables the composer, and unlocks automatically when the countdown ends. The reset time is stored in `localStorage` so a reload doesn't bypass it.

**Local testing**

```bash
cp .env.example .env.local     # paste your key into .env.local
node dev-server.mjs            # http://localhost:8000
```

`dev-server.mjs` serves the static site and mounts the same `/api/chat`, `/api/image`, and `/api/transcribe` handlers. `.env.local` is git-ignored.
