/* =========================================================
   ShivanshAI — ban notice

   Verifies the signed-in account with /api/ban-status.
   Banned accounts stay here; everyone else is returned to
   the app. The page re-checks so a revoked or expired ban
   restores access automatically.
   ========================================================= */

const $ = (id) => document.getElementById(id);

const view = {
  lead: $("bannedLead"),
  status: $("bannedStatus"),
  reasonRow: $("bannedReasonRow"),
  reason: $("bannedReason"),
  untilRow: $("bannedUntilRow"),
  until: $("bannedUntil"),
  note: $("bannedNote"),
  signOut: $("bannedSignOut"),
  appeal: $("bannedAppeal"),
  appealField: $("bannedAppealField"),
  appealNote: $("bannedAppealNote"),
  appealBtn: $("bannedAppealBtn"),
  appealDone: $("bannedAppealDone"),
  appealError: $("bannedAppealError"),
  evidenceRow: $("bannedEvidenceRow"),
  evidence: $("bannedEvidence"),
};

const state = {
  expiresAt: null,
  checking: false,
  lastCheck: 0,
  expiredHandled: false,
  signedIn: true,
  formReady: false,
  appealStatusLoaded: false,
  appealSending: false,
};

function projectRef() {
  const cfg = window.SHIVANSHAI_DB_CONFIG || {};
  const match = String(cfg.projectUrl || "").match(/https:\/\/([^.]+)\.supabase\.co/i);
  return match ? match[1] : "";
}

function authStorageKeys() {
  const ref = projectRef();
  const base = ref ? `sb-${ref}-auth-token` : "";
  const keys = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (base && (key === base || key.startsWith(`${base}.`))) keys.push(key);
      else if (!base && key.startsWith("sb-") && key.includes("-auth-token")) keys.push(key);
    }
  } catch {
    return [];
  }
  return keys.sort();
}

async function readAccessToken() {
  try {
    const token = await window.SHIVANSHAI_DB?.getAccessToken?.();
    if (token) return token;
  } catch { /* fall through to storage */ }

  const keys = authStorageKeys();
  if (!keys.length) return "";
  try {
    const raw = keys.map((key) => localStorage.getItem(key) || "").join("");
    if (!raw) return "";
    const parsed = JSON.parse(raw);
    return (
      parsed?.access_token ||
      parsed?.currentSession?.access_token ||
      parsed?.session?.access_token ||
      ""
    );
  } catch {
    return "";
  }
}

function fmtDate(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function humanLeft(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return "less than a minute";
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) {
    const rest = minutes % 60;
    return `${hours} hour${hours === 1 ? "" : "s"}${rest ? ` ${rest} min` : ""}`;
  }
  const days = Math.ceil(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

function updateCountdown() {
  if (!state.expiresAt) return;
  const left = new Date(state.expiresAt).getTime() - Date.now();
  if (left <= 0) {
    view.status.textContent = "Expired — restoring access…";
    if (!state.expiredHandled) {
      state.expiredHandled = true;
      setTimeout(() => check(true), 800);
    }
    return;
  }
  view.until.textContent = `${fmtDate(state.expiresAt)} · ${humanLeft(left)} left`;
}

function deviceId() {
  return window.SHIVANSHAI_PREFS?.deviceId || "";
}

function renderBan(data) {
  const reason = String(data.reason || "").trim();
  view.reasonRow.hidden = !reason;
  view.reason.textContent = reason;

  state.expiresAt = data.expiresAt || null;
  state.expiredHandled = false;

  const isGuest = data.scope === "ip";
  const isDevice = data.scope === "device";
  view.lead.textContent = isDevice
    ? "This browser has been suspended by its Moderation team."
    : isGuest
      ? "Access from this network has been suspended by its Moderation team."
      : "Access to ShivanshAI has been suspended by its Moderation team.";

  if (data.permanent || !state.expiresAt) {
    view.status.textContent = "Permanent ban";
    view.untilRow.hidden = true;
    view.note.textContent =
      "This ban does not expire on its own. The moderation team can revoke it at any time; this page checks automatically.";
  } else {
    view.status.textContent = "Temporary ban";
    view.untilRow.hidden = false;
    updateCountdown();
    view.note.textContent =
      "This page checks automatically. If the ban is revoked or expires, you'll be taken back to the app.";
  }
  view.note.classList.remove("error");
  syncAppealForm(data);
}

/* The review form is shown only for automatic moderation bans. It
   is filled once so the 2-second status check never wipes a draft. */
function syncAppealForm(data) {
  if (state.formReady) return;
  state.formReady = true;

  const isAuto = data.bannedBy === "auto-moderation";
  view.appeal.hidden = !isAuto;
  if (!isAuto) return;

  const evidence = String(data.evidence || "").trim();
  view.evidenceRow.hidden = !evidence;
  view.evidence.textContent = evidence;
}

function showAppealDone(text) {
  view.appealDone.textContent = text;
  view.appealDone.hidden = false;
  view.appealField.hidden = true;
  view.appealBtn.hidden = true;
  view.appealNote.disabled = true;
  view.appealError.textContent = "";
}

function setAppealUnavailable() {
  if (view.appealBtn.hidden) return;
  view.appealError.textContent =
    "Human review isn't available right now. You can try sending again in a moment.";
}

async function loadAppealStatus() {
  if (view.appeal.hidden) return;
  const token = await readAccessToken();
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;

  try {
    const response = await fetch("/api/appeal", {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "status", deviceId: deviceId() }),
      cache: "no-store",
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      setAppealUnavailable();
      return;
    }
    if (!data.canAppeal) {
      view.appeal.hidden = true;
      return;
    }
    if (data.appeal?.status === "open") {
      showAppealDone(
        "Your request is already with the owner for review. If they lift the ban, this page returns you to the app automatically."
      );
    } else if (data.appeal?.status === "denied") {
      showAppealDone(
        "The owner reviewed this ban and kept it. If you think something new should be considered, contact privacy@shivanshai.app."
      );
    }
  } catch {
    setAppealUnavailable();
  }
}

async function submitAppeal() {
  if (state.appealSending || view.appealBtn.hidden) return;
  state.appealSending = true;
  view.appealError.textContent = "";
  view.appealBtn.disabled = true;
  view.appealBtn.textContent = "Sending…";

  const token = await readAccessToken();
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;

  try {
    const response = await fetch("/api/appeal", {
      method: "POST",
      headers,
      body: JSON.stringify({
        message: view.appealNote.value.trim(),
        deviceId: deviceId(),
      }),
      cache: "no-store",
    });
    const data = await response.json().catch(() => null);

    if (!response.ok || !data?.ok) {
      if (data?.code === "manual_ban") {
        view.appeal.hidden = true;
        return;
      }
      if (data?.code === "not_banned") {
        check(true);
        return;
      }
      throw new Error(data?.error || "Could not send the request. Try again.");
    }

    if (data.alreadyOpen) {
      showAppealDone(
        "Your request is already with the owner for review. If they lift the ban, this page returns you to the app automatically."
      );
    } else if (data.alreadyReviewed) {
      showAppealDone(
        "The owner already reviewed this ban and kept it. If you think something new should be considered, contact privacy@shivanshai.app."
      );
    } else {
      showAppealDone(
        "Sent. The owner will review this ban. If they lift it, this page returns you to the app automatically."
      );
    }
  } catch (err) {
    view.appealError.textContent =
      err?.message || "Could not send the request. Try again.";
    view.appealBtn.disabled = false;
    view.appealBtn.textContent = "Send for review";
  } finally {
    state.appealSending = false;
  }
}

function redirectToSignIn() {
  window.location.replace("signup.html?mode=login&next=app.html");
}

function showRetryError() {
  view.note.textContent =
    "We couldn't verify your account status right now. Check your connection — this page retries automatically.";
  view.note.classList.add("error");
}

async function check(force = false) {
  if (state.checking) return;
  const now = Date.now();
  if (!force && now - state.lastCheck < 1_500) return;
  state.lastCheck = now;

  state.checking = true;

  const token = await readAccessToken();

  try {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;

    const response = await fetch("/api/ban-status", {
      method: "POST",
      headers,
      body: JSON.stringify({ deviceId: deviceId() }),
      cache: "no-store",
    });

    if (response.status === 401) {
      redirectToSignIn();
      return;
    }
    if (!response.ok) {
      showRetryError();
      return;
    }

    const data = await response.json().catch(() => null);
    if (!data) {
      showRetryError();
      return;
    }

    state.signedIn = Boolean(data.signedIn);
    // A guest IP ban has no account to sign out of.
    view.signOut.hidden = !state.signedIn;

    if (!data.banned) {
      window.location.replace(state.signedIn ? "app.html" : "index.html");
      return;
    }
    renderBan(data);
    if (!state.appealStatusLoaded) {
      state.appealStatusLoaded = true;
      loadAppealStatus();
    }
  } catch {
    showRetryError();
  } finally {
    state.checking = false;
  }
}

function signOut() {
  try { window.SHIVANSHAI_DB?.signOut?.(); } catch { /* ignore */ }
  try {
    for (const key of authStorageKeys()) localStorage.removeItem(key);
    localStorage.removeItem("shivanshai.session.v1");
  } catch { /* ignore */ }
  window.location.replace("signup.html?mode=login");
}

view.signOut.addEventListener("click", signOut);
view.appealBtn.addEventListener("click", submitAppeal);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") check(true);
});
window.addEventListener("focus", () => check(true));

setInterval(() => {
  if (state.expiresAt) updateCountdown();
}, 1_000);
// Check often so a revoked or expired ban returns to the app almost
// instantly instead of waiting for a long poll.
setInterval(() => check(false), 2_000);

check(true);
