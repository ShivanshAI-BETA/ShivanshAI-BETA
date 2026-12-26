# ShivanshAI Browser Extension (MVP)

Side-panel Chrome extension (Manifest V3) for chatting with ShivanshAI.

## What it does

- Opens ShivanshAI chat in the Chrome side panel.
- Sends messages to the ShivanshAI backend (`/api/chat`) and renders the streamed reply.
- Stores local chat history and a random device ID in `chrome.storage.local`.

## Important

- No API keys are stored in the extension. Requests go to the ShivanshAI backend.
- The backend currently enforces same-origin requests (`api/chat.js`), so a `chrome-extension://<id>` origin will be blocked until the extension origin is allowlisted server-side.
- Signed-in account sync is not wired up yet (planned next).

## Dev

```bash
npm install
npm run build
```

Load `dist/` as an unpacked extension in `chrome://extensions` (Developer mode).
