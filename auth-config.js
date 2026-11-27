/* =========================================================
   ShivanshAI — auth configuration
   Paste your Google OAuth Client ID below. See GOOGLE_SETUP.md
   for the exact clicks needed to create it.
   ========================================================= */

window.SHIVANSHAI_AUTH_CONFIG = {
  // Google OAuth Client ID (safe to include in frontend code)
  googleClientId: "8950263460-ksteolaf1srlib3d076uoo1s9potakln.apps.googleusercontent.com",

  // Apple Services ID, e.g. "com.shivanshai.beta.web". See APPLE_SETUP.md.
  appleServiceId: "PASTE_YOUR_APPLE_SERVICES_ID_HERE",

  // Leave blank to use the current site's /signup.html automatically.
  // If set, it must exactly match a Return URL in your Apple dashboard.
  appleRedirectUri: "",

  // Optional: where "Continue to chat" sends the user after sign-in.
  chatUrl: "index.html",
};
