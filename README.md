# ShivanshAI — Website Preview (v1.1)

A polished, responsive ChatGPT/Claude-style interface for **ShivanshAI-1.1**, plus a matching signup/login page.

## Run it

Open `index.html` (landing), `app.html` (chat), or `signup.html` (signup/login) directly in a browser, or serve the folder:

```bash
cd ShivanshAI-BETA
python3 -m http.server 8000
# then visit http://localhost:8000
```

No build step, frameworks, or dependencies required.

## What's included

- A landing page at the root URL built around a live example thread, a saved-thread archive, a quiet feature list, and a CTA
- Sidebar with new chat, searchable chat history, and delete chats
- Model picker: ShivanshAI-1.1 / 1.1 Fast / 1.1 Pro
- Welcome screen with prompt suggestion cards
- Real streaming answers from Groq, with lightweight markdown formatting and LaTeX math via KaTeX (inline `$…$`, display `$$…$$`)
- Image generation: describe a picture in chat and it is painted inline, with the size inferred from words like “wide” or “portrait”
- Writing tools at `tools.html`: AI Detector and AI Humanizer, embedded from Clever AI
- Voice input: tap the mic, speak, and the transcript is added to your message (up to 2 minutes)
- Read-only share links with copy, expiry (24 hours / 7 days / 30 days / never), and revoke
- Copy, regenerate, and feedback actions on replies
- Light/dark theme saved to your account when signed in, or to this device (random device id + `localStorage`) as a guest, with responsive mobile drawer
- Keyboard shortcuts: `⌘/Ctrl + K` for new chat, `Enter` to send, `Shift + Enter` for newline
- Chat history saved to Supabase for signed-in users, with a local `localStorage` copy

## Writing tools (Clever AI)

`tools.html` adds an **AI Detector** and **AI Humanizer** to ShivanshAI. Clever's direct API (`POST /v1/detect`, `POST /v1/humanize`) is not public yet, so the page embeds their free widgets inside the ShivanshAI true-black glass layout. Clever's “Powered by Clever” attribution stays visible inside the widget, and the text is processed by Clever under their terms.

To connect it:

1. Sign in at <https://cleverhumanizer.ai/api> and create one **AI Detector** widget and one **AI Humanizer** widget.
2. Allowlist `shivanshai-beta.vercel.app` and `localhost` in both widgets.
3. Copy each 32-character widget ID into `clever-config.js`:

   ```js
   window.SHIVANSHAI_CLEVER = {
     detectorWidgetId: "…",
     humanizerWidgetId: "…",
   };
   ```

4. Redeploy. The **Writing tools** link appears in the chat sidebar once both IDs are valid; until then the link stays hidden.

The widget IDs are public embed identifiers, not secret keys. The page uses Clever's `widget.js`, which renders each tool in a cross-origin iframe and keeps its own branding visible. If Clever opens API access later, the same page can call it through a server-side proxy with no widget.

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

**Existing projects:** run [`supabase-share.sql`](supabase-share.sql) once in Supabase → **SQL Editor** to add the `chat_shares` table and the `get_shared_chat()` public read function. Fresh projects get the same block from `supabase-schema.sql`. Guest chats stay local and cannot be shared until they are signed in and saved.

## Owner console and moderation

The owner console lives at `admin.html` and is inert without a server-verified owner session. Accounts, chats, guest snapshots, password resets, impersonation, and bans are handled through `POST /api/admin`; every action is re-checked on the server against `shivanshprint11@gmail.com`.

**Existing projects:** run [`supabase-admin.sql`](supabase-admin.sql) once to add the guest tables, then [`supabase-bans.sql`](supabase-bans.sql) for `user_bans`, [`supabase-ip-bans.sql`](supabase-ip-bans.sql) for guest IP bans, [`supabase-appeals.sql`](supabase-appeals.sql) for ban appeals, [`supabase-device-bans.sql`](supabase-device-bans.sql) for device bans and signed-in device/IP history, and [`supabase-grants.sql`](supabase-grants.sql) so the server-side secret key can read profiles, chats, and messages and read/write the guest tables. Each ban and appeal migration grants its own table to the server-side key.

Bans can last any length from one minute to five years, or be permanent, and can be revoked at any time. An account ban is written to `user_bans` and mirrored to Supabase Auth's `ban_duration`, so it blocks new sign-ins and active sessions immediately. Guest chats are not tied to an account, so a guest ban blocks the request IP through `ip_bans`. Every automatic ban, and every account ban set from the console, also writes a row in `device_bans` for the browser's random device id, so signing out, switching accounts, or continuing as a guest does not lift it; signed-in requests record their IP, browser, and device id in `account_devices` so the owner can see where an account is used and ban a device directly. Banned people see `banned.html`, which shows the reason, the end date, and returns them to the app within about two seconds once the ban is revoked or expires. The owner account cannot be banned from the console.

**Ban appeals:** a person banned by automatic moderation can request one human review from `banned.html`. The ticket stores the exact message that triggered the ban, the whole chat around it, the moderation reason, and an optional note. Tickets wait in the **Tickets** tab in the owner console, with a count and banner notification; accepting one lifts the account, IP, or device ban immediately (and the sibling bans written for the same offense), and keeping it closes the ticket without changing the ban. Each new ban starts a fresh ticket, so someone who is unbanned and banned again can appeal again; an older open ticket is closed automatically when a newer ban replaces it. Manual bans are not appealable through this form because a human already made that decision.

**Automatic moderation:** every user message is screened by [`api/_moderation.js`](api/_moderation.js) before it reaches the model. Clear cases are caught instantly without a model call (a direct n-word insult, or asking how to conceal a body), and everything else is classified by a small Groq model with a short timeout that fails open. A violation bans the sender on the spot and their next request shows `banned.html`:

| Severity | Example | Ban length |
| --- | --- | --- |
| Hate slur | the n-word used directly against a person | 1 minute |
| Harassment | severe, repeated attacks on a specific person or group | 15 minutes |
| Serious crime | concrete help with fraud, hacking, trafficking, or doxxing | 1 hour |
| Violent threat | credible threat to hurt someone, or weapons instructions | 24 hours |
| Severe harm | how to kill someone or hide a body, mass violence, CSAM | Permanent |

The owner account is never auto-banned. Bans are attributed to `auto-moderation` and can be revoked from the console like any other. The classifier is lenient by design: ordinary arguments, profanity, dark humor, sexual jokes, fiction, and discussion of crime, drugs, law, or medicine are allowed. Only clear, serious harm is banned, and the model falls back to allowing the message on timeout so a slow check never blocks normal chat. Every automatic ban stores the exact flagged message and the full chat transcript in its ban row, and also locks the browser's device id; [`api/appeal.js`](api/appeal.js) lets the banned person open one review ticket per ban; the client never reads or writes tickets directly.

## Security

See [SECURITY.md](SECURITY.md) for the secret-rotation runbook, the Supabase dashboard checklist, and how to report a vulnerability. Security headers (`nosniff`, referrer policy, microphone-only permissions, frame denial) are set in `vercel.json`.

## AI model (Groq)

Answers now stream from **Groq**. The browser calls `/api/chat`; [`api/chat.js`](api/chat.js) adds the key on the server, so it never reaches the client.

| UI model | Groq model | Reasoning effort |
| --- | --- | --- |
| ShivanshAI-1.1 | `openai/gpt-oss-120b` | medium |
| ShivanshAI-1.1 Fast | `openai/gpt-oss-20b` | low |
| ShivanshAI-1.1 Pro | `openai/gpt-oss-120b` | high |

**Connect it on Vercel**

1. Open the project → **Settings → Environment Variables**.
2. Add `GROQ_API_KEY` with your key from <https://console.groq.com/keys>.
3. Redeploy. The key is read only by the serverless function; never put it in `app.js` or commit it.

Optional overrides: `GROQ_MODEL_BASE`, `GROQ_MODEL_FAST`, `GROQ_MODEL_PRO` (useful if your Groq plan exposes different model IDs). Automatic moderation uses `openai/gpt-oss-20b`; override it with `GROQ_MODERATION_MODEL`.

**Image generation**

Describe a picture in an ordinary chat message (“make an image of an apple”, “a wide photo of a misty forest”) and it is generated automatically, so the chat model never invents a picture link. Questions about image generation stay as normal text. The size follows the words: “wide”, “landscape”, or “banner” gives Wide, “tall”, “portrait”, or “vertical” gives Tall, and everything else is Square. The browser calls `POST /api/image`, which runs the same account/device/IP ban checks and automatic moderation as chat, then returns a same-origin link. `GET /api/image` streams the picture from a private Supabase Storage bucket through this domain, so the image provider and any credentials stay off the client and a generated picture is cached by the browser. Images are stored in the transcript as lightweight links, so they follow signed-in chats and shared conversations without bloating the database. Limits: 8 generations per minute per account/device, and 60 image loads per minute per IP.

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

> Note: `llama-3.1-8b-instant` and `llama-3.3-70b-versatile` are Enterprise-only on Groq now, so the defaults use the open `openai/gpt-oss` models. If your key exposes different IDs, list them with `curl https://api.groq.com/openai/v1/models -H "Authorization: Bearer $GROQ_API_KEY"` and set the overrides above.
