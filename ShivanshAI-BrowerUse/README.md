# ShivanshAI Browser Extension (MVP)

Side-panel Chrome extension (Manifest V3) for chatting with ShivanshAI.

## What it does

- Opens ShivanshAI chat in the Chrome side panel.
- Sends messages to the ShivanshAI backend (`/api/chat`) and renders the streamed reply.
- Keeps guest and per-account chat history in separate `chrome.storage.local` buckets.
- Reads active page context in Agent mode; password and marked sensitive fields are omitted.
- Reads the active page only while Agent mode is enabled and shows an action/result trace in the side panel.
- Runs ordinary navigation, typing, clicking, and form submissions autonomously. Sensitive and destructive actions are blocked for the user to complete.
- Checks for newer releases and only offers a version with a higher semantic version.

## Important

- No API keys are stored in the extension. Requests go to the ShivanshAI backend.
- History, bookmarks, downloads, and tab-group permissions are not requested.
- A signed-in user's remote chats are fetched in batches. Local guest chats are never copied into an account automatically.

The shipped manifest has a stable public key. The server accepts `chrome-extension://ecncbclapbopmaielaeiinoodabljfem` by default. If `ALLOWED_EXTENSION_ORIGINS` is set, include that origin in the comma-separated list. The website bridge supports the production site and localhost or 127.0.0.1 on ports 3000 and 8000.

When upgrading an older unpacked build, keep the old installation until you have copied any local-only chats you need. Chrome may treat this version as a separate extension. Reconnect your account to retrieve synced chats. Unattributed local chats are never imported into an account automatically.

## Dev

```bash
npm install
npm run build
```

Load `dist/` as an unpacked extension in `chrome://extensions` (Developer mode).
