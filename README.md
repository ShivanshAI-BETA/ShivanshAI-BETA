# ShivanshAI — Website Preview (v1.1)

A polished, responsive ChatGPT/Claude-style interface for **ShivanshAI-1.1**, plus a matching signup/login page.

## Run it

Open `index.html` (chat) or `signup.html` (signup/login) directly in a browser, or serve the folder:

```bash
cd ShivanshAI-BETA
python3 -m http.server 8000
# then visit http://localhost:8000
```

No build step, frameworks, or dependencies required.

## What's included

- Sidebar with new chat, searchable chat history, and delete chats
- Model picker: ShivanshAI-1.1 / 1.1 Fast / 1.1 Pro
- Welcome screen with prompt suggestion cards
- Streaming-style chat bubbles with lightweight markdown formatting
- Copy, regenerate, and feedback actions on replies
- Light/dark theme (remembers your choice), responsive mobile drawer
- Keyboard shortcuts: `⌘/Ctrl + K` for new chat, `Enter` to send, `Shift + Enter` for newline
- Chat history saved to `localStorage`

## Signup / login page

`signup.html` includes email + password signup, **Google sign-in**, **Apple sign-in**, password strength, validation, and a toggle to login mode. It shares the same theme as the chat page and carries the signed-in profile into `index.html`.

- **Google setup:** follow [GOOGLE_SETUP.md](GOOGLE_SETUP.md), then paste your Client ID into `auth-config.js`.
- **Apple setup:** follow [APPLE_SETUP.md](APPLE_SETUP.md), then paste your Services ID into `auth-config.js` and replace the domain verification file.

Email/password is still UI-only until a backend is connected.

## GitHub + Vercel deployment

This folder is a Git repo pushed to <https://github.com/ShivanshAI-BETA/ShivanshAI-BETA>.

1. Go to <https://vercel.com/new> and choose **Import Git Repository**.
2. Select `ShivanshAI-BETA/ShivanshAI-BETA`.
3. Framework preset: **Other** (static site). Build command: leave empty. Output directory: `.` (root).
4. Click **Deploy**. Vercel will redeploy automatically on every push to `main`.
5. After deployment, add the Vercel URL (e.g. `https://shivanshai-beta.vercel.app`) to **Authorized JavaScript origins** in Google Cloud, otherwise Google sign-in will fail on the live site.

## Where the AI goes next

`app.js` currently generates a **demo placeholder reply** in `demoReply()`. Replace that with a call to your backend/LLM API and stream tokens into the assistant message. All the UI plumbing (message state, scrolling, formatting, persistence) is already in place.
