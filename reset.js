/* =========================================================
   ShivanshAI — password reset with an 8-digit emailed code
   Step 1: email -> Supabase sends a Recovery OTP
   Step 2: code + new password -> verify, then update password
   ========================================================= */

const $ = (id) => document.getElementById(id);

const els = {
  form: $("resetForm"),
  wrap: $("resetFormWrap"),
  success: $("resetSuccess"),
  email: $("resetEmail"),
  emailField: $("emailField"),
  code: $("resetCode"),
  password: $("newPassword"),
  confirm: $("confirmPassword"),
  emailError: $("emailError"),
  codeError: $("codeError"),
  passwordError: $("passwordError"),
  confirmError: $("confirmError"),
  resetError: $("resetError"),
  codeField: $("codeField"),
  passwordField: $("passwordField"),
  confirmField: $("confirmField"),
  resendWrap: $("resendWrap"),
  resendBtn: $("resendBtn"),
  submit: $("resetSubmit"),
  submitLabel: $("resetSubmitLabel"),
  title: $("resetTitle"),
  subtitle: $("resetSubtitle"),
  toast: $("resetToast"),
  passwordToggle: $("passwordToggle"),
};

let step = 1;
let pendingEmail = "";
let recoveryLink = false;

// Supabase clears the URL hash while it adopts the recovery session, so read
// it before any async work runs.
const recoveryLinkAtLoad = /(?:^|[#&?])type=recovery(?:&|$)/.test(
  window.location.hash + window.location.search
);

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => els.toast.classList.remove("show"), 3200);
}

function setError(input, errorEl, message) {
  errorEl.textContent = message;
  input.classList.toggle("invalid", Boolean(message));
}

function clearErrors() {
  [els.emailError, els.codeError, els.passwordError, els.confirmError, els.resetError]
    .forEach((el) => { el.textContent = ""; });
  [els.email, els.code, els.password, els.confirm]
    .forEach((el) => el.classList.remove("invalid"));
}

function errorText(err) {
  return err?.message || err?.error_description || String(err);
}

function showFailure(err) {
  els.resetError.textContent = errorText(err);
  toast(errorText(err));
}

function showCodeStep() {
  recoveryLink = false;
  step = 2;
  els.codeField.hidden = false;
  els.passwordField.hidden = false;
  els.confirmField.hidden = false;
  els.resendWrap.hidden = false;
  els.email.disabled = true;
  els.title.textContent = "Check your email";
  els.subtitle.textContent = "Enter the 8-digit code we sent to " + pendingEmail;
  els.submitLabel.textContent = "Set new password";
  els.code.focus();
}

/* A gentle resend cooldown keeps people from firing off duplicate codes
   and makes it obvious when a new one can be requested. */
let resendTimer = null;
function startResendCooldown(seconds = 30) {
  clearInterval(resendTimer);
  let left = seconds;
  const paint = () => {
    if (left <= 0) {
      clearInterval(resendTimer);
      resendTimer = null;
      els.resendBtn.disabled = false;
      els.resendBtn.textContent = "Resend code";
      return;
    }
    els.resendBtn.disabled = true;
    els.resendBtn.textContent = `Resend in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    left -= 1;
  };
  paint();
  resendTimer = setInterval(paint, 1000);
}

/* Fallback for the default "click this link" Recovery email. The link signs
   the user in with a recovery session, so only a new password is needed. */
function showLinkPasswordStep() {
  recoveryLink = true;
  step = 2;
  els.emailField.hidden = true;
  els.codeField.hidden = true;
  els.passwordField.hidden = false;
  els.confirmField.hidden = false;
  els.resendWrap.hidden = true;
  els.title.textContent = "Choose a new password";
  els.subtitle.textContent = "You're verified. Set a new password for your account.";
  els.submitLabel.textContent = "Set new password";
  els.password.focus();
}

function showSuccess() {
  els.wrap.hidden = true;
  els.success.hidden = false;
}

async function requestCode() {
  const email = els.email.value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    setError(els.email, els.emailError, "Enter a valid email address.");
    return;
  }

  els.submit.disabled = true;
  els.submitLabel.textContent = "Sending code…";
  try {
    await window.SHIVANSHAI_DB?.ready?.();
    await window.SHIVANSHAI_DB.sendPasswordReset(email);
    pendingEmail = email;
    showCodeStep();
    startResendCooldown();
    toast("Code sent — check your inbox");
  } catch (err) {
    showFailure(err);
  } finally {
    els.submit.disabled = false;
    if (step === 1) els.submitLabel.textContent = "Send reset code";
  }
}

async function submitNewPassword() {
  const code = els.code.value.trim();
  const password = els.password.value;
  const confirm = els.confirm.value;

  if (!recoveryLink && !/^\d{8}$/.test(code)) {
    setError(els.code, els.codeError, "Enter the 8-digit code from your email.");
    return;
  }
  if (password.length < 8) {
    setError(els.password, els.passwordError, "Use at least 8 characters.");
    return;
  }
  if (password !== confirm) {
    setError(els.confirm, els.confirmError, "Passwords do not match.");
    return;
  }

  els.submit.disabled = true;
  els.submitLabel.textContent = "Updating…";
  try {
    await window.SHIVANSHAI_DB?.ready?.();
    if (!recoveryLink) {
      await window.SHIVANSHAI_DB.verifyPasswordResetCode(pendingEmail, code);
    }
    await window.SHIVANSHAI_DB.setNewPassword(password);
    try { await window.SHIVANSHAI_DB.signOut(); } catch { /* ignore */ }
    showSuccess();
    toast("Password updated successfully");
  } catch (err) {
    showFailure(err);
  } finally {
    els.submit.disabled = false;
    els.submitLabel.textContent = "Set new password";
  }
}

els.form.addEventListener("submit", (e) => {
  e.preventDefault();
  clearErrors();
  if (step === 1) requestCode();
  else submitNewPassword();
});

els.resendBtn.addEventListener("click", async () => {
  if (els.resendBtn.disabled) return;
  els.resendBtn.disabled = true;
  try {
    await window.SHIVANSHAI_DB?.ready?.();
    await window.SHIVANSHAI_DB.sendPasswordReset(pendingEmail);
    toast("A new code is on its way");
    startResendCooldown();
  } catch (err) {
    showFailure(err);
    els.resendBtn.disabled = false;
  }
});

els.code.addEventListener("input", () => {
  els.code.value = els.code.value.replace(/\D/g, "").slice(0, 8);
  if (els.code.value.length === 8) els.password.focus();
});

els.passwordToggle.addEventListener("click", () => {
  const showing = els.password.type === "password";
  els.password.type = showing ? "text" : "password";
  els.confirm.type = showing ? "text" : "password";
  els.passwordToggle.classList.toggle("showing", showing);
  els.passwordToggle.setAttribute("aria-label", showing ? "Hide password" : "Show password");
});

(function initRecoveryLink() {
  const db = window.SHIVANSHAI_DB;
  db?.onAuthStateChange?.((event) => {
    if (event === "PASSWORD_RECOVERY") showLinkPasswordStep();
  });

  if (!recoveryLinkAtLoad) return;
  (async () => {
    await db?.ready?.();
    if (db?.isSignedIn()) showLinkPasswordStep();
    else toast("That reset link is invalid or expired. Request a new code.");
  })();
})();

(function initTheme() {
  const prefs = window.SHIVANSHAI_PREFS;
  const saved = prefs?.getTheme();
  if (saved) prefs.applyTheme(saved);
  else document.documentElement.dataset.theme = "dark";

  $("mobileThemeBtn").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    if (prefs) prefs.setTheme(next);
    else {
      document.documentElement.dataset.theme = next;
      localStorage.setItem("shivanshai.theme", next);
    }
  });

  prefs?.syncFromAccount();
})();

(function initResetEntry() {
  const params = new URLSearchParams(window.location.search);
  const email = params.get("email") || "";
  if (email) els.email.value = email;

  // Carry a safe relative page through reset so sign-in still lands there.
  const next = params.get("next") || "";
  const safeNext = /^[a-zA-Z0-9-]+\.html$/.test(next)
    ? next
    : /^([a-zA-Z0-9-]+\.html)\?([a-zA-Z0-9=&%_.-]+)$/.test(next) &&
        /(?:^|&)view=admin(?:&|$)/.test(next.split("?")[1] || "") &&
        next.startsWith("app.html?")
      ? "app.html?view=admin"
      : "";
  if (safeNext) {
    document.querySelectorAll('a[href="signup.html?mode=login"]').forEach((link) => {
      link.href = `signup.html?mode=login&next=${encodeURIComponent(safeNext)}`;
    });
  }

  if (window.matchMedia("(pointer: fine)").matches) {
    (email ? els.submit : els.email).focus();
  }
})();
