/* =========================================================
   ShivanshAI — password reset with a 6-digit emailed code
   Step 1: email -> Supabase sends a Recovery OTP
   Step 2: code + new password -> verify, then update password
   ========================================================= */

const $ = (id) => document.getElementById(id);

const els = {
  form: $("resetForm"),
  wrap: $("resetFormWrap"),
  success: $("resetSuccess"),
  email: $("resetEmail"),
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
  step = 2;
  els.codeField.hidden = false;
  els.passwordField.hidden = false;
  els.confirmField.hidden = false;
  els.resendWrap.hidden = false;
  els.email.disabled = true;
  els.title.textContent = "Check your email";
  els.subtitle.textContent = "Enter the 6-digit code we sent to " + pendingEmail;
  els.submitLabel.textContent = "Set new password";
  els.code.focus();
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

  if (!/^\d{6}$/.test(code)) {
    setError(els.code, els.codeError, "Enter the 6-digit code from your email.");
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
    await window.SHIVANSHAI_DB.verifyPasswordResetCode(pendingEmail, code);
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
  els.resendBtn.disabled = true;
  try {
    await window.SHIVANSHAI_DB?.ready?.();
    await window.SHIVANSHAI_DB.sendPasswordReset(pendingEmail);
    toast("A new code is on its way");
  } catch (err) {
    showFailure(err);
  } finally {
    els.resendBtn.disabled = false;
  }
});

els.code.addEventListener("input", () => {
  els.code.value = els.code.value.replace(/\D/g, "").slice(0, 6);
});

els.passwordToggle.addEventListener("click", () => {
  const showing = els.password.type === "password";
  els.password.type = showing ? "text" : "password";
  els.confirm.type = showing ? "text" : "password";
  els.passwordToggle.classList.toggle("showing", showing);
  els.passwordToggle.setAttribute("aria-label", showing ? "Hide password" : "Show password");
});

(function initTheme() {
  const saved = localStorage.getItem("shivanshai.theme");
  if (saved === "dark" || saved === "light") document.documentElement.dataset.theme = saved;
  else if (window.matchMedia("(prefers-color-scheme: dark)").matches) document.documentElement.dataset.theme = "dark";

  $("mobileThemeBtn").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("shivanshai.theme", next);
  });
})();
