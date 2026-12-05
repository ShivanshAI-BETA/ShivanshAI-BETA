/* =========================================================
   ShivanshAI — signup / login page logic

   Google sign-in is the primary auth method. Email/password
   signup and login are handled by Supabase Auth in db.js.
   ========================================================= */

const $ = (id) => document.getElementById(id);

const SESSION_KEY = "shivanshai.session.v1";
const config = window.SHIVANSHAI_AUTH_CONFIG || {};

const els = {
  form: $("authForm"),
  signedOut: $("authSignedOut"),
  signedIn: $("authSignedIn"),
  googleSlot: $("googleSlot"),
  guestBtn: $("guestBtn"),
  legalNote: $("authLegalNote"),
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
};

let mode = "signup"; // "signup" | "login"
let googleInitializedFor = null;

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
  const isGuest = session?.provider === "guest";
  // A guest is a local trial, not an account: keep the signup form in view so
  // they can create an account whenever they are ready.
  const signedIn = Boolean(session && session.provider && !isGuest);
  els.signedOut.hidden = signedIn;
  els.signedIn.hidden = !signedIn;

  if (els.guestBtn) {
    const label = els.guestBtn.querySelector("span");
    if (label) label.textContent = isGuest ? "Back to guest chat" : "Continue as guest";
  }

  if (signedIn) {
    els.googleName.textContent = session.name || "ShivanshAI user";
    els.googleEmail.textContent = session.email || "";
    els.signedInNote.textContent =
      session.provider === "google"
        ? "Signed in securely with Google"
        : "Signed in with email and password";
    const hasPhoto = Boolean(session.picture);
    els.googleAvatar.hidden = !hasPhoto;
    els.googleInitial.hidden = hasPhoto;
    if (hasPhoto) els.googleAvatar.src = session.picture;
    else els.googleInitial.textContent = (session.name || session.email || "S").charAt(0).toUpperCase();
  }
}

/* ------------------------- theme ------------------------- */
function toggleTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("shivanshai.theme", next);
}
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

  const db = window.SHIVANSHAI_DB;
  if (db?.isReady) {
    db.ready()
      .then(() => db.signInWithGoogleToken(response.credential))
      .then(() => { els.signedInNote.textContent = "Account connected — chats will sync"; })
      .catch((err) => {
        console.warn("ShivanshAI DB: Google sign-in failed", err);
        toast("Google sign-in worked, but cloud saving failed — check Supabase Google settings");
      });
  }
}

/* Google briefly renders an intermediate button before swapping in its final
   iframe. Keep the slot hidden until that iframe has loaded so the shape
   change is never visible. */
function revealGoogleSlot(slot) {
  slot.classList.add("ready");
}

function waitForGoogleIframe(slot) {
  const reveal = () => revealGoogleSlot(slot);
  const check = () => {
    const iframe = slot.querySelector("iframe");
    if (!iframe) return false;
    iframe.addEventListener("load", reveal, { once: true });
    setTimeout(reveal, 700); // fallback if load already fired
    return true;
  };
  if (check()) return;
  const interval = setInterval(() => {
    if (check()) clearInterval(interval);
  }, 40);
  setTimeout(() => { clearInterval(interval); reveal(); }, 2500);
}

function renderGoogleButton() {
  const slot = els.googleSlot;
  // Google's button is already in place — don't render a second copy on reload/toggles.
  if (slot.dataset.gsiRendered === "1") return;
  slot.innerHTML = "";

  if (!googleConfigured()) {
    slot.innerHTML = `
      <button class="oauth-btn" type="button" disabled>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.4a4.6 4.6 0 0 1-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3Z"/><path fill="#34A853" d="M12 22c2.7 0 5-.9 6.6-2.5l-3.2-2.5c-.9.6-2 1-3.4 1a6 6 0 0 1-5.6-4.1H3.1v2.6A10 10 0 0 0 12 22Z"/><path fill="#FBBC05" d="M6.4 13.9a6 6 0 0 1 0-3.8V7.5H3.1a10 10 0 0 0 0 9l3.3-2.6Z"/><path fill="#EA4335" d="M12 6c1.5 0 2.8.5 3.8 1.5l2.8-2.8A10 10 0 0 0 3.1 7.5l3.3 2.6A6 6 0 0 1 12 6Z"/></svg>
        <span>Continue with Google</span>
      </button>
      <p class="google-hint">Add your Client ID in auth-config.js</p>`;
    revealGoogleSlot(slot);
    return;
  }

  if (!window.google?.accounts?.id) {
    // Show a placeholder that already looks like the final Google button,
    // so there is no visible shape change when Google's iframe replaces it.
    slot.innerHTML = `
      <button class="oauth-btn google-placeholder" type="button" disabled>
        <svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
        <span>Sign in with Google</span>
      </button>`;
    revealGoogleSlot(slot);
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

  slot.classList.remove("ready");
  const googleWidth = Math.max(220, Math.min(400, Math.round(slot.clientWidth || 360)));
  window.google.accounts.id.renderButton(slot, {
    theme: "outline",
    size: "large",
    shape: "rect",
    text: "signin_with",
    width: googleWidth,
    logo_alignment: "left",
  });
  slot.dataset.gsiRendered = "1";
  waitForGoogleIframe(slot);
}

els.signOutBtn.addEventListener("click", async () => {
  const db = window.SHIVANSHAI_DB;

  // Push any final local changes to the account before removing the local copy.
  if (db?.isSignedIn?.()) {
    try {
      const chats = JSON.parse(localStorage.getItem("shivanshai.chats.v1") || "[]");
      if (Array.isArray(chats) && chats.length) await db.saveAllChats(chats);
    } catch (err) {
      console.warn("ShivanshAI DB: final sync before sign-out failed", err);
    }
  }

  try { await db?.signOut?.(); }
  catch (err) { console.warn("ShivanshAI DB: sign out failed", err); }

  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem("shivanshai.chats.v1");
  try { window.google?.accounts?.id?.disableAutoSelect(); } catch { /* ignore */ }
  updateSessionUI();
  renderGoogleButton();
  toast("Signed out — your chats stay saved to your account");
});

/* ------------------------- guest ------------------------- */
/* Guest mode is a local session only: chats live in this browser and are
   never sent to Supabase. Signing up later keeps those chats and moves them
   to the new account. */
function startGuest() {
  saveSession({
    provider: "guest",
    sub: "guest",
    name: "Guest",
    email: "",
    picture: "",
    signedInAt: Date.now(),
  });
  window.location.href = "app.html";
}

if (els.guestBtn) els.guestBtn.addEventListener("click", startGuest);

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
  // The signup form already has a Terms checkbox, so the extra line above
  // the email divider would just repeat it and cost vertical space.
  if (els.legalNote) els.legalNote.hidden = signup;
  els.termsError.textContent = "";
  els.forgot.hidden = signup;
  els.strength.setAttribute("aria-hidden", String(!signup));
  els.password.placeholder = signup ? "At least 8 characters" : "Enter your password";
  els.password.autocomplete = signup ? "new-password" : "current-password";
  els.submitLabel.textContent = signup ? "Create account" : "Log in";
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
els.forgot.addEventListener("click", () => { window.location.href = "reset.html"; });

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

function authErrorMessage(err) {
  const message = String(err?.message || err || "").toLowerCase();

  if (message.includes("invalid login credentials")) return "Wrong email or password.";
  if (message.includes("email not confirmed")) return "Please confirm your email first — check your inbox.";
  if (message.includes("user already registered")) return "That email already has an account. Log in instead.";
  if (message.includes("password should be at least")) return "Use a stronger password (at least 8 characters).";
  if (message.includes("rate limit") || message.includes("too many")) return "Too many attempts — wait a moment and try again.";
  if (message.includes("unable to validate email")) return "Enter a valid email address.";

  return err?.message || "Something went wrong. Please try again.";
}

function setSubmitting(busy, label) {
  els.submit.classList.toggle("busy", busy);
  els.submit.disabled = busy;
  els.submitLabel.textContent = busy ? label : mode === "signup" ? "Create account" : "Log in";
}

els.form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!validate()) return;

  const db = window.SHIVANSHAI_DB;
  if (!db?.isReady?.()) {
    toast("Account service is not available right now");
    return;
  }

  const email = els.email.value.trim();
  const password = els.password.value;

  setSubmitting(true, mode === "signup" ? "Creating account…" : "Logging in…");
  try {
    await db.ready();

    if (mode === "signup") {
      const { session } = await db.signUpWithEmail(email, password, els.name.value.trim());
      if (session) {
        updateSessionUI();
        toast("Account created — you're signed in");
      } else {
        els.password.value = "";
        els.strength.dataset.level = "0";
        els.strengthLabel.textContent = "";
        toast("Account created — check your email to confirm, then log in");
        setMode("login");
        els.email.value = email;
      }
    } else {
      await db.signInWithEmail(email, password);
      updateSessionUI();
      toast("Welcome back!");
    }
  } catch (err) {
    const message = authErrorMessage(err);
    if (message.toLowerCase().includes("confirm your email") || message.toLowerCase().includes("valid email")) {
      setError(els.email, els.emailError, message);
    } else {
      setError(els.password, els.passwordError, message);
    }
    toast(message);
  } finally {
    setSubmitting(false);
  }
});

/* ------------------------- init ------------------------- */
(function init() {
  const saved = localStorage.getItem("shivanshai.theme");
  if (saved === "dark" || saved === "light") document.documentElement.dataset.theme = saved;
  else document.documentElement.dataset.theme = "dark";

  els.strength.setAttribute("aria-hidden", "false");
  updateSessionUI();
  if (new URLSearchParams(window.location.search).get("mode") === "login") {
    setMode("login");
  }
  window.addEventListener("shivanshai:session", updateSessionUI);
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
