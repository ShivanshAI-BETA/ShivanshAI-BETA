/* =========================================================
   ShivanshAI — owner console UI

   This file only draws the panel. Every read and write goes
   through /api/admin, which verifies the signed-in owner on the
   server. Hiding or editing this file grants nothing.
   ========================================================= */

const $ = (id) => document.getElementById(id);

const cfg = window.SHIVANSHAI_DB_CONFIG || {};
const configured = Boolean(
  cfg.projectUrl &&
    cfg.anonKey &&
    !String(cfg.anonKey).includes("PASTE_") &&
    window.supabase?.createClient
);

const client = configured
  ? window.supabase.createClient(cfg.projectUrl, cfg.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

const state = {
  users: [],
  guests: [],
  appeals: [],
  appealsReady: true,
  openAppeals: 0,
  view: "users",
  search: "",
  selectedId: null,
  selectedType: null,
  detailRequest: 0,
  passwordUser: null,
  passwordValue: "",
  banTarget: null,
  revokeTarget: null,
  deleteUser: null,
  impersonationLink: "",
};

/* ------------------------- tiny DOM helpers ------------------------- */
function el(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function button(label, className, onClick) {
  const node = el("button", className, label);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function initials(value) {
  const text = String(value || "?").trim();
  return text ? text.charAt(0).toUpperCase() : "?";
}

function fmtDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function shortId(id) {
  return String(id || "").slice(0, 8);
}

function toast(message) {
  const node = $("adminToast");
  if (!node) return;
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => node.classList.remove("show"), 3200);
}

function show(name) {
  const names = ["loading", "denied", "setup", "dashboard"];
  names.forEach((key) => {
    const node = $(`admin${key.charAt(0).toUpperCase()}${key.slice(1)}`);
    if (node) node.hidden = key !== name;
  });
  $("adminSignOut").hidden = name !== "dashboard";
}

/* The console uses the owner's existing session. There is no separate
   sign-in screen: if the session is missing or expired, drop the stale
   local session and go straight to the site sign-in, then come back. */
let signInRedirecting = false;
function goToSignIn() {
  if (signInRedirecting) return;
  signInRedirecting = true;
  try {
    localStorage.removeItem("shivanshai.session.v1");
    Object.keys(localStorage).forEach((key) => {
      if (key.startsWith("sb-")) localStorage.removeItem(key);
    });
  } catch { /* ignore storage errors */ }
  window.location.replace("signup.html?mode=login&next=admin.html");
}

function setSetup(title, text, eyebrow = "Setup needed") {
  $("adminSetupEyebrow").textContent = eyebrow;
  $("adminSetupTitle").textContent = title;
  $("adminSetupText").textContent = text;
  show("setup");
}

/* ------------------------- API ------------------------- */
async function token(forceRefresh = false) {
  if (!client) return "";
  if (forceRefresh) {
    try {
      await client.auth.refreshSession();
    } catch { /* fall through to the stored session */ }
  }
  const { data } = await client.auth.getSession();
  return data?.session?.access_token || "";
}

async function postAdmin(action, payload = {}, forceRefresh = false) {
  const accessToken = await token(forceRefresh);
  if (!accessToken) {
    throw Object.assign(new Error("Sign in as the owner account to continue."), { status: 401 });
  }
  const res = await fetch("/api/admin", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ action, ...payload }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data.error || `Request failed (${res.status}).`), {
      status: res.status,
    });
  }
  return data;
}

async function api(action, payload = {}) {
  try {
    return await postAdmin(action, payload);
  } catch (err) {
    if (err.status !== 401) throw err;
    return postAdmin(action, payload, true);
  }
}

async function handleError(err, quiet = false) {
  const message = err?.message || "The console could not load. Try again.";
  if (err?.status === 401) {
    goToSignIn();
    return;
  }
  if (err?.status === 403) {
    const { data } = await client.auth.getSession().catch(() => ({ data: {} }));
    const email = data?.session?.user?.email || "";
    $("adminDeniedText").textContent = email
      ? `${email} is not the owner account. Sign out and use the authorized account.`
      : "Sign out and use the authorized account.";
    show("denied");
    return;
  }
  if (err?.status === 503) {
    setSetup("Admin backend isn't connected", message, "Setup needed");
    return;
  }
  if (quiet) {
    toast(message);
    return;
  }
  setSetup("The console couldn't load", message, "Connection problem");
}

/* ------------------------- overview ------------------------- */
function renderStats(stats) {
  const set = (id, value) => {
    const node = $(id);
    if (node) node.textContent = Number(value || 0).toLocaleString();
  };
  set("statAccounts", stats?.accounts);
  set("statChats", stats?.chats);
  set("statMessages", stats?.messages);
  set("statGuests", stats?.guests);
  set("statBanned", stats?.banned);
}

/* The visible notification for ban appeals: a header count on the
   Tickets tab plus a banner above the data. */
function renderTicketNotifications() {
  const open = state.appeals.filter((appeal) => appeal.status === "open");
  state.openAppeals = open.length;

  const count = $("adminTicketCount");
  if (count) {
    count.textContent = open.length ? String(open.length) : "";
    count.hidden = open.length === 0;
  }

  const banner = $("adminAppealBanner");
  if (banner) banner.hidden = open.length === 0;
  if (!open.length) return;

  const latest = open[0];
  const who = latest.email || (latest.ip ? `IP ${latest.ip}` : "A banned user");
  $("adminAppealTitle").textContent = `${open.length} AI ban ${
    open.length === 1 ? "ticket needs" : "tickets need"
  } review`;
  $("adminAppealText").textContent = latest.evidence
    ? `${who} · flagged message saved for review`
    : `${who} · no flagged message was stored`;
}

async function loadOverview({ quiet = false } = {}) {
  if (!quiet) show("loading");
  const refresh = $("adminRefresh");
  if (quiet) {
    refresh.disabled = true;
    $("adminRefreshLabel").textContent = "Refreshing…";
  }
  try {
    const data = await api("overview");
    state.users = Array.isArray(data.users) ? data.users : [];
    state.guests = Array.isArray(data.guests) ? data.guests : [];
    state.appeals = Array.isArray(data.appeals) ? data.appeals : [];
    state.appealsReady = data.appealsReady !== false;
    renderStats(data.stats);
    renderTicketNotifications();
    if (data.admin) {
      $("adminSub").textContent = `Signed in as ${data.admin}. Use this console only for support, safety, and maintenance.`;
    }
    const backup = sessionStorage.getItem("shivanshai.admin.backup");
    $("adminRestoreBanner").hidden = !backup;
    show("dashboard");
    renderList();
  } catch (err) {
    await handleError(err, quiet);
  } finally {
    if (quiet) {
      refresh.disabled = false;
      $("adminRefreshLabel").textContent = "Refresh";
    }
  }
}

/* ------------------------- list ------------------------- */
function matches(value, query) {
  return String(value || "").toLowerCase().includes(query);
}

function userMatches(user, query) {
  return (
    matches(user.email, query) ||
    matches(user.name, query) ||
    matches(user.id, query) ||
    matches(user.provider, query)
  );
}

function guestMatches(guest, query) {
  return (
    matches(guest.device_id, query) ||
    matches(guest.ip, query) ||
    matches(guest.user_agent, query)
  );
}

function markActiveRow() {
  document.querySelectorAll(".admin-list-row").forEach((row) => {
    const active =
      row.dataset.id === state.selectedId && row.dataset.type === state.selectedType;
    row.classList.toggle("active", active);
    row.setAttribute("aria-current", active ? "true" : "false");
  });
}

function appealMatches(appeal, query) {
  return (
    matches(appeal.email, query) ||
    matches(appeal.ip, query) ||
    matches(appeal.device_id, query) ||
    matches(appeal.evidence, query) ||
    matches(appeal.message, query) ||
    matches(appeal.ban_reason, query) ||
    matches(appeal.status, query)
  );
}

function ticketRow(appeal) {
  const status = String(appeal.status || "open");
  const row = el("button", "admin-list-row");
  row.type = "button";
  row.dataset.id = appeal.id;
  row.dataset.type = "appeal";

  const mark = status === "open" ? "!" : status === "accepted" ? "✓" : "—";
  const avatar = el("span", "admin-avatar", mark);
  const copy = el("span", "admin-list-copy");
  copy.append(
    el(
      "strong",
      "",
      appeal.email ||
        (appeal.ip
          ? `IP ${appeal.ip}`
          : appeal.device_id
            ? `Device ${shortId(appeal.device_id)}`
            : "Ban appeal")
    )
  );
  const summary = String(appeal.evidence || appeal.message || "")
    .replace(/\s+/g, " ")
    .trim();
  copy.append(el("span", "", summary ? summary.slice(0, 90) : "No message saved"));

  const side = el("span", "admin-list-side");
  side.append(
    el(
      "span",
      `admin-badge ${status === "open" ? "danger" : ""}`,
      status === "open" ? "Open" : status === "accepted" ? "Lifted" : "Kept"
    )
  );
  side.append(el("small", "", fmtDate(appeal.created_at)));

  row.append(avatar, copy, side);
  row.addEventListener("click", () => selectAppeal(appeal));
  return row;
}

function renderList() {
  const list = $("adminList");
  list.textContent = "";
  const query = state.search.trim().toLowerCase();
  const isTickets = state.view === "tickets";
  const isUsers = state.view === "users";

  const rows = isTickets
    ? state.appeals.filter((appeal) => !query || appealMatches(appeal, query))
    : isUsers
      ? state.users.filter((user) => !query || userMatches(user, query))
      : state.guests.filter((guest) => !query || guestMatches(guest, query));

  $("adminListLabel").textContent = isTickets
    ? "Tickets"
    : isUsers
      ? "Accounts"
      : "Guests";
  $("adminListCount").textContent = rows.length.toLocaleString();

  const empty = $("adminListEmpty");
  if (isTickets && !state.appealsReady) {
    empty.textContent =
      "Tickets aren't set up yet. Run supabase-appeals.sql in Supabase, then refresh.";
    empty.hidden = false;
  } else {
    empty.textContent = isTickets
      ? "No tickets match this search."
      : isUsers
        ? "No accounts match this search."
        : "No guests match this search.";
    empty.hidden = rows.length > 0;
  }

  if (isTickets) {
    rows.forEach((appeal) => list.append(ticketRow(appeal)));
    markActiveRow();
    return;
  }

  rows.forEach((item) => {
    const row = el("button", "admin-list-row");
    row.type = "button";
    row.dataset.id = item.id;
    row.dataset.type = isUsers ? "user" : "guest";

    const avatar = el("span", "admin-avatar", initials(isUsers ? item.name || item.email : "G"));
    const copy = el("span", "admin-list-copy");
    const side = el("span", "admin-list-side");

    if (isUsers) {
      copy.append(el("strong", "", item.name || item.email || "Unnamed account"));
      copy.append(el("span", "", item.email || "No email"));
      const provider = item.provider === "google" ? "Gmail" : item.provider || "Email";
      if (item.ban?.active) side.append(el("span", "admin-badge danger", "Banned"));
      side.append(el("span", "admin-badge", provider));
      side.append(el("small", "", `${(item.chats || []).length} chats`));
    } else {
      copy.append(el("strong", "", `Guest ${shortId(item.device_id)}`));
      copy.append(el("span", "", item.ip ? `IP ${item.ip}` : "No IP recorded"));
      if (item.ban?.active) side.append(el("span", "admin-badge danger", "Banned"));
      side.append(el("span", "admin-badge", "Guest"));
      side.append(el("small", "", `${Number(item.chat_count || 0)} chats`));
    }

    row.append(avatar, copy, side);
    row.addEventListener("click", () => {
      if (isUsers) selectUser(item);
      else selectGuest(item);
    });
    list.append(row);
  });

  markActiveRow();
}

/* ------------------------- detail helpers ------------------------- */
function detailShell() {
  const detail = $("adminDetail");
  detail.textContent = "";
  return detail;
}

function detailLoading(label) {
  const detail = detailShell();
  const wrap = el("div", "admin-detail-empty");
  wrap.append(el("span", "admin-detail-mark"));
  wrap.append(el("h2", "", "Loading…"));
  wrap.append(el("p", "", label));
  detail.append(wrap);
}

function metaLine(pairs) {
  const meta = el("div", "admin-detail-meta");
  pairs.forEach(([label, value]) => {
    const item = el("span");
    item.append(el("strong", "", `${label}: `));
    item.append(document.createTextNode(value || "—"));
    meta.append(item);
  });
  return meta;
}

function chatBlock(chat) {
  const block = el("div", "admin-chat");
  const head = el("div", "admin-chat-head");
  head.append(el("strong", "", chat.title || "Untitled conversation"));
  head.append(el("span", "", fmtDate(chat.updated_at)));

  const messages = Array.isArray(chat.messages) ? chat.messages : [];
  const sub = el("p", "admin-chat-sub", `${chat.model || "ShivanshAI-1.1"} · ${messages.length} messages`);
  block.append(head, sub);

  if (!messages.length) {
    block.append(el("p", "admin-chat-empty", "No messages in this conversation."));
    return block;
  }

  messages.forEach((message) => {
    const row = el("div", "admin-msg");
    const label = message.role === "user" ? "User" : "Assistant";
    row.append(el("span", "admin-msg-role", label));
    row.append(el("p", "admin-msg-text", message.content || ""));
    block.append(row);
  });

  return block;
}

function emptyChats(message) {
  return el("p", "admin-chat-empty", message);
}

function selectUser(user) {
  state.selectedType = "user";
  state.selectedId = user.id;
  markActiveRow();
  const requestId = ++state.detailRequest;
  detailLoading(`Opening ${user.email || "this account"}…`);

  api("user_detail", { userId: user.id })
    .then((data) => {
      if (requestId !== state.detailRequest) return;
      renderUserDetail(
        data.user || user,
        Array.isArray(data.chats) ? data.chats : [],
        data.ban || null,
        Array.isArray(data.devices) ? data.devices : []
      );
    })
    .catch((err) => {
      if (requestId !== state.detailRequest) return;
      const detail = detailShell();
      const wrap = el("div", "admin-detail-empty");
      wrap.append(el("h2", "", "Couldn't open this account"));
      wrap.append(el("p", "", err.message || "Try refreshing the console."));
      detail.append(wrap);
    });
}

function renderUserDetail(user, chats, ban, devices = []) {
  const detail = detailShell();
  const head = el("div", "admin-detail-head");

  const identity = el("div", "admin-detail-id");
  identity.append(el("span", "admin-avatar", initials(user.name || user.email)));
  const copy = el("div");
  copy.append(el("h2", "", user.name || user.email || "Unnamed account"));
  copy.append(el("p", "", user.email || "No email on file"));
  identity.append(copy);

  const isOwner =
    String(user.email || "").trim().toLowerCase() === "shivanshprint11@gmail.com";
  const actions = el("div", "admin-detail-actions");
  actions.append(button("Sign in as user", "admin-small-btn primary", () => signInAs(user)));
  actions.append(button("Set password", "admin-small-btn", () => openPassword(user)));
  if (!isOwner) {
    actions.append(
      ban?.active
        ? button("Revoke ban", "admin-small-btn", () =>
            openRevoke({ type: "user", user, label: user.email || user.name || "This account" })
          )
        : button("Ban account", "admin-small-btn danger", () =>
            openBan({ type: "user", user, label: user.email || user.name || "This account" })
          )
    );
  }
  actions.append(button("Delete", "admin-small-btn danger", () => openDelete(user)));
  head.append(identity, actions);

  const provider = user.provider === "google" ? "Google" : user.provider || "Email";
  const meta = metaLine([
    ["Provider", provider],
    ["Joined", fmtDate(user.created_at)],
    ["Last sign-in", fmtDate(user.last_sign_in_at)],
    ["User ID", user.id],
  ]);

  const note = el(
    "p",
    "admin-detail-note",
    "Passwords are stored by Supabase as one-way hashes and cannot be viewed. Use “Set password” to replace one. Every action here is checked again on the server."
  );

  const body = el("div", "admin-detail-body");
  if (!chats.length) {
    body.append(emptyChats("This account has no saved chats."));
  } else {
    chats.forEach((chat) => body.append(chatBlock(chat)));
  }

  const parts = [head];
  if (ban?.active) {
    const status = el("div", "admin-ban-note");
    status.append(el("strong", "", "Banned"));
    status.append(
      el("span", "", ban.reason ? `Reason: ${ban.reason}` : "No reason given")
    );
    status.append(
      el("span", "", ban.permanent ? "Permanent ban" : `Ends ${fmtDate(ban.expiresAt)}`)
    );
    if (ban.bannedBy) status.append(el("span", "", `By ${ban.bannedBy}`));
    parts.push(status);
  }
  parts.push(meta, note);
  if (devices.length) parts.push(devicesSection(devices));
  parts.push(body);

  detail.append(...parts);
}

/* Browsers and IPs this account has used. Each row can be banned on its
   own so signing out and continuing as a guest is still blocked. */
function devicesSection(devices) {
  const section = el("div", "admin-device-section");
  section.append(el("h3", "admin-device-title", "Devices & IPs"));
  const list = el("div", "admin-device-list");

  devices.forEach((device) => {
    const row = el("div", "admin-device-row");
    const info = el("div", "admin-device-info");
    info.append(
      el("strong", "", device.ip ? `IP ${device.ip}` : "No IP recorded")
    );
    info.append(
      el(
        "span",
        "",
        `Device ${shortId(device.device_id)} · Last seen ${fmtDate(
          device.last_seen
        )}`
      )
    );
    if (device.user_agent) {
      info.append(el("span", "admin-device-agent", device.user_agent));
    }
    if (device.ban?.active) {
      info.append(
        el(
          "span",
          "admin-device-banned",
          device.ban.permanent
            ? "Device banned permanently"
            : `Device banned until ${fmtDate(device.ban.expiresAt)}`
        )
      );
    }

    const actions = el("div", "admin-device-actions");
    actions.append(
      button("Copy ID", "admin-small-btn", () =>
        copyText(device.device_id, "Device id copied")
      )
    );
    const target = {
      type: "device",
      deviceId: device.device_id,
      label: `Device ${shortId(device.device_id)}${
        device.ip ? ` · ${device.ip}` : ""
      }`,
    };
    actions.append(
      device.ban?.active
        ? button("Revoke device ban", "admin-small-btn", () =>
            openRevoke(target)
          )
        : button("Ban device", "admin-small-btn danger", () => openBan(target))
    );
    row.append(info, actions);
    list.append(row);
  });

  section.append(list);
  return section;
}

function selectGuest(guest) {
  state.selectedType = "guest";
  state.selectedId = guest.id;
  markActiveRow();
  const requestId = ++state.detailRequest;
  detailLoading(`Opening guest ${shortId(guest.device_id)}…`);

  api("guest_detail", { guestId: guest.id })
    .then((data) => {
      if (requestId !== state.detailRequest) return;
      renderGuestDetail(
        data.guest || guest,
        Array.isArray(data.chats) ? data.chats : [],
        data.ban || null,
        data.deviceBan || null
      );
    })
    .catch((err) => {
      if (requestId !== state.detailRequest) return;
      const detail = detailShell();
      const wrap = el("div", "admin-detail-empty");
      wrap.append(el("h2", "", "Couldn't open this guest"));
      wrap.append(el("p", "", err.message || "Try refreshing the console."));
      detail.append(wrap);
    });
}

function renderGuestDetail(guest, chats, ban, deviceBan = null) {
  const detail = detailShell();
  const head = el("div", "admin-detail-head");

  const identity = el("div", "admin-detail-id");
  identity.append(el("span", "admin-avatar", "G"));
  const copy = el("div");
  copy.append(el("h2", "", `Guest ${shortId(guest.device_id)}`));
  copy.append(el("p", "", guest.device_id || "No device id"));
  identity.append(copy);

  const actions = el("div", "admin-detail-actions");
  actions.append(
    button("Copy device ID", "admin-small-btn", () => copyText(guest.device_id, "Device id copied"))
  );
  if (guest.ip) {
    actions.append(button("Copy IP", "admin-small-btn", () => copyText(guest.ip, "IP copied")));
  }
  if (guest.device_id) {
    actions.append(
      button("Open guest chats", "admin-small-btn primary", () => signInAsGuest(guest))
    );
    const devTarget = {
      type: "device",
      id: guest.device_id,
      ip: guest.ip || "",
      label: `Guest device ${shortId(guest.device_id)}`,
      backTo: { type: "guest", id: guest.id, requestId: 0 },
    };
    actions.append(
      deviceBan?.active
        ? button("Revoke device ban", "admin-small-btn", () => openRevoke(devTarget))
        : button("Ban device", "admin-small-btn danger", () => openBan(devTarget))
    );
  }
  head.append(identity, actions);

  const meta = metaLine([
    ["IP", guest.ip || "—"],
    ["First seen", fmtDate(guest.first_seen)],
    ["Last seen", fmtDate(guest.last_seen)],
    ["Chats", String(Number(guest.chat_count || 0))],
    ["Device", guest.device_id || "—"],
  ]);

  const note = el(
    "p",
    "admin-detail-note",
    "Guest chats are saved with the request IP and a random device id. They are not linked to an account. Use \"Open guest chats\" to view the full guest session in a new tab. Device bans block that browser/device; IP bans (legacy/manual) block a network."
  );

  const parts = [head];
  if (deviceBan?.active) {
    const status = el("div", "admin-ban-note");
    status.append(el("strong", "", "Device banned"));
    status.append(el("span", "", deviceBan.reason ? `Reason: ${deviceBan.reason}` : "No reason given"));
    status.append(el("span", "", deviceBan.permanent ? "Permanent ban" : `Ends ${fmtDate(deviceBan.expiresAt)}`));
    if (deviceBan.bannedBy) status.append(el("span", "", `By ${deviceBan.bannedBy}`));
    parts.push(status);
  }
  if (ban?.active) {
    const status = el("div", "admin-ban-note");
    status.append(el("strong", "", "IP banned (legacy/manual)"));
    status.append(
      el("span", "", ban.reason ? `Reason: ${ban.reason}` : "No reason given")
    );
    status.append(
      el("span", "", ban.permanent ? "Permanent ban" : `Ends ${fmtDate(ban.expiresAt)}`)
    );
    if (ban.bannedBy) status.append(el("span", "", `By ${ban.bannedBy}`));
    parts.push(status);
  }

  const body = el("div", "admin-detail-body");
  if (guest.user_agent) {
    body.append(el("p", "admin-chat-sub", `Browser: ${guest.user_agent}`));
  }
  if (!chats.length) {
    body.append(emptyChats("This guest has no saved chats."));
  } else {
    chats.forEach((chat) => body.append(chatBlock(chat)));
  }

  parts.push(meta, note, body);
  if (guest.device_id) {
    parts.splice(
      1,
      0,
      devicesSection([
        {
          device_id: guest.device_id,
          ip: guest.ip || "",
          user_agent: guest.user_agent || "",
          last_seen: guest.last_seen || null,
          ban: deviceBan,
        },
      ])
    );
  }
  detail.append(...parts);
}

/* ------------------------- tickets ------------------------- */
function selectAppeal(appeal) {
  state.selectedType = "appeal";
  state.selectedId = appeal.id;
  markActiveRow();
  renderAppealDetail(appeal);

  // The list omits transcripts because they can be large. Load the one
  // ticket being read, then repaint it with the saved conversation.
  if (Array.isArray(appeal.transcript)) return;
  const requestId = ++state.detailRequest;
  api("appeal_detail", { appealId: appeal.id })
    .then((data) => {
      if (requestId !== state.detailRequest) return;
      if (state.selectedType !== "appeal" || state.selectedId !== appeal.id) return;
      if (data?.appeal) renderAppealDetail(data.appeal);
    })
    .catch(() => null);
}

function renderAppealDetail(appeal) {
  const detail = detailShell();
  const status = String(appeal.status || "open");
  const scope =
    appeal.scope === "ip"
      ? "Guest network"
      : appeal.scope === "device"
        ? "Browser device"
        : "Account";
  const statusLabel =
    status === "open" ? "Open" : status === "accepted" ? "Lifted" : "Kept";

  const head = el("div", "admin-detail-head");
  const identity = el("div", "admin-detail-id");
  identity.append(
    el("span", "admin-avatar", status === "open" ? "!" : status === "accepted" ? "✓" : "—")
  );
  const copy = el("div");
  copy.append(
    el(
      "h2",
      "",
      appeal.email ||
        (appeal.ip
          ? `IP ${appeal.ip}`
          : appeal.device_id
            ? `Device ${shortId(appeal.device_id)}`
            : "Ban appeal")
    )
  );
  copy.append(
    el("p", "", `${scope} · submitted ${fmtDate(appeal.created_at)}`)
  );
  identity.append(copy);

  const actions = el("div", "admin-detail-actions");
  if (status === "open") {
    actions.append(
      button("Accept & lift ban", "admin-small-btn primary", () =>
        resolveAppeal(appeal, "accept")
      )
    );
    actions.append(
      button("Keep ban", "admin-small-btn danger", () => resolveAppeal(appeal, "deny"))
    );
  }
  head.append(identity, actions);

  const meta = metaLine([
    ["Scope", scope],
    ["Submitted", fmtDate(appeal.created_at)],
    ["Ban reason", appeal.ban_reason || "—"],
    ["Status", status === "open" ? "Waiting for review" : statusLabel],
  ]);

  const strip = el("div", `admin-ticket-status ${status}`);
  strip.append(el("strong", "", statusLabel));
  strip.append(
    el(
      "span",
      "",
      status === "open"
        ? "Automatic moderation flagged this message. Lifting the ban restores access immediately."
        : `Resolved ${fmtDate(appeal.resolved_at)} by ${appeal.resolved_by || "the owner"}`
    )
  );
  if (appeal.decision_note) {
    strip.append(el("span", "", `Note: ${appeal.decision_note}`));
  }

  const body = el("div", "admin-ticket-body");

  const evidenceSection = el("div", "admin-ticket-section");
  evidenceSection.append(
    el("span", "admin-ticket-label", "Message that triggered the ban")
  );
  if (appeal.evidence) {
    evidenceSection.append(el("blockquote", "admin-ticket-quote", appeal.evidence));
  } else {
    evidenceSection.append(
      el("p", "admin-ticket-empty", "No message was stored for this ban.")
    );
  }
  body.append(evidenceSection);

  const transcript = Array.isArray(appeal.transcript) ? appeal.transcript : [];
  if (transcript.length) {
    const transcriptSection = el("div", "admin-ticket-section");
    transcriptSection.append(
      el("span", "admin-ticket-label", "Chat at the time of the ban")
    );
    const thread = el("div", "admin-ticket-transcript");
    transcript.forEach((turn) => {
      const row = el(
        "div",
        `admin-ticket-turn ${turn.role === "assistant" ? "assistant" : "user"}`
      );
      row.append(
        el(
          "span",
          "admin-ticket-role",
          turn.role === "assistant" ? "ShivanshAI" : "User"
        )
      );
      row.append(el("p", "admin-ticket-text", turn.content || ""));
      thread.append(row);
    });
    transcriptSection.append(thread);
    body.append(transcriptSection);
  }

  const noteSection = el("div", "admin-ticket-section");
  noteSection.append(el("span", "admin-ticket-label", "What they said"));
  if (appeal.message) {
    noteSection.append(el("p", "admin-ticket-text", appeal.message));
  } else {
    noteSection.append(el("p", "admin-ticket-empty", "No note was added."));
  }
  body.append(noteSection);

  if (status === "open") {
    const noteWrap = el("label", "admin-ticket-note");
    noteWrap.append(el("span", "", "Decision note (optional)"));
    const input = el("input");
    input.id = "adminTicketNote";
    input.maxLength = 300;
    input.placeholder = "Saved with the ticket";
    noteWrap.append(input);
    body.append(noteWrap);
  }

  const links = el("div", "admin-ticket-actions");
  if (appeal.scope === "account" && appeal.user_id) {
    const user = state.users.find((item) => item.id === appeal.user_id);
    if (user) {
      links.append(button("Open account", "admin-small-btn", () => selectUser(user)));
    }
  } else if (appeal.scope === "ip" && appeal.ip) {
    const guest = state.guests.find((item) => item.ip === appeal.ip);
    if (guest) {
      links.append(button("Open guest", "admin-small-btn", () => selectGuest(guest)));
    }
  } else if (appeal.scope === "device" && appeal.device_id) {
    const guest = state.guests.find((item) => item.device_id === appeal.device_id);
    if (guest) {
      links.append(button("Open guest", "admin-small-btn", () => selectGuest(guest)));
    } else {
      const user = state.users.find((item) =>
        (item.devices || []).some((device) => device.device_id === appeal.device_id)
      );
      if (user) {
        links.append(
          button("Open account", "admin-small-btn", () => selectUser(user))
        );
      }
    }
  }
  if (links.childElementCount) body.append(links);

  detail.append(head, meta, strip, body);
}

async function resolveAppeal(appeal, decision) {
  if (!appeal || appeal.status !== "open") return;
  const noteInput = $("adminTicketNote");
  const decisionNote = noteInput ? noteInput.value.trim() : "";
  const buttons = document.querySelectorAll(
    ".admin-detail-actions button, .admin-ticket-actions button"
  );
  buttons.forEach((node) => {
    node.disabled = true;
  });

  try {
    const data = await api("resolve_appeal", {
      appealId: appeal.id,
      decision,
      decisionNote,
    });
    toast(
      decision === "accept"
        ? "Ban lifted — ticket accepted"
        : "Ticket closed — ban kept"
    );
    if (data?.unbanWarning) toast(data.unbanWarning);
    await loadOverview({ quiet: true });
    const fresh = state.appeals.find((item) => item.id === appeal.id);
    if (fresh) selectAppeal(fresh);
    else renderList();
  } catch (err) {
    toast(err.message || "Could not resolve this ticket.");
    buttons.forEach((node) => {
      node.disabled = false;
    });
  }
}

/* ------------------------- clipboard ------------------------- */
async function copyText(value, message) {
  const text = String(value || "");
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    toast(message || "Copied");
    return true;
  } catch {
    try {
      const input = document.createElement("textarea");
      input.value = text;
      input.setAttribute("readonly", "");
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.append(input);
      input.select();
      const ok = document.execCommand("copy");
      input.remove();
      if (ok) toast(message || "Copied");
      return ok;
    } catch {
      return false;
    }
  }
}

/* ------------------------- sign in as user ------------------------- */
function backupAdminSession() {
  try {
    const backup = {};
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (
        (key.startsWith("sb-") && key.includes("auth-token")) ||
        key === "shivanshai.session.v1" ||
        key === "shivanshai.chats.v1" ||
        key === "shivanshai.chats.owner.v1" ||
        key === "shivanshai.device.v1" ||
        key === "shivanshai.model.v1"
      ) {
        backup[key] = localStorage.getItem(key);
      }
    }
    sessionStorage.setItem("shivanshai.admin.backup", JSON.stringify(backup));
  } catch {
    /* session storage may be unavailable */
  }
}

async function signInAs(user) {
  if (!user.email) {
    toast("This account has no email address to sign in with.");
    return;
  }

  try {
    const data = await api("generate_link", { email: user.email });
    state.impersonationLink = data.link || "";
    backupAdminSession();
    try {
      await client.auth.stopAutoRefresh?.();
    } catch { /* ignore */ }

    const copied = await copyText(state.impersonationLink, "User sign-in link copied");
    const opened = window.open(state.impersonationLink, "_blank", "noopener,noreferrer");
    $("adminRestoreBanner").hidden = false;
    toast(
      opened
        ? "Opened a user session in a new tab"
        : copied
          ? "Popup blocked — sign-in link copied"
          : "Popup blocked — use Copy link in the banner"
    );
  } catch (err) {
    toast(err.message || "Could not create a sign-in link.");
  }
}

/* Open a guest's full chat history in a new tab as that guest device.
   We snapshot the owner's local session, then load the guest chats into
   localStorage so the normal app renders them. Owner can restore after. */
async function signInAsGuest(guest) {
  if (!guest?.id || !guest?.device_id) {
    toast("This guest record is missing its device id.");
    return;
  }
  try {
    const data = await api("guest_detail", { guestId: guest.id });
    const chats = Array.isArray(data.chats) ? data.chats : [];
    const mapped = chats.map((chat) => ({
      id: chat.chat_id || chat.id,
      title: chat.title || "New conversation",
      model: chat.model || "ShivanshAI-1.1",
      createdAt: chat.updated_at ? new Date(chat.updated_at).getTime() : Date.now(),
      updatedAt: chat.updated_at ? new Date(chat.updated_at).getTime() : Date.now(),
      messages: Array.isArray(chat.messages) ? chat.messages.map((m) => ({
        role: m?.role === "user" ? "user" : "assistant",
        content: String(m?.content || ""),
      })) : [],
    }));

    backupAdminSession();
    try { await client.auth.stopAutoRefresh?.(); } catch { /* ignore */ }

    // Replace local app state with the guest's identity + chats.
    const guestSession = {
      provider: "guest",
      sub: guest.device_id,
      name: "Guest",
      email: "",
      picture: "",
      signedInAt: Date.now(),
      adminGuestView: true,
    };
    localStorage.setItem("shivanshai.session.v1", JSON.stringify(guestSession));
    localStorage.setItem("shivanshai.chats.v1", JSON.stringify(mapped));
    localStorage.setItem("shivanshai.chats.owner.v1", "guest:" + guest.device_id);
    localStorage.setItem("shivanshai.device.v1", guest.device_id);

    const opened = window.open("app.html", "_blank", "noopener,noreferrer");
    $("adminRestoreBanner").hidden = false;
    toast(opened ? "Opened guest chats in a new tab" : "Popup blocked — allow popups, then try again");
  } catch (err) {
    toast(err.message || "Could not open guest chats.");
  }
}

async function restoreAdminSession() {
  const raw = sessionStorage.getItem("shivanshai.admin.backup");
  if (!raw) {
    location.reload();
    return;
  }
  try {
    const backup = JSON.parse(raw);
    Object.entries(backup).forEach(([key, value]) => {
      if (typeof value === "string") localStorage.setItem(key, value);
    });
    sessionStorage.removeItem("shivanshai.admin.backup");
  } catch {
    /* fall through to reload */
  }
  location.reload();
}

/* ------------------------- password dialog ------------------------- */
function strongPassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_";
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function openPassword(user) {
  state.passwordUser = user;
  state.passwordValue = "";
  $("passwordFor").textContent = user.email || user.name || "This account";
  $("adminPassword").value = "";
  $("adminPasswordConfirm").value = "";
  $("adminPasswordError").textContent = "";
  $("adminPasswordError").classList.remove("ok");
  $("adminCopyPassword").hidden = true;
  $("adminSavePassword").textContent = "Update password";
  $("adminSavePassword").disabled = false;
  $("passwordModal").showModal();
  setTimeout(() => $("adminPassword").focus(), 40);
}

async function savePassword(event) {
  event.preventDefault();
  const user = state.passwordUser;
  if (!user) return;

  const password = $("adminPassword").value;
  const confirm = $("adminPasswordConfirm").value;
  const error = $("adminPasswordError");
  error.classList.remove("ok");

  if (password.length < 8) {
    error.textContent = "Use at least 8 characters.";
    return;
  }
  if (password !== confirm) {
    error.textContent = "The two passwords don't match.";
    return;
  }

  const submit = $("adminSavePassword");
  submit.disabled = true;
  submit.textContent = "Updating…";
  error.textContent = "";

  try {
    await api("set_password", { userId: user.id, password });
    state.passwordValue = password;
    $("adminCopyPassword").hidden = false;
    error.textContent = "Password updated. Copy it now if you need to share it.";
    error.classList.add("ok");
    submit.textContent = "Updated";
    toast("Password updated");
  } catch (err) {
    error.textContent = err.message || "Could not update the password.";
    submit.disabled = false;
    submit.textContent = "Update password";
  }
}

/* ------------------------- delete dialog ------------------------- */
function openDelete(user) {
  state.deleteUser = user;
  $("deleteFor").textContent = user.email || user.name || "This account";
  $("adminDeleteConfirm").value = "";
  $("adminDeleteBtn").disabled = true;
  $("adminDeleteError").textContent = "";
  $("adminDeleteBtn").textContent = "Delete account";
  $("deleteModal").showModal();
  setTimeout(() => $("adminDeleteConfirm").focus(), 40);
}

function syncDeleteButton() {
  const user = state.deleteUser;
  const value = $("adminDeleteConfirm").value.trim().toLowerCase();
  $("adminDeleteBtn").disabled = !user || value !== String(user.email || "").toLowerCase();
  $("adminDeleteError").textContent = "";
}

async function deleteUser(event) {
  event.preventDefault();
  const user = state.deleteUser;
  if (!user) return;

  const confirmEmail = $("adminDeleteConfirm").value.trim();
  if (confirmEmail.toLowerCase() !== String(user.email || "").toLowerCase()) {
    $("adminDeleteError").textContent = "Type the account email exactly.";
    return;
  }

  const submit = $("adminDeleteBtn");
  submit.disabled = true;
  submit.textContent = "Deleting…";
  $("adminDeleteError").textContent = "";

  try {
    await api("delete_user", { userId: user.id, confirmEmail });
    $("deleteModal").close();
    state.deleteUser = null;
    if (state.selectedId === user.id && state.selectedType === "user") {
      state.selectedId = null;
      state.selectedType = null;
      detailShell().append(
        (() => {
          const wrap = el("div", "admin-detail-empty");
          wrap.append(el("span", "admin-detail-mark"));
          wrap.append(el("h2", "", "Account deleted"));
          wrap.append(el("p", "", "The account and its saved data were removed."));
          return wrap;
        })()
      );
    }
    toast("Account deleted");
    await loadOverview({ quiet: true });
  } catch (err) {
    $("adminDeleteError").textContent = err.message || "Could not delete the account.";
    submit.disabled = false;
    submit.textContent = "Delete account";
  }
}

/* ------------------------- ban dialogs ------------------------- */
const BAN_UNITS = {
  minutes: 60 * 1000,
  hours: 60 * 60 * 1000,
  days: 24 * 60 * 60 * 1000,
  weeks: 7 * 24 * 60 * 60 * 1000,
};
const MAX_BAN_MS = 5 * 365 * 24 * 60 * 60 * 1000;

function syncBanDuration() {
  const permanent = $("adminBanPermanent").checked;
  $("adminBanAmount").disabled = permanent;
  $("adminBanUnit").disabled = permanent;
}

function banWindow() {
  if ($("adminBanPermanent").checked) return { permanent: true };
  const amount = Math.floor(Number($("adminBanAmount").value));
  const unit = BAN_UNITS[$("adminBanUnit").value] || BAN_UNITS.hours;
  if (!Number.isFinite(amount) || amount < 1) {
    throw new Error("Enter how long the ban should last.");
  }
  const durationMs = amount * unit;
  if (durationMs < 60_000) throw new Error("The shortest ban is one minute.");
  if (durationMs > MAX_BAN_MS) throw new Error("The longest ban is five years.");
  return { durationMs };
}

function openBan(target) {
  state.banTarget = target;
  const isDevice = target.type === "device";
  const isIp = target.type === "ip";
  $("banTitle").textContent = isDevice
    ? "Ban this device"
    : isIp
      ? "Ban this IP address"
      : "Ban this account";
  $("banFor").textContent =
    target.label || target.deviceId || target.ip || "This account";
  $("banHelp").textContent = isDevice
    ? "This browser is blocked immediately, even if someone signs out, switches accounts, or continues as a guest. You can revoke it at any time."
    : isIp
      ? "Guest access from this IP is blocked immediately and is shown the moderation notice. Signed-in accounts are not affected. You can revoke it at any time."
      : "The ban takes effect immediately. The account is blocked from the app and from signing in, and every browser it has used is blocked too. You can revoke it at any time.";
  $("adminBanAmount").value = "24";
  $("adminBanUnit").value = "hours";
  $("adminBanPermanent").checked = false;
  syncBanDuration();
  $("adminBanReason").value = "";
  $("adminBanError").textContent = "";
  $("adminBanBtn").disabled = false;
  $("adminBanBtn").textContent = isDevice
    ? "Ban device"
    : isIp
      ? "Ban IP"
      : "Ban account";
  $("banModal").showModal();
  setTimeout(() => $("adminBanReason").focus(), 40);
}

function refreshCurrent() {
  if (state.selectedType === "user") {
    const user = state.users.find((item) => item.id === state.selectedId);
    if (user) selectUser(user);
    return;
  }
  if (state.selectedType === "guest") {
    const guest = state.guests.find((item) => item.id === state.selectedId);
    if (guest) selectGuest(guest);
  }
}

async function saveBan(event) {
  event.preventDefault();
  const target = state.banTarget;
  if (!target) return;

  const reason = $("adminBanReason").value.trim();
  const submit = $("adminBanBtn");
  $("adminBanError").textContent = "";

  let limit;
  try {
    limit = banWindow();
  } catch (err) {
    $("adminBanError").textContent = err.message;
    return;
  }

  submit.disabled = true;
  submit.textContent = "Banning…";

  try {
    const type = target.type;
    const action =
      type === "device" ? "ban_device" : type === "ip" ? "ban_ip" : "ban_user";
    const payload =
      type === "device"
        ? { deviceId: target.deviceId, reason, ...limit }
        : type === "ip"
          ? { ip: target.ip, reason, ...limit }
          : { userId: target.user.id, reason, ...limit };
    const data = await api(action, payload);
    $("banModal").close();
    state.banTarget = null;
    if (type === "device") {
      toast(limit.permanent ? "Device banned permanently" : "Device banned");
    } else if (type === "ip") {
      toast(limit.permanent ? "IP banned permanently" : "IP banned");
    } else {
      toast(limit.permanent ? "Account banned permanently" : "Account banned");
    }
    if (data?.warning) toast(data.warning);
    await loadOverview({ quiet: true });
    refreshCurrent();
  } catch (err) {
    $("adminBanError").textContent = err.message || "Could not save this ban.";
    submit.disabled = false;
    submit.textContent =
      target.type === "device"
        ? "Ban device"
        : target.type === "ip"
          ? "Ban IP"
          : "Ban account";
  }
}

function openRevoke(target) {
  state.revokeTarget = target;
  const isDevice = target.type === "device";
  const isIp = target.type === "ip";
  $("revokeTitle").textContent = isDevice
    ? "Revoke this device ban"
    : isIp
      ? "Revoke this IP ban"
      : "Revoke this ban";
  $("revokeFor").textContent =
    target.label || target.deviceId || target.ip || "This account";
  $("adminRevokeError").textContent = "";
  $("adminRevokeBtn").disabled = false;
  $("adminRevokeBtn").textContent = "Revoke ban";
  $("revokeModal").showModal();
}

async function revokeBan(event) {
  event.preventDefault();
  const target = state.revokeTarget;
  if (!target) return;

  const type = target.type;
  const submit = $("adminRevokeBtn");
  submit.disabled = true;
  submit.textContent = "Revoking…";
  $("adminRevokeError").textContent = "";

  try {
    const action =
      type === "device"
        ? "unban_device"
        : type === "ip"
          ? "unban_ip"
          : "unban_user";
    const payload =
      type === "device"
        ? { deviceId: target.deviceId }
        : type === "ip"
          ? { ip: target.ip }
          : { userId: target.user.id };
    const data = await api(action, payload);
    $("revokeModal").close();
    state.revokeTarget = null;
    toast(
      type === "device"
        ? "Device ban revoked — browser access restored"
        : type === "ip"
          ? "IP ban revoked — guest access restored"
          : "Ban revoked — access restored"
    );
    if (data?.warning) toast(data.warning);
    await loadOverview({ quiet: true });
    refreshCurrent();
  } catch (err) {
    $("adminRevokeError").textContent =
      err.message || "Could not revoke this ban.";
    submit.disabled = false;
    submit.textContent = "Revoke ban";
  }
}

/* ------------------------- bindings ------------------------- */
function setView(view) {
  state.view =
    view === "tickets" || view === "guests" ? view : "users";
  document.querySelectorAll(".admin-tab").forEach((node) => {
    const active = node.dataset.view === state.view;
    node.classList.toggle("active", active);
    node.setAttribute("aria-selected", active ? "true" : "false");
  });

  const search = $("adminSearch");
  if (search) {
    search.placeholder =
      state.view === "tickets"
        ? "Search tickets, email, IP or message"
        : state.view === "guests"
          ? "Search device, IP or browser"
          : "Search email, name or ID";
  }

  renderList();
  if (state.view === "tickets" && state.selectedType !== "appeal") {
    const first =
      state.appeals.find((appeal) => appeal.status === "open") || state.appeals[0];
    if (first) selectAppeal(first);
    else renderTicketEmpty();
  }
}

function renderTicketEmpty() {
  const detail = detailShell();
  const wrap = el("div", "admin-detail-empty");
  wrap.append(el("span", "admin-detail-mark"));
  wrap.append(el("h2", "", state.appealsReady ? "No tickets yet" : "Tickets aren't set up"));
  wrap.append(
    el(
      "p",
      "",
      state.appealsReady
        ? "AI ban appeals will appear here with the exact message that triggered the ban."
        : "Run supabase-appeals.sql in Supabase, then refresh this console."
    )
  );
  detail.append(wrap);
}

function bind() {
  $("adminThemeBtn").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    const prefs = window.SHIVANSHAI_PREFS;
    if (prefs) prefs.setTheme(next);
    else {
      document.documentElement.dataset.theme = next;
      try {
        localStorage.setItem("shivanshai.theme", next);
      } catch { /* ignore */ }
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", next === "light" ? "#f2f2f3" : "#050506");
  });

  const signOut = async () => {
    try {
      await client?.auth?.signOut?.();
    } catch { /* ignore */ }
    try {
      localStorage.removeItem("shivanshai.session.v1");
    } catch { /* ignore */ }
    window.location.href = "signup.html?mode=login&next=admin.html";
  };
  $("adminSignOut").addEventListener("click", signOut);
  $("adminSwitchBtn").addEventListener("click", signOut);

  $("adminRestoreBtn").addEventListener("click", restoreAdminSession);
  $("adminCopyLinkBtn")?.addEventListener("click", () =>
    copyText(state.impersonationLink, "User sign-in link copied")
  );

  document.querySelectorAll(".admin-tab").forEach((tab) => {
    tab.addEventListener("click", () => setView(tab.dataset.view));
  });

  $("adminReviewAppeals").addEventListener("click", () => setView("tickets"));

  $("adminSearch").addEventListener("input", () => {
    state.search = $("adminSearch").value;
    renderList();
  });

  $("adminRefresh").addEventListener("click", () => loadOverview({ quiet: true }));

  $("adminGeneratePassword").addEventListener("click", () => {
    const value = strongPassword();
    $("adminPassword").value = value;
    $("adminPasswordConfirm").value = value;
    state.passwordValue = value;
    $("adminCopyPassword").hidden = false;
    $("adminPasswordError").textContent = "";
    $("adminPasswordError").classList.remove("ok");
    $("adminPassword").focus();
  });

  $("adminCopyPassword").addEventListener("click", () =>
    copyText(state.passwordValue || $("adminPassword").value, "Password copied")
  );

  $("passwordForm").addEventListener("submit", savePassword);
  $("deleteForm").addEventListener("submit", deleteUser);
  $("banForm").addEventListener("submit", saveBan);
  $("revokeForm").addEventListener("submit", revokeBan);
  $("adminDeleteConfirm").addEventListener("input", syncDeleteButton);
  $("adminBanReason").addEventListener("input", () => {
    $("adminBanError").textContent = "";
  });
  $("adminBanPermanent").addEventListener("change", () => {
    syncBanDuration();
    $("adminBanError").textContent = "";
  });
  ["adminBanAmount", "adminBanUnit"].forEach((id) => {
    $(id).addEventListener("change", () => {
      $("adminBanError").textContent = "";
    });
  });

  $("adminPassword").addEventListener("input", () => {
    $("adminPasswordError").textContent = "";
    $("adminPasswordError").classList.remove("ok");
  });
  $("adminPasswordConfirm").addEventListener("input", () => {
    $("adminPasswordError").textContent = "";
    $("adminPasswordError").classList.remove("ok");
  });

  document.querySelectorAll("[data-close]").forEach((node) => {
    node.addEventListener("click", () => {
      const dialog = $(node.dataset.close);
      if (dialog?.open) dialog.close();
    });
  });

  ["passwordModal", "deleteModal", "banModal", "revokeModal"].forEach((id) => {
    const dialog = $(id);
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => {
      if (id === "passwordModal") {
        state.passwordUser = null;
        state.passwordValue = "";
        $("adminPassword").value = "";
        $("adminPasswordConfirm").value = "";
      } else if (id === "deleteModal") {
        state.deleteUser = null;
      } else if (id === "banModal") {
        state.banTarget = null;
      } else {
        state.revokeTarget = null;
      }
    });
  });
}

/* ------------------------- boot ------------------------- */
(async function init() {
  const prefs = window.SHIVANSHAI_PREFS;
  const saved = prefs?.getTheme();
  if (saved) prefs.applyTheme(saved);

  bind();

  if (!configured) {
    setSetup(
      "Database configuration is missing",
      "db-config.js could not be loaded, so the console cannot reach Supabase.",
      "Setup needed"
    );
    return;
  }

  const { data } = await client.auth.getSession();
  if (!data?.session) {
    goToSignIn();
    return;
  }

  client.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT" || !session) goToSignIn();
  });

  await loadOverview();

  // Ticket notifications stay fresh while the console is open.
  setInterval(() => {
    if (document.hidden) return;
    if ($("adminDashboard")?.hidden) return;
    if (document.querySelector("dialog[open]")) return;
    loadOverview({ quiet: true });
  }, 60_000);
})();
