# PROJECT_MEMORY.md

Persistent notes for this repo. Update this file when important behavior, decisions, or workflows change.

## Product / repo context
- **ShivanshAI** is the website/app in this repo (deployed to Vercel from `main`, prod: `https://shivanshai-beta.vercel.app`).
- **Chrome extension** lives in `ShivanshAI-BrowerUse/` (MV3 side panel). This is the browser-use/chat extension that should connect to the same ShivanshAI account/chats as the website.
- **Browser chat in the Chrome extension (v0.5.0)** runs Qwen3-VL-2B-Instruct locally in an extension worker using Transformers.js and pinned ONNX model weights. Browser auto mode routes requests about the current tab or explicit browser tasks through a one-step-at-a-time local agent loop and returns normal chat replies. Model generation, page observations, screenshots, and browser actions run locally. When online, chat turns still use the server safety and ban checks, without sending page context. Image generation remains an explicit online choice. Signed-in chats continue syncing with the website. The first model download is about 1.4–1.6 GB and is cached by Chrome.

## Security / constraints (do not forget)
- Keep website/app secrets out of client code. The Groq key stays server-side (`GROQ_API_KEY` on Vercel) and is injected by `api/chat.js`.
- **Do not rotate the exposed Groq key** unless the user explicitly asks (user said to forget about it earlier).
- Preserve existing moderation/bans/owner-only admin/auth/chat/DB/security behavior when making changes.

## Extension architecture
- Extension UI: `ShivanshAI-BrowerUse/src/sidepanel/App.tsx` (React side panel).
- Extension Supabase sync: `ShivanshAI-BrowerUse/src/shared/supabase.ts`, `ShivanshAI-BrowerUse/src/shared/db.ts`.
  - Uses same Supabase project/tables as web app (`profiles`, `chats`, `messages`).
  - Session stored in `chrome.storage.local`.
  - Guest chats remain local per surface.
- Extension chat calls go to ShivanshAI backend (`/api/chat` SSE), not Groq directly. Requests include Bearer token + `deviceId`.
- Website↔extension connect bridge:
  - Content script: `ShivanshAI-BrowerUse/src/content/bridge.ts` (runs on ShivanshAI website pages; also localhost for dev).
  - Background: `ShivanshAI-BrowerUse/src/background/index.ts` receives website session and sets Supabase session in extension.
  - Website side: `app.js` handles `?connectExtension=1` / Browser Use modal connect flow.
- Website UI for extension: `app.html` Browser Use modal has **Download extension** + **Connect extension** + unpacked-load steps.

## Build / package / deploy workflow
- Extension build command:
  ```bash
  cd ShivanshAI-BrowerUse
  npm run build
  ```
- `npm run build` does: Vite build + copy static + auto-package zip.
- Build output: `ShivanshAI-BrowerUse/dist/`.
- Auto-packaged download zip: repo root `ShivanshAI-extension.zip` (served by website/Vercel after deploy).
- Version/update metadata: `extension-version.json` (repo root) with `version` and `downloadUrl`.
- When releasing extension update:
  1. Bump version in `ShivanshAI-BrowerUse/public/manifest.json` (and `package.json` if desired).
  2. Update `extension-version.json` to same version.
  3. Run `cd ShivanshAI-BrowerUse && npm run build` (rebuilds dist + refreshes `ShivanshAI-extension.zip`).
  4. Commit/push `main` so Vercel deploys the new zip + version file.

## Update/install behavior (no Chrome Web Store)
- Chrome Web Store is **not free** (one-time ~$5 registration) so do not rely on it.
- Unpacked/local extensions do **not** silently auto-update.
- Best no-cost update flow for users (keeps same folder/ID/settings):
  1. Install once: unzip and Load unpacked from a permanent folder.
  2. For updates: download new zip and replace files in that same folder.
  3. In `chrome://extensions`, click **Reload** (do NOT Remove/re-add; removing or changing folder can change extension ID).
- Extension side panel checks `https://shivanshai-beta.vercel.app/extension-version.json` and shows an **Update available** banner with download link when versions differ.

## CORS / origin behavior (important)
- API origin checks are in `api/_admin.js` (`allowedOrigin` / `sameOrigin` / `applyCors`), used by `api/chat.js`, `api/ban-status.js`, `api/guest-sync.js`, etc.
- **Current behavior:** if `ALLOWED_EXTENSION_ORIGINS` is not set, any `chrome-extension://...` origin is allowed by default (so per-user unpacked extension IDs work without Vercel config).
- If `ALLOWED_EXTENSION_ORIGINS` is set, only listed extension origins/IDs are allowed (lockdown mode). Values can be full origins (`chrome-extension://<id>`) or IDs.
- Localhost/127.0.0.1/[::1] origins are allowed for dev convenience.
- Same-site requests (matching host) are allowed.

## Sync behavior
- Chat sync is two-way via Supabase polling (~5s) plus focus/visibility refresh.
- Website: `app.js` `syncFromDb()` polls/pulls remote chats; avoids clobbering active streaming when possible.
- Extension: `App.tsx` polls remote chats and pushes local changes via `dbSaveChat`/`dbDeleteChat`.
- Sync is not realtime push yet (could be upgraded to Supabase realtime subscriptions if requested).

## Quick troubleshooting
- **"Cross-origin requests are not allowed."** from extension API calls: means deployed API rejected the origin. With current code deployed, default should allow chrome-extension origins; ensure Vercel has latest `api/_admin.js` deployed. If `ALLOWED_EXTENSION_ORIGINS` is set, make sure it includes the extension origin/ID.
- **Website says "Extension not detected"**: extension not installed/enabled, or website tab was opened before extension loaded/reloaded. Reload the ShivanshAI website tab after installing/reloading extension. Content script only runs on allowed site origins.
- **Connect works but API calls fail**: check extension ID/origin allow behavior and Vercel deploy; also check Groq/Supabase env vars.

## 2026-12-17 - Agent mode v1 (extension)
- Website/normal chat model: `ShivanshAI-1.1` mapped to `openai/gpt-oss-20b` only (Fast/Pro removed from UI/API mapping).
- Prior remote Agent mode (`ShivanshAI-Agent` / gpt-oss-120b) was replaced in v0.5.0 by on-device Qwen3-VL browser chat.
- v0.5.0 local browser actions are grounded in a fresh active-page snapshot, rechecked before action, and bounded to 12 steps. They skip form submission and sensitive controls.
- Extension browser actions use `activeTab`, `scripting`, and `tabs` permissions. Updates replace files in the same unpacked folder, then reload the extension.
