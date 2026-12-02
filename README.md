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
- Streaming-style chat bubbles with lightweight markdown formatting
- Copy, regenerate, and feedback actions on replies
- Light/dark theme (remembers your choice), responsive mobile drawer
- Keyboard shortcuts: `⌘/Ctrl + K` for new chat, `Enter` to send, `Shift + Enter` for newline
- Chat history saved to Supabase for signed-in users, with a local `localStorage` copy

## Signup / login page

`signup.html` includes **Google sign-in** as the primary option, plus an email + password form, password strength, validation, and a toggle to login mode. It shares the same theme as the chat page and carries the signed-in profile into `app.html`.

**Google setup:** follow [GOOGLE_SETUP.md](GOOGLE_SETUP.md), then paste your Client ID into `auth-config.js`.

Password reset is live at `reset.html`: enter your email, receive an 8-digit code, then choose a new password. It uses Supabase Auth's Recovery OTP — see [setup.md](setup.md) for the email template. Email/password signup and login are also connected to Supabase Auth. If **Confirm email** is enabled in Supabase, new users must confirm their address before logging in. The Terms of Service and Privacy Policy links open an in-page reader (`legal.js`) — review that template content with a lawyer before launch.

## GitHub + Vercel deployment

This folder is a Git repo pushed to <https://github.com/ShivanshAI-BETA/ShivanshAI-BETA>.

1. Go to <https://vercel.com/new> and choose **Import Git Repository**.
2. Select `ShivanshAI-BETA/ShivanshAI-BETA`.
3. Framework preset: **Other** (static site). Build command: leave empty. Output directory: `.` (root).
4. Click **Deploy**. Vercel will redeploy automatically on every push to `main`.
5. After deployment, add the Vercel URL (e.g. `https://shivanshai-beta.vercel.app`) to **Authorized JavaScript origins** in Google Cloud, otherwise Google sign-in will fail on the live site.

## Database setup

The free Supabase backend is connected via `db-config.js` and `db.js`. See [setup.md](setup.md) and `supabase-schema.sql` for setup details. Google sign-in is exchanged for a Supabase session, and profiles, chats, and messages are private per user through Row Level Security. Never put the `service_role` key in the repo — only the publishable key belongs in `db-config.js`.

## Where the AI goes next

`app.js` currently generates a **demo placeholder reply** in `demoReply()`. Replace that with a call to your backend/LLM API and stream tokens into the assistant message. All the UI plumbing (message state, scrolling, formatting, persistence) is already in place.
