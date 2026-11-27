# Connect Apple sign-in

Apple sign-in is wired into `signup.html` using Apple's JS SDK. To activate it you need an **Apple Developer Program** membership ($99/year) and a **Services ID**. No backend is required for the UI, but production token verification needs the private key (see the last section).

## 1. Create a Services ID

1. Go to <https://developer.apple.com/account/resources/identifiers/list>.
2. Click **+**, choose **Services IDs**, and click **Continue**.
3. Enter:
   - **Description:** `ShivanshAI-BETA Web`
   - **Identifier:** `com.shivanshai.beta.web`
4. Click **Continue**, then **Register**.
5. Open the new Services ID, enable **Sign In with Apple**, and click **Configure**.

## 2. Configure domains and return URLs

In that Configure screen:

- **Domains:** add `localhost` and your Vercel domain (e.g. `shivanshai-beta.vercel.app`)
- **Return URLs:** add every URL the popup can return to:
  - `http://localhost:8000/signup.html`
  - `http://localhost:8123/signup.html` (only if you use that port)
  - `https://<your-vercel-app>.vercel.app/signup.html`

Click **Done**, then **Save**.

> The code uses your current page URL automatically (`origin + /signup.html`), so each URL you test must be registered above.

## 3. Verify your domain

1. On the same Configure screen, click **Download** next to the domain verification file.
2. Replace `.well-known/apple-developer-domain-association.txt` in this project with the exact file Apple gives you.
3. Commit and push it so Vercel serves it at:
   `https://<your-vercel-app>.vercel.app/.well-known/apple-developer-domain-association.txt`
4. Click **Verify** in the Apple dashboard. The Services ID won't work until verification succeeds.

For `localhost`, Apple generally accepts the configuration once the production domain is verified.

## 4. Create a signing key (needed later for backend verification)

1. Go to <https://developer.apple.com/account/resources/authkeys/list>.
2. Click **+**, name it `ShivanshAI Sign In`, enable **Sign In with Apple**, and select your primary App ID.
3. Click **Continue**, then **Register**.
4. Download the `.p8` key file and note the **Key ID** and your **Team ID**.

Store the `.p8` file and key id on your backend only. Do **not** commit them to this repo. The frontend does not need them.

## 5. Paste the Services ID into the project

Open `auth-config.js`:

```js
appleServiceId: "com.shivanshai.beta.web",
```

Leave `appleRedirectUri` blank to auto-use the current site's `/signup.html`.

## 6. Test it

1. Run `python3 -m http.server 8000` and open <http://localhost:8000/signup.html>.
2. Click **Sign up with Apple** (or **Continue with Apple** in login mode).
3. Approve with your Apple ID. Apple shares your name and email only the first time; the panel shows the name from that first response and falls back to the email in `id_token` afterwards.

If the button is greyed out, the Services ID is still the placeholder. If Apple says *invalid client* or *invalid redirect URI*, check the Services ID and Return URLs exactly.

## Security note

The browser displays the Apple profile for the demo. Before a real launch, send Apple's `id_token` to your backend and verify it with Apple's public keys (`https://appleid.apple.com/auth/keys`) before creating a session. Never trust a decoded token on the frontend alone.
