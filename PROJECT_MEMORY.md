# PROJECT_MEMORY.md

Persistent notes for this repo. Update this file when important behavior, decisions, or workflows change.

## Product / repo context
- **ShivanshAI** is the website/app in this repo (deployed to Vercel from `main`, prod: `https://shivanshai-beta.vercel.app`).
- **Chrome extension** lives in `ShivanshAI-BrowerUse/` (MV3 side panel). This is the browser-use/chat extension that should connect to the same ShivanshAI account/chats as the website.
- Browser-use Agent mode runs in the extension side panel; use the model configured for `ShivanshAI-Agent` and show a concise action/result trace, not true model CoT.

## Security / constraints (do not forget)
- Keep website/app secrets out of client code. The Groq key stays server-side (`GROQ_API_KEY` on Vercel) and is injected by `api/chat.js`.
- **Do not rotate the exposed Groq key** unless the user explicitly asks (user said to forget about it earlier).
- Preserve existing manual moderation/bans/owner-only admin/auth/chat/DB/security behavior when making changes.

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
- Extension Agent mode (v0.3.0): toggle in side panel; sends `mode:"agent"` + active-tab `pageContext` to `/api/chat`; backend maps to `ShivanshAI-Agent` -> `openai/gpt-oss-120b` with larger context limits (120 msgs, 30k chars/msg, ~480k chars total, 120k pageContext, 8192 max completion tokens).
- Agent v1 actions (best-effort, selector-based): open_url/open_tab/click/type/scroll/extract/wait. Results appended to chat.
- Extension permissions added for agent mode: `activeTab`, `scripting`, `tabs`. Update by replacing same unpacked folder and reloading extension.

## 2026-12-29 - Agent mode reliability (extension v0.4.9)
- Consolidated send/regenerate into one bounded 16-step agent loop with page-load-aware context refresh, abortable waits, clearer recovery after failed controls, and stopping after repeated failures.
- Ordinary navigation, typing, clicking, and form submissions run autonomously. Password/payment-bearing forms and sensitive/destructive actions remain blocked or paused for user completion.
- Added a concise action/result trace in the conversation, accessible-name-based control labels, and retries for transient agent API errors. The sidebar Browser Use link enables Agent mode.
- Rebuilt and repackaged the extension as v0.4.9; root and extension READMEs now describe the current autonomous-action behavior.

## 2026-12-29 - ChatGPT plan connector (extension v0.5.0)
- Added optional Sign in with ChatGPT plan use for extension Agent mode. It uses the documented OAuth/PKCE loopback flow, validates state and signed ID-token claims, supports multiple locally saved account registrations, model selection, token refresh and revocation.
- Bundled a dependency-free Node.js local helper. It binds to 127.0.0.1, allows only the signed extension origin, stores credentials outside Chrome storage under the local user profile, and sends Responses API requests directly to OpenAI with `store:false` and `stream:true`; shared Vercel backend never receives these tokens or plan requests.
- ChatGPT plan use is opt-in; ordinary chat and standard Agent mode remain unchanged. OpenAI plan-use preview does not support native Computer Use, so requests use ShivanshAI's own DOM action loop.
- Updated the legal/privacy disclosures, helper install docs and extension package to v0.5.0.

## 2026-12-28 - Removed automatic moderation (autoban)
- Removed `api/_moderation.js`, `api/appeal.js`, `supabase-appeals.sql`, the moderation calls in `api/chat.js` and `api/image.js`, the ban appeal UI on `banned.html`, and the Tickets/appeals UI and admin actions.
- Bans are manual only from the owner console (`banned.html` + `/api/ban-status` remain for manual account/IP/device bans). No message or image prompt is screened automatically.

## 2026-12-28 - Landing page redesign (Docket-inspired, ShivanshAI branding)
- Replaced the fixed full-viewport six-scene film in `index.html` / `landing.css` / `landing.js` with a scrollable landing page: floating glass header, light sky hero with CSS clouds/peaks, centered Newsreader headline, floating browser-window chat mockup with thread chips, feature strip, 3-step section, alternating feature rows with pastel art cards, FAQ accordion, sky CTA band, and footer.
- Kept ShivanshAI identity: name, square mark, copy, Newsreader + IBM Plex Sans fonts, monochrome ink accent. No Docket assets or blue accent were copied; sky uses pure CSS/SVG.
- Preserved legal modal (`legal.js` + `#legalModal`), signed-in link/label swaps (`data-primary-link`/`data-login-link`), Supabase auth-hash forwarding, mobile menu, in-window typewriter, and added scroll reveal + scroll-spy nav. No changes to app/auth/API/ban behavior.

## 2026-12-28 - Removed admin chat viewer and guest chat snapshots
- Owner console (`admin.html` / `admin.js`) no longer loads or displays account chats, messages, or guest chat snapshots. Removed the chat blocks, guest review tab/route, per-person chat counts, and the Chats/Messages dashboard stats; `/api/admin` `overview`, `user_detail`, and `guest_detail` return account/guest metadata, devices, and bans only.
- `/api/guest-sync` now records only guest session metadata (device id, IP, browser user agent, last seen) for ban checks and no longer accepts or stores chat content. `app.js` sends only `deviceId`; guest chats stay in browser `localStorage` and guest chat deletion no longer depends on server sync.
- `supabase-admin.sql` / `supabase-grants.sql` / `supabase-hardening.sql` updated to drop guest snapshots and keep service_role out of `chats`/`messages`; added `supabase-privacy.sql` for existing projects to drop legacy `guest_chats`, `chat_count`, and the old snapshot function.
- Updated `legal.js` Terms/Privacy, landing privacy copy in `index.html`, `auth.js` comment, and README/SECURITY/setup docs to state that the owner console does not display chat content. Kept one-time owner sign-in for user support, documented as such.
- Also fixed landing signed-in header duplicate button by hiding login links instead of relabeling them as “Open chat” (`e56566b`).

## 2026-12-28 - Embedded and redesigned owner console
- Moved the owner console into `app.html?view=admin` so the app sidebar and topbar remain available; `admin.html` now redirects there. Sidebar Admin console link opens the view in-place with history/popstate support, and returning to chat/humanizer closes it cleanly.
- Refactored `admin.js` into an IIFE exposing `window.SHIVANSHAI_ADMIN.open/close`, reusing `db.js` auth (added `refreshAccessToken`, `getUserEmail`, `stopAutoRefresh`) instead of creating a second Supabase client.
- Redesigned `admin.css` and admin markup: cleaner header/stats, pill tabs/search toolbar, refined directory rows, detail metadata grid, calmer status callouts, responsive split panel, and restyled modals. Added `view=admin` route preservation to `auth.js`/`reset.js` `next` handling and updated signup admin link and docs.
- Mobile-optimized owner console: master-detail flow (directory first, focused detail with Back to directory and scroll restoration), full-width segmented tabs, search + icon refresh row, 16px inputs to prevent iOS zoom, 42–44px touch targets, safe-area padding, and bottom-sheet modals on small screens.

## 2026-12-28 - Full mobile optimization for chat app and related pages
- Browser Use on phones/tablets (coarse pointer or width ≤ 640px) shows a clear "Use this on a computer" notice inside the modal, hides the desktop extension download/connect flow, and skips extension status pings; desktop flow is unchanged.
- Optimized `app.html` / `app.js` / `styles.css` for phones: `visualViewport` height syncing for the iOS keyboard, opaque full-height sidebar drawer with background `inert` + focus management + swipe-left close, 16px inputs to prevent iOS zoom, 40–44px touch targets, compact topbar/messages/composer/welcome, wrapping for long text/URLs, bottom-sheet Share/Browser Use dialogs, near-bottom scroll-to-latest button, and `enterkeyhint` with newline-friendly Enter on coarse pointers.
- Switched the app mobile breakpoint to 960px and added coarse-pointer rules for tablets/landscape phones (including 16px inputs and comfortable controls on large touch tablets). Short-height landscape phones get a compact composer/welcome layout.
- Mobile-optimized `landing` (44px header/menu/nav/footer targets, scrim + outside-tap close for nav drawer, legal bottom sheet with 44px controls), `signup`/auth (bottom-sheet legal, 44–48px controls, 16px inputs, short-height compaction), shared chats (`share.html`), and banned page with safe-area padding and overflow protection. Updated signup guest note to clarify guest chats stay in the browser.
- Verified with headless Chrome flows at 320×568, 360×780, 390×844 (light/dark), 430×932, 844×390/932×430 landscape, 768×1024 and 1024×768 tablets, plus desktop 1440×900 regression and admin mobile flows.
