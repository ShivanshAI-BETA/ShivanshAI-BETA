/* =========================================================
   ShivanshAI — signup / login page logic

   Google and Apple sign-in are wired in for the UI.
   Email/password remains UI-only until its backend is
   connected. See GOOGLE_SETUP.md and APPLE_SETUP.md.
   ========================================================= */

const $ = (id) => document.getElementById(id);

const SESSION_KEY = "shivanshai.session.v1";
const config = window.SHIVANSHAI_AUTH_CONFIG || {};

const els = {
  form: $("authForm"),
  signedOut: $("authSignedOut"),
  signedIn: $("authSignedIn"),
  googleSlot: $("googleSlot"),
  googleAvatar: $("googleAvatar"),
  googleInitial: $("googleInitial"),
  googleName: $("googleName"),
  googleEmail: $("googleEmail"),
  signedInNote: $("signedInNote"),
  signOutBtn: $("signOutBtn"),
  title: $("authTitle"),
  subtitle: $("authSubtitle"),
  nameField: $("nameField"),
  name: $("nameInput"),
  nameError: $("nameError"),
  email: $("emailInput"),
  emailError: $("emailError"),
  password: $("passwordInput"),
  passwordError: $("passwordError"),
  passwordToggle: $("passwordToggle"),
  strength: $("strengthWrap"),
  strengthLabel: $("strengthLabel"),
  termsRow: $("termsRow"),
  terms: $("termsCheck"),
  termsError: $("termsError"),
  forgot: $("forgotBtn"),
  submit: $("authSubmit"),
  submitLabel: $("submitLabel"),
  switchBtn: $("switchBtn"),
  authSwitch: $("authSwitch"),
  toast: $("authToast"),
  apple: $("appleBtn"),
};

let mode = "signup"; // "signup" | "login"
let googleInitializedFor = null;
let appleInitializedFor = null;

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => els.toast.classList.remove("show"), 2800);
}

/* ------------------------- session ------------------------- */
function getSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); }
  catch { return null; }
}

function saveSession(session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function updateSessionUI() {
  const session = getSession();
  const signedIn = Boolean(session && ["google", "apple"].includes(session.provider));
  els.signedOut.hidden = signedIn;
  els.signedIn.hidden = !signedIn;

  if (signedIn) {
    const providerName = session.provider === "google" ? "Google" : "Apple";
    els.googleName.textContent = session.name || providerName + " user";
    els.googleEmail.textContent = session.email || "";
    els.signedInNote.textContent = "Signed in securely with " + providerName;
    const hasPhoto = Boolean(session.picture);
    els.googleAvatar.hidden = !hasPhoto;
    els.googleInitial.hidden = hasPhoto;
    if (hasPhoto) els.googleAvatar.src = session.picture;
    else els.googleInitial.textContent = (session.name || providerName.charAt(0)).charAt(0).toUpperCase();
  }
}

/* ------------------------- theme ------------------------- */
function toggleTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("shivanshai.theme", next);
}
$("authThemeBtn").addEventListener("click", toggleTheme);
$("mobileThemeBtn").addEventListener("click", toggleTheme);

/* ------------------------- Google Identity Services ------------------------- */
function googleConfigured() {
  const id = config.googleClientId || "";
  return id.length > 20 && !id.includes("PASTE_");
}

function decodeCredential(token) {
  const base64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

function handleGoogleCredential(response) {
  let profile;
  try { profile = decodeCredential(response.credential); }
  catch { toast("Google sign-in failed to read your profile"); return; }

  if (profile.exp && profile.exp * 1000 < Date.now()) {
    toast("Google session expired — please try again");
    return;
  }

  saveSession({
    provider: "google",
    sub: profile.sub,
    name: profile.name || "Google user",
    email: profile.email || "",
    picture: profile.picture || "",
    signedInAt: Date.now(),
  });

  updateSessionUI();
  toast("Signed in as " + (profile.name || profile.email || "Google user"));
}

function renderGoogleButton() {
  const slot = els.googleSlot;
  slot.innerHTML = "";

  if (!googleConfigured()) {
    slot.innerHTML = `
      <button class="oauth-btn" type="button" disabled>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.4a4.6 4.6 0 0 1-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3Z"/><path fill="#34A853" d="M12 22c2.7 0 5-.9 6.6-2.5l-3.2-2.5c-.9.6-2 1-3.4 1a6 6 0 0 1-5.6-4.1H3.1v2.6A10 10 0 0 0 12 22Z"/><path fill="#FBBC05" d="M6.4 13.9a6 6 0 0 1 0-3.8V7.5H3.1a10 10 0 0 0 0 9l3.3-2.6Z"/><path fill="#EA4335" d="M12 6c1.5 0 2.8.5 3.8 1.5l2.8-2.8A10 10 0 0 0 3.1 7.5l3.3 2.6A6 6 0 0 1 12 6Z"/></svg>
        <span>Continue with Google</span>
      </button>
      <p class="google-hint">Add your Client ID in auth-config.js</p>`;
    return;
  }

  if (!window.google?.accounts?.id) {
    slot.innerHTML = '<button class="oauth-btn" type="button" disabled>Loading Google…</button>';
    return;
  }

  if (googleInitializedFor !== config.googleClientId) {
    window.google.accounts.id.initialize({
      client_id: config.googleClientId,
      callback: handleGoogleCredential,
      auto_select: false,
    });
    googleInitializedFor = config.googleClientId;
  }

  window.google.accounts.id.renderButton(slot, {
    theme: "outline",
    size: "large",
    shape: "rect",
    text: mode === "signup" ? "signup_with" : "signin_with",
    width: 192,
    logo_alignment: "left",
  });
}

/* ------------------------- Apple sign-in ------------------------- */
function appleConfigured() {
  const id = config.appleServiceId || "";
  return id.length > 3 && !id.includes("PASTE_");
}

function appleRedirectUri() {
  return config.appleRedirectUri || window.location.origin + "/signup.html";
}

async function signInWithApple() {
  if (!appleConfigured()) {
    toast("Add your Apple Services ID in auth-config.js");
    return;
  }
  if (!window.AppleID?.auth) {
    toast("Apple sign-in is still loading — try again in a moment");
    return;
  }

  const redirectURI = appleRedirectUri();
  try {
    const initKey = config.appleServiceId + "|" + redirectURI;
    if (appleInitializedFor !== initKey) {
      window.AppleID.auth.init({
        clientId: config.appleServiceId,
        scope: "name email",
        redirectURI,
        usePopup: true,
      });
      appleInitializedFor = initKey;
    }

    const response = await window.AppleID.auth.signIn();
    const authorization = response.authorization || {};
    if (!authorization.id_token && !authorization.code) {
      toast("Apple didn't return a valid response");
      return;
    }

    let payload = {};
    if (authorization.id_token) {
      try { payload = decodeCredential(authorization.id_token); } catch { /* ignore */ }
    }
    if (payload.exp && payload.exp * 1000 < Date.now()) {
      toast("Apple session expired — please try again");
      return;
    }

    const nameParts = response.user?.name || {};
    const name = [nameParts.firstName, nameParts.lastName].filter(Boolean).join(" ").trim()
      || payload.email || "Apple user";

    saveSession({
      provider: "apple",
      sub: payload.sub || response.user?.id || "",
      name,
      email: response.user?.email || payload.email || "",
      picture: "",
      signedInAt: Date.now(),
    });

    updateSessionUI();
    toast("Signed in as " + name);
  } catch (err) {
    const code = err && (err.error || err.message || "");
    if (String(code).includes("cancel") || String(code).includes("closed")) toast("Apple sign-in cancelled");
    else toast("Apple sign-in failed — check your Services ID and Return URLs");
  }
}

els.signOutBtn.addEventListener("click", () => {
  localStorage.removeItem(SESSION_KEY);
  try { window.google?.accounts?.id?.disableAutoSelect(); } catch { /* ignore */ }
  updateSessionUI();
  renderGoogleButton();
  toast("Signed out");
});

/* ------------------------- mode switching ------------------------- */
function setMode(next) {
  mode = next;
  const signup = mode === "signup";

  els.title.textContent = signup ? "Create your account" : "Welcome back";
  els.subtitle.textContent = signup
    ? "Start chatting with ShivanshAI-1.1 in seconds."
    : "Log in to continue your conversations.";
  els.nameField.hidden = !signup;
  els.termsRow.hidden = !signup;
  els.termsError.textContent = "";
  els.forgot.hidden = signup;
  els.strength.setAttribute("aria-hidden", String(!signup));
  els.password.placeholder = signup ? "At least 8 characters" : "Enter your password";
  els.password.autocomplete = signup ? "new-password" : "current-password";
  els.submitLabel.textContent = signup ? "Create account" : "Log in";
  els.apple.querySelector("span").textContent = (signup ? "Sign up" : "Continue") + " with Apple";
  els.authSwitch.innerHTML = signup
    ? 'Already have an account? <button type="button" class="text-link" id="switchBtn">Log in</button>'
    : 'New to ShivanshAI? <button type="button" class="text-link" id="switchBtn">Create an account</button>';

  $("switchBtn").addEventListener("click", () => setMode(signup ? "login" : "signup"));
  ["nameError", "emailError", "passwordError"].forEach((k) => {
    els[k].textContent = "";
    els[k === "nameError" ? "name" : k === "emailError" ? "email" : "password"].classList.remove("invalid");
  });

  renderGoogleButton();
}

els.switchBtn.addEventListener("click", () => setMode("login"));
els.forgot.addEventListener("click", () => toast("Password reset coming soon"));
els.apple.addEventListener("click", signInWithApple);

/* ------------------------- password strength ------------------------- */
function scorePassword(value) {
  let score = 0;
  if (value.length >= 8) score++;
  if (value.length >= 12) score++;
  if (/[A-Z]/.test(value) && /[a-z]/.test(value)) score++;
  if (/\d/.test(value) && /[^A-Za-z0-9]/.test(value)) score++;
  return Math.min(score, value.length >= 8 ? 4 : 2);
}

els.password.addEventListener("input", () => {
  const value = els.password.value;
  const level = scorePassword(value);
  els.strength.dataset.level = String(level);
  els.strengthLabel.textContent = value ? ["", "Weak", "Fair", "Good", "Strong"][level] : "";
  if (els.passwordError.textContent) {
    els.passwordError.textContent = "";
    els.password.classList.remove("invalid");
  }
});

els.passwordToggle.addEventListener("click", () => {
  const showing = els.password.type === "password";
  els.password.type = showing ? "text" : "password";
  els.passwordToggle.classList.toggle("showing", showing);
  els.passwordToggle.setAttribute("aria-label", showing ? "Hide password" : "Show password");
  els.passwordToggle.title = showing ? "Hide password" : "Show password";
});

/* ------------------------- validation + submit ------------------------- */
function setError(input, errorEl, message) {
  errorEl.textContent = message;
  input.classList.toggle("invalid", Boolean(message));
}

function validate() {
  let ok = true;
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(els.email.value.trim());

  if (mode === "signup" && els.name.value.trim().length < 2) {
    setError(els.name, els.nameError, "Please enter your name.");
    ok = false;
  } else setError(els.name, els.nameError, "");

  setError(els.email, els.emailError, emailOk ? "" : "Enter a valid email address.");
  if (!emailOk) ok = false;

  if (els.password.value.length < (mode === "signup" ? 8 : 1)) {
    setError(els.password, els.passwordError, mode === "signup" ? "Use at least 8 characters." : "Enter your password.");
    ok = false;
  } else setError(els.password, els.passwordError, "");

  if (mode === "signup" && !els.terms.checked) {
    els.termsError.textContent = "Please accept the terms to continue.";
    ok = false;
  } else els.termsError.textContent = "";

  return ok;
}

[els.name, els.email].forEach((input) => input.addEventListener("input", () => {
  input.classList.remove("invalid");
  const err = input === els.name ? els.nameError : els.emailError;
  err.textContent = "";
}));
els.terms.addEventListener("change", () => { els.termsError.textContent = ""; });

els.form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!validate()) return;

  // TODO: email/password auth backend (Firebase or Supabase) goes here.
  els.submit.classList.add("busy");
  els.submitLabel.textContent = "Please wait…";
  setTimeout(() => {
    els.submit.classList.remove("busy");
    els.submitLabel.textContent = mode === "signup" ? "Create account" : "Log in";
    toast(mode === "signup"
      ? "Details look good — email signup backend isn't connected yet"
      : "Details look good — email login backend isn't connected yet");
  }, 700);
});

/* ------------------------- init ------------------------- */
(function init() {
  const saved = localStorage.getItem("shivanshai.theme");
  if (saved === "dark" || saved === "light") document.documentElement.dataset.theme = saved;
  else if (window.matchMedia("(prefers-color-scheme: dark)").matches) document.documentElement.dataset.theme = "dark";

  els.strength.setAttribute("aria-hidden", "false");
  els.apple.disabled = !appleConfigured();
  els.apple.title = appleConfigured()
    ? "Sign in with Apple"
    : "Add your Apple Services ID in auth-config.js";
  updateSessionUI();
  renderGoogleButton();

  // The GIS script is loaded with async/defer; retry until it is available.
  let attempts = 0;
  const waitForGoogle = setInterval(() => {
    if (window.google?.accounts?.id || attempts++ > 40) {
      clearInterval(waitForGoogle);
      renderGoogleButton();
    }
  }, 150);
})();
