# Connect Google sign-in

Google sign-in is already wired into `signup.html` using Google Identity Services. You only need a **Client ID** and two settings in Google Cloud. No client secret or server is required for this step.

## 1. Create a Google Cloud project

1. Go to <https://console.cloud.google.com/> and sign in with your Google account.
2. Click **Select a project** (top bar) → **New Project**.
3. Name it `ShivanshAI-BETA` and click **Create**. (This is just an internal label.)

## 2. Set up the OAuth consent screen

1. Go to **APIs & Services → OAuth consent screen**.
2. Choose **External** and click **Create**.
3. Fill in:
   - **App name:** `ShivanshAI-BETA` (this one is shown to users on the consent screen)
   - **User support email:** your email
   - **Developer contact email:** your email
4. Click **Save and continue** through the Scopes step (you don't need to add scopes manually — `email`, `profile`, and `openid` are included by default).
5. On **Test users**, add the Google accounts you'll use while testing. Click **Save and continue**.
6. Review and submit. While the app is in *Testing*, only those test users can sign in. You can publish later when ready.

## 3. Create the OAuth Client ID

1. Go to **APIs & Services → Credentials**.
2. Click **+ Create Credentials → OAuth client ID**.
3. Application type: **Web application**.
4. Name: `ShivanshAI-BETA Web`. (Also just a label.)
5. Under **Authorized JavaScript origins**, add every origin you use:
   - `http://localhost:8000`
   - `http://localhost:8123`
   - Your deployed URL, e.g. `https://your-domain.com`
   
   > Do **not** add a trailing slash or a path.
   >
   > **Authorized redirect URIs: leave this empty.** The Google Identity Services button returns the credential directly to the page in JavaScript, so no redirect URI is needed. (You'd only add redirect URIs if you later switch to a server-side OAuth flow, Firebase, or Supabase.)
6. Click **Create** and copy the **Client ID** (it ends in `.apps.googleusercontent.com`).

## 4. Paste the Client ID into the project

Open `auth-config.js` and replace the placeholder:

```js
googleClientId: "123456789012-abcdefghijklmnopqrstuvwxyz.apps.googleusercontent.com",
```

## 5. Test it

1. Serve the folder locally (Google won't accept `file://` origins):

   ```bash
   python3 -m http.server 8000
   ```

2. Visit <http://localhost:8000/signup.html>.
3. Click the Google button, choose your test account, and approve.
4. You should see a **You're signed in** panel with your Google name/photo and a **Continue to chat** button. That session carries over to `index.html`.

If the button says *Add your Client ID in auth-config.js*, the config is still the placeholder. If Google shows *403: origin not allowed*, the origin in step 3 doesn't exactly match the URL in your address bar.

## Important note about security

This client-side flow displays the Google profile in the UI and stores it in `localStorage` for the demo. Before launching publicly, send the ID token (`response.credential`) to your backend and **verify it with Google's tokeninfo endpoint or a Google auth library** before creating a real account/session. Never trust a decoded JWT on the frontend alone.

## What's next

- **Apple sign-in** — needs an Apple Developer account, a Services ID, and a signing key; it can reuse the same signed-in panel.
- **Email/password** — connect Firebase Auth or Supabase Auth in the `authForm` submit handler.
