/* =========================================================
   ShivanshAI — signup / login page logic

   Google sign-in is the primary auth method. Email/password
   signup and login are handled by Supabase Auth in db.js.
   ========================================================= */

const $ = (id) => document.getElementById(id);

const SESSION_KEY = "shivanshai.session.v1";
const config = window.SHIVANSHAI_AUTH_CONFIG || {};

/* A relative page only, so a crafted ?next= cannot send anyone off-site. */
function nextTarget() {
  const raw = new URLSearchParams(window.location.search).get("next") || "";
  if (/^[a-zA-Z0-9-]+\.html$/.test(raw)) return raw;
  // Allow same-site html page with a small safe query string (used by extension connect flow).
  const m = raw.match(/^([a-zA-Z0-9-]+\.html)\?([a-zA-Z0-9=&%_.-]+)$/);
  if (!m) return "";
  const page = m[1];
  const params = new URLSearchParams(m[2]);
  // Only allow known-safe params.
  const safe = new URLSearchParams();
  if (params.get("connectExtension") === "1") safe.set("connectExtension", "1");
  const qs = safe.toString();
  return qs ? `${page}?${qs}` : page;
}

function goNext() {
  const next = nextTarget();
  if (!next) return false;
  window.location.href = next;
  return true;
}

const els = {
  form: $("authForm"),
  signedOut: $("authSignedOut"),
  signedIn: $("authSignedIn"),
  googleField: $("googleField"),
  googleSlot: $("googleSlot"),
  guestBtn: $("guestBtn"),
  legalNote: $("authLegalNote"),
  googleAvatar: $("googleAvatar"),
  googleInitial: $("googleInitial"),
  googleName: $("googleName"),
  googleEmail: $("googleEmail"),
  signedInNote: $("signedInNote"),
  adminPanel: $("adminPanelLink"),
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
    if (els.adminPanel) {
      els.adminPanel.hidden =
        String(session.email || "").trim().toLowerCase() !== "shivanshprint11@gmail.com";
    }
    const hasPhoto = Boolean(session.picture);
    els.googleAvatar.hidden = !hasPhoto;
    els.googleInitial.hidden = hasPhoto;
    if (hasPhoto) els.googleAvatar.src = session.picture;
    else els.googleInitial.textContent = (session.name || session.email || "S").charAt(0).toUpperCase();
  }
}

/* ------------------------- OAuth return ------------------------- */
/* GSI normally signs in inside the page. The redirect route is the
   fallback for profiles where that iframe cannot work, so remember that
   we left for Google (and where to land) and finish the trip when the
   session comes back. Kept in sessionStorage so the redirect URL stays
   the plain, allow-listed signup.html. */
const OAUTH_RETURN_KEY = "shivanshai.oauth.return";
const OAUTH_NEXT_KEY = "shivanshai.oauth.next";

function oauthReturnPending() {
  try { return sessionStorage.getItem(OAUTH_RETURN_KEY) === "1"; }
  catch { return false; }
}

function readOAuthNext() {
  try {
    const raw = sessionStorage.getItem(OAUTH_NEXT_KEY) || "";
    return /^[a-zA-Z0-9-]+\.html$/.test(raw) ? raw : "";
  } catch {
    return "";
  }
}

function clearOAuthReturn() {
  try {
    sessionStorage.removeItem(OAUTH_RETURN_KEY);
    sessionStorage.removeItem(OAUTH_NEXT_KEY);
  } catch { /* storage unavailable */ }
}

/* Supabase sends OAuth failures back in the query or hash. Read both
   before the client clears the URL, then remove just the error keys. */
function oauthErrorFromUrl() {
  const query = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(String(window.location.hash || "").replace(/^#/, ""));
  const code = hash.get("error_code") || query.get("error_code") || "";
  const detail =
    hash.get("error_description") ||
    query.get("error_description") ||
    hash.get("error") ||
    query.get("error") ||
    "";
  return { code, detail };
}

function cleanOAuthErrorFromUrl() {
  const url = new URL(window.location.href);
  ["error", "error_code", "error_description"].forEach((key) => {
    url.searchParams.delete(key);
  });
  const hash = new URLSearchParams(String(url.hash || "").replace(/^#/, ""));
  ["error", "error_code", "error_description"].forEach((key) => hash.delete(key));
  const rest = hash.toString();
  url.hash = rest ? `#${rest}` : "";
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

function describeOAuthError({ code, detail }) {
  const text = `${code} ${detail}`.toLowerCase();
  if (text.includes("access_denied")) return "Google sign-in was cancelled.";
  if (text.includes("redirect_uri_mismatch") || text.includes("redirect")) {
    return "Google sign-in is misconfigured. Use email for now.";
  }
  return "Google sign-in couldn't finish. Try again or use email.";
}

async function useGoogleRedirect(options = {}) {
  const { quiet = false } = options;
  const db = window.SHIVANSHAI_DB;
  if (!googleConfigured() || !db?.isReady?.()) {
    if (!quiet) {
      toast(
        googleConfigured()
          ? "Google sign-in is still loading — try again in a moment"
          : "Google sign-in isn't set up yet — use email instead"
      );
    }
    return false;
  }
  if (useGoogleRedirect.pending) return false;
  useGoogleRedirect.pending = true;

  try {
    sessionStorage.setItem(OAUTH_RETURN_KEY, "1");
    sessionStorage.setItem(OAUTH_NEXT_KEY, nextTarget());
  } catch { /* storage unavailable */ }

  try {
    await db.ready();
    await db.signInWithGoogleRedirect();
    return true;
  } catch (err) {
    console.warn("ShivanshAI auth: Google redirect failed", err);
    clearOAuthReturn();
    useGoogleRedirect.pending = false;
    if (!quiet) toast("Couldn't open Google sign-in. Use email or try again.");
    return false;
  }
}

/* Registered early so a redirect session is never missed while the ban
   gate or theme setup is still awaiting. */
window.addEventListener("shivanshai:session", (event) => {
  const session = event.detail;
  if (!session?.provider || session.provider === "guest") return;
  updateSessionUI();
  if (!oauthReturnPending()) return;
  const next = readOAuthNext();
  clearOAuthReturn();
  window.location.replace(next || "app.html");
});

/* ------------------------- theme ------------------------- */
function toggleTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  const prefs = window.SHIVANSHAI_PREFS;
  if (prefs) prefs.setTheme(next);
  else {
    document.documentElement.dataset.theme = next;
    localStorage.setItem("shivanshai.theme", next);
  }
  renderGoogleButton(true);
}
$("mobileThemeBtn").addEventListener("click", toggleTheme);

/* ------------------------- Google sign-in -------------------------
   Google renders the real button inside an iframe. Our own button sits on
   top, so the label and spacing match the card, while clicks pass through to
   Google's iframe and keep the working sign-in flow. */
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
      .then(() => {
        els.signedInNote.textContent = "Account connected — chats will sync";
        goNext();
      })
      .catch((err) => {
        console.warn("ShivanshAI DB: Google sign-in failed", err);
        toast("Google sign-in worked, but cloud saving failed — check Supabase Google settings");
      });
  }
}

function markGoogleReady(ready) {
  const field = els.googleField;
  const slot = els.googleSlot;
  if (!field || !slot) return;
  if (ready) {
    field.dataset.gsiReady = "1";
    slot.dataset.gsiRendered = "1";
  } else {
    delete field.dataset.gsiReady;
    delete slot.dataset.gsiRendered;
  }
}

function renderGoogleButton(force) {
  const slot = els.googleSlot;
  if (!googleConfigured() || !window.google?.accounts?.id) return;
  if (!slot.clientWidth) return; // signed-in view is hidden

  const googleWidth = Math.max(200, Math.min(400, Math.round(els.googleField.clientWidth)));
  const renderedWidth = Number(slot.dataset.gsiWidth || 0);
  const alreadyRightSize =
    slot.dataset.gsiRendered === "1" && Math.abs(renderedWidth - googleWidth) < 8;
  if (!force && alreadyRightSize) return;

  if (googleInitializedFor !== config.googleClientId) {
    window.google.accounts.id.initialize({
      client_id: config.googleClientId,
      callback: handleGoogleCredential,
      auto_select: false,
    });
    googleInitializedFor = config.googleClientId;
  }

  slot.innerHTML = "";
  markGoogleReady(false);
  const lightMode = document.documentElement.dataset.theme !== "dark";
  window.google.accounts.id.renderButton(slot, {
    theme: lightMode ? "filled_black" : "outline",
    size: "large",
    shape: "rect",
    text: "continue_with",
    width: googleWidth,
    logo_alignment: "left",
  });
  slot.dataset.gsiWidth = String(googleWidth);

  // Google's iframe renders async. When it appears, let it handle clicks.
  // If it never appears (blocked/unsupported), the visible button becomes
  // an automatic redirect fallback — no extra "not working?" link needed.
  const confirmRendered = () => {
    if (slot.querySelector("iframe")) {
      markGoogleReady(true);
      return true;
    }
    return false;
  };
  if (confirmRendered()) return;
  const watch = new MutationObserver(() => { if (confirmRendered()) watch.disconnect(); });
  watch.observe(slot, { childList: true, subtree: true });
  setTimeout(() => {
    watch.disconnect();
    if (!confirmRendered()) markGoogleReady(false);
  }, 2500);
}

// When Google's iframe is ready, pointer-events pass through to it. When it
// isn't (blocked/unsupported), this click auto-redirects to Google sign-in.
els.googleField?.addEventListener("click", (e) => {
  if (els.googleField.dataset.gsiReady === "1") return;
  e.preventDefault();
  useGoogleRedirect({ quiet: false });
});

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
  localStorage.setItem("shivanshai.chats.owner.v1", "guest");
  try { window.google?.accounts?.id?.disableAutoSelect(); } catch { /* ignore */ }
  updateSessionUI();
  renderGoogleButton();
  toast("Signed out — your chats stay saved to your account");
});

/* ------------------------- guest ------------------------- */
/* Guest mode is a local session: chats live in this browser under a random
   device id. A write-only snapshot is also saved on the server for owner
   support/safety review. Signing up later keeps those chats and moves them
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
}

els.switchBtn.addEventListener("click", () => setMode("login"));
els.forgot.addEventListener("click", () => {
  const email = els.email.value.trim();
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const params = new URLSearchParams();
  if (valid) params.set("email", email);
  const next = nextTarget();
  if (next) params.set("next", next);
  const query = params.toString();
  window.location.href = "reset.html" + (query ? "?" + query : "");
});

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
  if (message.includes("banned")) return "This account has been banned from ShivanshAI by its Moderation team.";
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
        if (goNext()) return;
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
      if (goNext()) return;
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

/* ------------------------- moderation ban gate ------------------------- */
/* A banned device or guest network should not even reach the sign-in
   form. Signed-in accounts are checked too, so a still-valid session
   lands on the notice instead of the app. */
async function checkBanGate() {
  let token = "";
  try {
    token = (await window.SHIVANSHAI_DB?.getAccessToken?.()) || "";
  } catch {
    /* treat as a guest */
  }

  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;

  try {
    const response = await fetch("/api/ban-status", {
      method: "POST",
      headers,
      body: JSON.stringify({
        deviceId: window.SHIVANSHAI_PREFS?.deviceId || "",
      }),
      cache: "no-store",
    });
    if (!response.ok) return false;
    const data = await response.json().catch(() => null);
    if (data?.banned) {
      window.location.replace("banned.html");
      return true;
    }
  } catch {
    /* Offline or transient failure: keep the form usable. */
  }
  return false;
}

/* ------------------------- init ------------------------- */
(async function init() {
  const prefs = window.SHIVANSHAI_PREFS;
  const saved = prefs?.getTheme();
  if (saved) prefs.applyTheme(saved);
  else document.documentElement.dataset.theme = "dark";

  const oauthError = oauthErrorFromUrl();
  if (oauthError.detail || oauthError.code) {
    clearOAuthReturn();
    cleanOAuthErrorFromUrl();
    toast(describeOAuthError(oauthError));
  } else if (oauthReturnPending()) {
    const returning =
      new URLSearchParams(window.location.search).has("code") ||
      String(window.location.hash || "").includes("access_token=");
    if (returning) toast("Finishing Google sign-in…");
  }

  if (await checkBanGate()) return;

  els.strength.setAttribute("aria-hidden", "false");
  updateSessionUI();
  const existing = getSession();
  if (existing && existing.provider && existing.provider !== "guest") {
    // A normal ?next= visit, or a session that arrived from the OAuth
    // redirect before this script's listener was attached.
    const dest = nextTarget() || (oauthReturnPending() ? readOAuthNext() || "app.html" : "");
    if (dest) {
      clearOAuthReturn();
      window.location.replace(dest);
      return;
    }
  }
  if (new URLSearchParams(window.location.search).get("mode") === "login") {
    setMode("login");
  }
  window.addEventListener("shivanshai:session", () => {
    updateSessionUI();
    prefs?.syncFromAccount();
  });
  prefs?.syncFromAccount();
  renderGoogleButton();

  if (window.matchMedia("(pointer: fine)").matches && !getSession()) {
    const signedOut = $("authSignedOut");
    if (signedOut && !signedOut.hidden) {
      (mode === "signup" ? els.name : els.email).focus();
    }
  }

  // The GIS script is loaded with async/defer; retry until it is available.
  let attempts = 0;
  const waitForGoogle = setInterval(() => {
    if (window.google?.accounts?.id || attempts++ > 40) {
      clearInterval(waitForGoogle);
      renderGoogleButton();
    }
  }, 150);

  // Re-render when the oauth row switches between two columns and stacked.
  let googleResizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(googleResizeTimer);
    googleResizeTimer = setTimeout(() => renderGoogleButton(true), 160);
  });
})();
