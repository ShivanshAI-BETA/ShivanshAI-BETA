/* =========================================================
   ShivanshAI-1.1 — interface logic

   Answers stream from /api/chat, a serverless proxy that adds
   the Groq key on the server (see api/chat.js). Everything here
   is UI state, persistence, and stream rendering.
   ========================================================= */

const USAGE_KEY = "shivanshai.usageUntil.v1";
const account = window.SHIVANSHAI_DB;
let owner = null;
let revision = 0;
let saving = Promise.resolve();
let refreshing = false;

const $ = (id) => document.getElementById(id);

const els = {
  sidebar: $("sidebar"),
  collapseSidebar: $("collapseSidebar"),
  openSidebar: $("openSidebar"),
  expandSidebar: $("expandSidebar"),
  backdrop: $("sidebarBackdrop"),
  newChatBtn: $("newChatBtn"),
  searchChats: $("searchChats"),
  chatList: $("chatList"),
  humanizerBtn: $("humanizerBtn"),
  humanizerView: $("humanizerView"),
  humanizerBack: $("humanizerBack"),
  humanizerMount: $("humanizerMount"),
  humanizerStatus: $("humanizerStatus"),
  browserUseBtn: $("browserUseBtn"),
  browserUseModal: $("browserUseModal"),
  browserUseClose: $("browserUseClose"),
  browserUseTitle: $("browserUseTitle"),
  browserUseSub: $("browserUseSub"),
  browserUseMobileNotice: $("browserUseMobileNotice"),
  browserUseMobileDismiss: $("browserUseMobileDismiss"),
  browserUseDesktopContent: $("browserUseDesktopContent"),
  browserUseConnectBtn: $("browserUseConnectBtn"),
  browserUseStatus: $("browserUseStatus"),
  adminLink: $("adminLink"),
  adminView: $("adminView"),
  userProfile: $("userProfile"),
  welcome: $("welcome"),
  welcomeTitle: $("welcomeTitle"),
  suggestions: $("suggestions"),
  messages: $("messages"),
  conversation: $("conversation"),
  scrollLatest: $("scrollLatest"),
  composer: $("composer"),
  promptInput: $("promptInput"),
  sendBtn: $("sendBtn"),
  micBtn: $("micBtn"),
  themeBtn: $("themeBtn"),
  statusPill: $("statusPill"),
  statusText: $("statusText"),
  shareBtn: $("shareBtn"),
  shareModal: $("shareModal"),
  shareClose: $("shareClose"),
  shareAuth: $("shareAuth"),
  shareEmpty: $("shareEmpty"),
  shareWorkspace: $("shareWorkspace"),
  shareLinkInput: $("shareLinkInput"),
  shareCopyBtn: $("shareCopyBtn"),
  shareExpiry: $("shareExpiry"),
  shareCreateBtn: $("shareCreateBtn"),
  shareStatus: $("shareStatus"),
  shareRevokeRow: $("shareRevokeRow"),
  shareRevokeBtn: $("shareRevokeBtn"),
  topAvatar: $("topAvatar"),
  toast: $("toast"),
  toastText: $("toastText"),
  toastAction: $("toastAction"),
  usageBanner: $("usageBanner"),
  usageBannerText: $("usageBannerText"),
};

function readUsageUntil() {
  try {
    const saved = Number(localStorage.getItem(USAGE_KEY));
    return Number.isFinite(saved) && saved > Date.now() ? saved : 0;
  } catch {
    return 0;
  }
}

const DEFAULT_MODEL_NAME = "ShivanshAI-1.1";
const state = {
  chats: [],
  currentId: null,
  model: DEFAULT_MODEL_NAME,
  streaming: false,
  stopped: false,
  abort: null,
  usageUntil: readUsageUntil(),
};

let banRedirecting = false;

const MAX_RECORD_MS = 120_000;
const voice = {
  recorder: null,
  stream: null,
  chunks: [],
  mime: "",
  autoStop: null,
  busy: false,
  starting: false,
  discard: false,
};

/* ------------------------- utilities ------------------------- */
function uid() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return "chat_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// Only read a cache after the auth client has resolved its owner. Legacy
// data with no reliable owner is left untouched. Never reset cloud history.
function cacheKey(id) {
  return "shivanshai.chats.v2:" + id;
}

function loadChats(id) {
  try {
    let raw = localStorage.getItem(cacheKey(id));
    if (!raw && localStorage.getItem("shivanshai.chats.owner.v1") === id) {
      raw = localStorage.getItem("shivanshai.chats.v1");
      if (raw) {
        localStorage.setItem(cacheKey(id), raw);
        localStorage.removeItem("shivanshai.chats.v1");
        localStorage.removeItem("shivanshai.chats.owner.v1");
      }
    }
    const chats = JSON.parse(raw || "[]");
    return Array.isArray(chats) ? chats : [];
  } catch { return []; }
}

function ownsSession() {
  return owner && owner === (account?.getUserId?.() || "guest");
}

function saveChats() {
  if (!ownsSession()) return;
  try {
    localStorage.setItem(cacheKey(owner), JSON.stringify(state.chats));
  } catch {
    toast("This browser could not save a local copy of your chats.");
  }
}

function setSyncStatus(text) {
  const sub = document.querySelector(".user-meta small");
  if (sub) sub.textContent = text;
}

function enqueueSave(chats) {
  const userId = owner;
  const copies = chats.map(chat => ({
    ...chat, messages: chat.messages.filter(m => m.content).map(m => ({ ...m })),
  }));
  const task = saving.then(async () => {
    if (userId !== owner || !ownsSession()) throw new Error("Account changed.");
    await account.saveAllChats(copies, userId);
    for (const copy of copies) {
      const live = state.chats.find(chat => chat.id === copy.id);
      if (live?.pending === copy.pending && live) {
        delete live.pending;
      }
    }
    if (!ownsSession()) return;
    saveChats();
    setSyncStatus("Saved to your account");
  });
  saving = task.catch(() => setSyncStatus("Save failed. Changes are pending."));
  return task;
}

function persist(chat = currentChat()) {
  if (!ownsSession()) return;
  revision++;
  if (chat && owner !== "guest") {
    for (const message of chat.messages) message.id ||= uid();
    chat.pending = uid();
    enqueueSave([chat]);
  }
  saveChats();
  scheduleGuestSync();
}

/* Guest sessions: guest chats stay in this browser. A lightweight heartbeat
   sends only the random device id so moderation can enforce guest bans.
   No chat content is uploaded or stored on the server. */
let guestSyncTimer = null;

function guestModeActive() {
  if (owner !== "guest" || !ownsSession()) return false;
  try {
    const session = JSON.parse(localStorage.getItem("shivanshai.session.v1") || "null");
    return session?.provider === "guest" && !session?.adminGuestView;
  } catch {
    return false;
  }
}

let guestWrites = Promise.resolve();
function syncGuest() {
  clearTimeout(guestSyncTimer);
  const deviceId = window.SHIVANSHAI_PREFS?.deviceId;
  if (!guestModeActive() || !deviceId) {
    return Promise.reject(new Error("Guest storage unavailable."));
  }
  const body = JSON.stringify({ deviceId });
  const write = guestWrites.then(async () => {
    if (!guestModeActive()) return;
    const response = await fetch("/api/guest-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: new Blob([body]).size < 60_000,
    });
    if (response.status === 403) {
      banRedirecting = true;
      window.location.replace("banned.html");
    }
    if (!response.ok) throw new Error("Guest session failed");
  });
  guestWrites = write.catch(() => setSyncStatus("Guest session could not sync"));
  return write;
}

function scheduleGuestSync(delay = 1400) {
  if (!guestModeActive()) return;
  clearTimeout(guestSyncTimer);
  guestSyncTimer = setTimeout(() => {
    guestSyncTimer = null;
    syncGuest().catch(() => setSyncStatus("Guest session could not sync"));
  }, delay);
}

function flushGuestSync() {
  if (guestSyncTimer) syncGuest().catch(() => setSyncStatus("Guest session could not sync"));
}

async function syncFromDb() {
  if (!ownsSession() || owner === "guest" || state.streaming || refreshing) return;
  const before = revision;
  const userId = owner;
  refreshing = true;
  try {
    await saving;
    const pending = state.chats.filter(chat => chat.pending);
    if (pending.length) await enqueueSave(pending);
    const remote = await account.loadChats();
    if (owner !== userId || !ownsSession() || before !== revision || state.streaming) return;
    state.chats = remote;
    state.currentId = remote.find(c => c.id === state.currentId)?.id || remote[0]?.id || null;
    saveChats();
    renderChatList();
    renderMessages();
    setSyncStatus("Saved to your account");
  } catch {
    setSyncStatus("Sync failed. Retry by returning to this tab.");
  } finally {
    refreshing = false;
  }
}

function invalidateSession() {
  if (!owner) return;
  owner = null;
  revision++;
  clearTimeout(guestSyncTimer);
  state.abort?.abort();
  state.chats = [];
  state.currentId = null;
  els.messages.replaceChildren();
  els.chatList.replaceChildren();
  location.reload();
}

async function startHistory() {
  await account?.ready?.();
  owner = account?.getUserId?.() || "guest";
  state.chats = loadChats(owner);
  state.currentId = state.chats.find(chat => chat.messages.length)?.id || null;
  renderChatList();
  renderMessages();
  applySessionToChat();
  updateSendBtn();
  window.addEventListener("shivanshai:session", () => {
    if (adminOpen) return;
    if (!ownsSession()) return invalidateSession();
    applySessionToChat();
    window.SHIVANSHAI_PREFS?.syncFromAccount();
  });
  window.addEventListener("storage", event => {
    if (adminOpen) return;
    if (event.key === null) return invalidateSession();
    if (event.key !== "shivanshai.session.v1") return;
    try {
      const session = JSON.parse(event.newValue || "null");
      const next = session?.provider === "guest" ? "guest" : session?.sub;
      if (next !== owner) invalidateSession();
    } catch { invalidateSession(); }
  });
  if (owner === "guest") {
    // Register guest session metadata for moderation even before the first chat.
    scheduleGuestSync(700);
    return;
  }
  await syncFromDb();
  window.addEventListener("focus", syncFromDb);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) syncFromDb();
  });
}

function currentChat() {
  return state.chats.find((c) => c.id === state.currentId) || null;
}

function toast(message, actionLabel = "", onAction = null) {
  if (els.toastText) els.toastText.textContent = message;
  else els.toast.textContent = message;

  if (els.toastAction) {
    els.toastAction.hidden = !actionLabel;
    els.toastAction.textContent = actionLabel;
    els.toastAction.onclick = onAction
      ? () => {
          onAction();
          els.toast.classList.remove("show");
        }
      : null;
  }

  els.toast.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => els.toast.classList.remove("show"), actionLabel ? 6000 : 2400);
}

/* ------------------------- usage limit ------------------------- */
function formatCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

let usageTimer = null;

/* Lock the composer until `until` (epoch ms) and keep a live countdown. */
function applyUsageLock(until = state.usageUntil) {
  state.usageUntil = until > Date.now() ? until : 0;
  const locked = state.usageUntil > 0;

  try {
    if (locked) localStorage.setItem(USAGE_KEY, String(state.usageUntil));
    else localStorage.removeItem(USAGE_KEY);
  } catch { /* keep the countdown in memory */ }

  if (els.usageBanner) els.usageBanner.hidden = !locked;
  if (els.promptInput) {
    els.promptInput.disabled = locked;
    els.promptInput.placeholder = locked
      ? (isNarrowScreen() ? "Usage limit reached" : "Usage limit reached — please wait for the reset")
      : defaultPlaceholder();
  }
  if (els.micBtn) els.micBtn.disabled = locked || voice.busy;
  if (locked) els.sendBtn.disabled = true;
  if (locked && voice.recorder) stopRecording({ discard: true });

  clearInterval(usageTimer);
  usageTimer = null;
  if (!locked) {
    updateSendBtn();
    return;
  }

  const tick = () => {
    const left = state.usageUntil - Date.now();
    if (left <= 0) {
      state.usageUntil = 0;
      applyUsageLock(0);
      toast("You can send messages again.");
      return;
    }
    if (els.usageBannerText) {
      els.usageBannerText.textContent = `ShivanshAI usage over — reset in: ${formatCountdown(left)}`;
    }
  };
  tick();
  usageTimer = setInterval(tick, 1000);
}

/* ------------------------- voice input ------------------------- */
function isNarrowScreen() {
  return window.matchMedia("(max-width: 640px)").matches;
}

function defaultPlaceholder() {
  // The composer is one line tall, so keep the hint short on phones where
  // the textarea is only a couple of words wide.
  return isNarrowScreen() ? "Ask anything…" : "Ask anything, or describe an image to make";
}

function restorePromptPlaceholder() {
  if (!els.promptInput) return;
  const narrow = isNarrowScreen();
  if (state.usageUntil > Date.now()) {
    els.promptInput.placeholder = narrow
      ? "Usage limit reached"
      : "Usage limit reached — please wait for the reset";
  } else if (voice.recorder) {
    els.promptInput.placeholder = narrow ? "Listening…" : "Listening… tap the mic to stop";
  } else if (voice.busy) {
    els.promptInput.placeholder = "Transcribing…";
  } else {
    els.promptInput.placeholder = defaultPlaceholder();
  }
}

function setMicState(mode) {
  const btn = els.micBtn;
  if (!btn) return;

  btn.classList.toggle("recording", mode === "recording");
  btn.classList.toggle("busy", mode === "busy");
  btn.setAttribute("aria-pressed", mode === "recording" ? "true" : "false");
  btn.setAttribute("aria-label",
    mode === "recording" ? "Stop voice input" : mode === "busy" ? "Transcribing voice input" : "Start voice input");
  btn.title = mode === "recording" ? "Stop recording" : mode === "busy" ? "Transcribing…" : "Voice input";
  btn.disabled = mode === "busy" || state.usageUntil > Date.now();
}

function pickAudioType() {
  if (typeof MediaRecorder === "undefined") return "";
  const types = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  return types.find((type) => !MediaRecorder.isTypeSupported || MediaRecorder.isTypeSupported(type)) || "";
}

async function startRecording() {
  if (voice.recorder || voice.busy || voice.starting) return;

  if (state.usageUntil > Date.now()) {
    applyUsageLock();
    toast("ShivanshAI usage over — wait for the reset.");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    toast("Voice input isn't supported in this browser.");
    return;
  }

  voice.starting = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (error) {
    voice.starting = false;
    toast(
      error?.name === "NotAllowedError" || error?.name === "SecurityError"
        ? "Microphone permission was denied. Allow it in your browser and try again."
        : "Couldn't start the microphone."
    );
    return;
  }

  const type = pickAudioType();
  let recorder;
  try {
    recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  } catch {
    voice.starting = false;
    stream.getTracks().forEach((track) => track.stop());
    toast("Voice input isn't supported in this browser.");
    return;
  }

  voice.starting = false;
  voice.stream = stream;
  voice.recorder = recorder;
  voice.chunks = [];
  voice.mime = recorder.mimeType || type || "audio/webm";
  voice.discard = false;

  recorder.addEventListener("dataavailable", (event) => {
    if (event.data && event.data.size) voice.chunks.push(event.data);
  });
  recorder.addEventListener("stop", finishRecording);
  recorder.addEventListener("error", () => {
    toast("The microphone stopped unexpectedly.");
    stopRecording({ discard: true });
  });

  recorder.start(250);
  setMicState("recording");
  restorePromptPlaceholder();
  els.promptInput.focus();
  voice.autoStop = setTimeout(() => stopRecording({ tooLong: true }), MAX_RECORD_MS);
}

function stopRecording(options = {}) {
  if (!voice.recorder) return;

  if (options.discard) voice.discard = true;
  clearTimeout(voice.autoStop);
  voice.autoStop = null;
  if (options.tooLong) toast("Stopped at the 2-minute limit.");

  try {
    if (voice.recorder.state !== "inactive") voice.recorder.stop();
  } catch {
    /* already stopped */
  }
  if (voice.stream) {
    voice.stream.getTracks().forEach((track) => track.stop());
    voice.stream = null;
  }
}

async function finishRecording() {
  const chunks = voice.chunks;
  const mime = (voice.mime || "audio/webm").split(";")[0];
  const discard = voice.discard;

  voice.recorder = null;
  voice.chunks = [];
  voice.discard = false;

  if (discard || !chunks.length) {
    setMicState("idle");
    restorePromptPlaceholder();
    if (!discard) toast("Didn't catch anything — try again.");
    return;
  }

  voice.busy = true;
  setMicState("busy");
  restorePromptPlaceholder();

  try {
    const blob = new Blob(chunks, { type: mime });
    if (blob.size < 1000) {
      toast("That was too short — hold on a little longer.");
      return;
    }

    const response = await fetch("/api/transcribe", {
      method: "POST",
      headers: { "Content-Type": mime },
      body: blob,
    });

    let data = {};
    try {
      data = await response.json();
    } catch {
      /* non-JSON error */
    }
    if (!response.ok) throw new Error(data?.error || "Voice input failed. Try again.");

    const text = String(data?.text || "").trim();
    if (!text) {
      toast("Didn't catch any words — try again.");
      return;
    }

    const current = els.promptInput.value.trim();
    els.promptInput.value = current ? `${current} ${text}` : text;
    autoResize();
    updateSendBtn();
    els.promptInput.focus();
    toast("Voice added to your message.");
  } catch (error) {
    toast(error?.message || "Voice input failed. Try again.");
  } finally {
    voice.busy = false;
    setMicState("idle");
    restorePromptPlaceholder();
  }
}

/* Call the serverless proxy and forward each text delta. */
async function streamAssistant(messages, model, onDelta, signal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 65_000);

  const forwardAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", forwardAbort, { once: true });
  }

  let response;
  try {
    const headers = { "Content-Type": "application/json" };
    try {
      const token = await window.SHIVANSHAI_DB?.getAccessToken?.();
      if (token) headers.Authorization = `Bearer ${token}`;
    } catch { /* guest or storage unavailable */ }
    response = await fetch("/api/chat", {
      method: "POST",
      headers,
      body: JSON.stringify({
        messages,
        model,
        deviceId: window.SHIVANSHAI_PREFS?.deviceId || "",
      }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    throw new Error(
      error?.name === "AbortError"
        ? "The model took too long to answer. Try again."
        : "Couldn't reach the model. Check your connection and try again."
    );
  }

  if (!response.ok) {
    clearTimeout(timer);
    let data = {};
    try {
      data = await response.json();
    } catch {
      /* non-JSON error */
    }
    const error = new Error(data?.error || `The model returned ${response.status}.`);
    error.status = response.status;
    error.code = data?.code || "";
    error.retryAfterMs = Number(data?.retryAfterMs) || 0;
    throw error;
  }

  if (!response.body) {
    clearTimeout(timer);
    throw new Error("This browser couldn't read the model's response.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let completed = false;

  const consume = (block) => {
    for (const line of block.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      if (raw === "[DONE]") {
        completed = true;
        continue;
      }
      let event;
      try { event = JSON.parse(raw); }
      catch { throw new Error("Invalid response stream."); }
      if (event?.error) throw new Error(event.error);
      const delta = event?.choices?.[0]?.delta?.content;
      if (delta) onDelta(delta);
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      let match;
      while ((match = buffer.match(/\r?\n\r?\n/))) {
        const end = match.index;
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + match[0].length);
        consume(block);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) consume(buffer);
    if (!completed) throw new Error("The response ended before the answer was complete. Try again.");
  } finally {
    signal?.removeEventListener("abort", forwardAbort);
    clearTimeout(timer);
  }
}

/* ------------------------- sidebar ------------------------- */
function isMobile() { return window.matchMedia("(max-width: 960px)").matches; }

/* Keep the app sized to the real visible viewport when the mobile keyboard
   opens, without breaking pinch-zoom. */
function syncViewportHeight() {
  const vv = window.visualViewport;
  if (!vv || !isMobile() || Math.abs(vv.scale - 1) > 0.01) {
    document.documentElement.style.removeProperty("--app-height");
  } else {
    document.documentElement.style.setProperty("--app-height", Math.round(vv.height) + "px");
  }
  requestAnimationFrame(() => {
    syncComposerHeight();
    if (!els.messages.hidden && nearBottom()) scrollToBottom();
  });
}

function setSidebar(open) {
  const mobile = isMobile();
  els.sidebar.classList.toggle("collapsed", !open);
  if (!mobile) {
    els.openSidebar.hidden = open;
    els.expandSidebar.hidden = open;
    els.sidebar.inert = false;
    els.sidebar.removeAttribute("aria-hidden");
    els.openSidebar.setAttribute("aria-expanded", "true");
  } else {
    els.sidebar.inert = !open;
    els.sidebar.setAttribute("aria-hidden", open ? "false" : "true");
    els.openSidebar.setAttribute("aria-expanded", open ? "true" : "false");
    const main = document.querySelector(".main");
    if (main) main.inert = open;
    if (open) {
      requestAnimationFrame(() => {
        if (!els.sidebar.inert) els.newChatBtn?.focus({ preventScroll: true });
      });
    } else if (els.sidebar.contains(document.activeElement) || document.activeElement === document.body) {
      els.openSidebar.focus({ preventScroll: true });
    }
  }
}

function closeSidebarOnSwipe() {
  let start = null;
  els.sidebar.addEventListener("touchstart", (event) => {
    if (!isMobile() || event.touches.length !== 1) return;
    const touch = event.touches[0];
    start = { x: touch.clientX, y: touch.clientY };
  }, { passive: true });
  els.sidebar.addEventListener("touchend", (event) => {
    if (!start || !isMobile()) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    start = null;
    if (dx < -56 && Math.abs(dx) > Math.abs(dy) * 1.25) setSidebar(false);
  }, { passive: true });
}

function groupLabel(date) {
  const d = new Date(date);
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = d.getTime();
  if (t >= start) return "Today";
  if (t >= start - 86400000) return "Yesterday";
  if (t >= start - 7 * 86400000) return "Previous 7 days";
  if (t >= start - 30 * 86400000) return "Previous 30 days";
  return "Older";
}

function renderChatList() {
  const query = els.searchChats.value.trim().toLowerCase();
  const chats = [...state.chats]
    .filter((c) => !query || c.title.toLowerCase().includes(query) || c.messages.some((m) => m.content.toLowerCase().includes(query)))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  els.chatList.innerHTML = "";
  if (!chats.length) {
    els.chatList.innerHTML = `<p class="no-results">${query ? "No chats match your search." : "No conversations yet. Start a new chat!"}</p>`;
    return;
  }

  let lastGroup = null;
  for (const chat of chats) {
    const label = groupLabel(chat.updatedAt);
    if (label !== lastGroup) {
      const group = document.createElement("div");
      group.className = "chat-group";
      group.innerHTML = `<p class="group-label">${label}</p>`;
      els.chatList.appendChild(group);
      lastGroup = label;
    }
    const row = document.createElement("div");
    row.className = "chat-item" + (chat.id === state.currentId ? " active" : "");
    row.dataset.chatId = chat.id;
    row.innerHTML = `
      <button type="button" class="chat-open">
        <svg class="chat-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5 8 8 0 0 1-3.2-.7L4 20l1.6-4.6A7.5 7.5 0 1 1 20 11.5Z"/></svg>
        <span class="chat-title">${escapeHTML(chat.title)}</span>
      </button>
      <button type="button" class="chat-delete" title="Delete chat" aria-label="Delete ${escapeHTML(chat.title)}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 7h16M9 7V5h6v2m-8 0 1 13h8l1-13"/></svg>
      </button>`;
    els.chatList.appendChild(row);
  }
}

/* ------------------------- messages ------------------------- */
function renderMessages() {
  const chat = currentChat();
  updateShareAvailability();
  if (!chat || !chat.messages.length) {
    els.welcome.hidden = false;
    els.messages.hidden = true;
    els.messages.innerHTML = "";
    updateScrollLatest();
    return;
  }
  els.welcome.hidden = true;
  els.messages.hidden = false;
  els.messages.innerHTML = "";
  chat.messages.forEach((msg) => els.messages.appendChild(buildMessage(msg)));
  scrollToBottom();
}

function buildMessage(msg, streaming = false) {
  const wrap = document.createElement("div");
  wrap.className = "message " + msg.role;

  const avatar = document.createElement("div");
  avatar.className = "msg-avatar";
  if (msg.role === "user") avatar.textContent = "S";

  const body = document.createElement("div");
  body.className = "msg-body";
  body.dataset.raw = msg.content;
  body.innerHTML = `
    <div class="msg-name">${msg.role === "user" ? "You" : escapeHTML(msg.model || state.model)}</div>
    <div class="msg-text">${msg.role === "user" ? formatInlineText(msg.content) : formatText(msg.content, streaming)}</div>
    ${msg.role === "assistant" && !streaming ? `
    <div class="msg-actions">
      <button data-action="copy" title="Copy" aria-label="Copy response"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg></button>
      <button data-action="regenerate" title="Regenerate" aria-label="Regenerate response"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M20 11a8 8 0 1 1-2.3-5.7M20 4v5h-5"/></svg></button>
    </div>` : ""}`;

  wrap.append(avatar, body);
  return wrap;
}

function scrollToBottom(smooth = false) {
  requestAnimationFrame(() => {
    els.conversation.scrollTo({
      top: els.conversation.scrollHeight,
      behavior: smooth ? "smooth" : "auto",
    });
    updateScrollLatest();
  });
}

function nearBottom() {
  const c = els.conversation;
  return c.scrollHeight - c.scrollTop - c.clientHeight < 96;
}

function updateScrollLatest() {
  if (!els.scrollLatest) return;
  els.scrollLatest.hidden = els.messages.hidden || nearBottom();
}

function setStatus(text, tone = "ready") {
  if (els.statusText) els.statusText.textContent = text;
  if (els.statusPill) els.statusPill.dataset.state = tone;
}

function updateShareAvailability() {
  if (!els.shareBtn) return;
  const chat = currentChat();
  const canShare = Boolean(chat && chat.messages.length);
  els.shareBtn.disabled = !canShare;
  els.shareBtn.title = canShare ? "Share chat" : "Start a chat to share";
  els.shareBtn.setAttribute("aria-label", canShare ? "Share chat" : "Start a chat to share");
}

function setSendMode(streaming) {
  const btn = els.sendBtn;
  if (!btn) return;
  btn.classList.toggle("stopping", streaming);
  btn.setAttribute("aria-label", streaming ? "Stop generating" : "Send message");
  btn.title = streaming ? "Stop generating" : "Send message";
}

function openChat(id) {
  closeHumanizer();
  closeAdminView();
  state.currentId = id;
  if (els.shareModal.open) els.shareModal.close();
  renderMessages();
  renderChatList();
  if (isMobile()) setSidebar(false);
}

function newChat() {
  closeHumanizer();
  closeAdminView();
  if (!ownsSession()) return;
  state.currentId = null;
  if (els.shareModal.open) els.shareModal.close();
  renderMessages();
  renderChatList();
  if (isMobile()) setSidebar(false);
  else els.promptInput.focus();
}

function ensureChat() {
  if (state.currentId) return currentChat();
  const chat = {
    id: uid(), title: "New conversation", model: DEFAULT_MODEL_NAME,
    messages: [], createdAt: Date.now(), updatedAt: Date.now(),
  };
  state.chats.push(chat);
  state.currentId = chat.id;
  return chat;
}

/* ------------------------- image generation ------------------------- */
/* Ask the server for a branded image URL. The server checks bans and
   returns a same-origin link to the image proxy, so no provider ever
   reaches the browser. */
async function generateImage(prompt, size, signal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  const forwardAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", forwardAbort, { once: true });
  }

  let response;
  try {
    const headers = { "Content-Type": "application/json" };
    try {
      const token = await window.SHIVANSHAI_DB?.getAccessToken?.();
      if (token) headers.Authorization = `Bearer ${token}`;
    } catch { /* guest or storage unavailable */ }
    response = await fetch("/api/image", {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt,
        size,
        deviceId: window.SHIVANSHAI_PREFS?.deviceId || "",
      }),
      signal: controller.signal,
    });
  } catch (error) {
    throw Object.assign(
      new Error(
        error?.name === "AbortError"
          ? "The image took too long. Try again."
          : "Couldn't reach the image service. Try again."
      ),
      { name: error?.name || "Error" }
    );
  } finally {
    signal?.removeEventListener("abort", forwardAbort);
  }

  let data = {};
  try { data = await response.json(); } catch { /* non-JSON error */ }

  if (!response.ok) {
    const error = new Error(data?.error || `The image service returned ${response.status}.`);
    error.status = response.status;
    error.code = data?.code || "";
    error.retryAfterMs = Number(data?.retryAfterMs) || 0;
    throw error;
  }
  if (!data?.url) throw new Error("The image service didn't return an image.");
  return data;
}

/* Load the generated image before showing it, so a failure becomes a
   friendly message instead of a broken picture in the transcript. */
function preloadImage(url, signal) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let settled = false;

    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const onAbort = () => {
      img.src = "";
      const error = new Error("Stopped.");
      error.name = "AbortError";
      finish(reject, error);
    };

    img.onload = () => finish(resolve);
    img.onerror = () =>
      finish(reject, new Error("The image couldn't be generated. Try again."));

    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    img.src = url;
  });
}

/* ------------------------- sending + streaming ------------------------- */
/* A plain "make me an image" typed in chat mode should paint, not make
   the model invent a picture link. Only obvious, imperative requests
   match, and questions about images are left to chat. */
const IMAGE_REQUEST = new RegExp(
  "^(?:hey\\s+shivanshai[,!]?\\s*)?(?:please\\s+)?" +
    "(?:can\\s+you\\s+|could\\s+you\\s+|would\\s+you\\s+)?" +
    "(?:" +
      "(?:make|create|generate|render|produce|design)\\b[^\\n]{0,80}\\b" +
        "(?:image|picture|pic|photo|photograph|illustration|drawing|painting|" +
        "art|artwork|poster|wallpaper|logo|icon|avatar|sticker|portrait|landscape|scene)\\b" +
      "|(?:draw|paint|sketch)\\s+(?:me\\s+)?(?:a|an|the|this|that)\\b" +
      "|(?:give|show)\\s+me\\s+(?:a\\s+|an\\s+|the\\s+)?(?:image|picture|pic|photo|" +
        "illustration|drawing|poster|logo|wallpaper)\\b" +
      "|(?:an?\\s+)?(?:image|picture|photo|illustration|drawing|painting|" +
        "poster|logo|wallpaper|portrait|landscape)\\s+of\\b" +
      "|(?:i\\s+(?:want|need)|i'd\\s+like)\\s+(?:an?\\s+)?(?:image|picture|" +
        "photo|illustration|drawing|poster|logo|wallpaper|portrait|landscape)\\b" +
    ")",
  "i"
);
const IMAGE_TALK = /\b(?:image|picture)\s+(?:generation|model|models|api|prompt|prompts|pipeline|code|script|editor|gallery|button|format|file|quality|size)\b/i;
const NOT_AN_IMAGE = /^draw\s+a\s+conclusion\b/i;

function looksLikeImageRequest(text) {
  const value = String(text || "").trim();
  if (!value || value.length > 400) return false;
  if (/^(?:how|what|why|when|where|who|which|explain|describe|tell\s+me\s+about)\b/i.test(value)) {
    return false;
  }
  if (IMAGE_TALK.test(value) || NOT_AN_IMAGE.test(value)) return false;
  return IMAGE_REQUEST.test(value);
}

/* The size is inferred from the words, since there is no image mode. */
function imageSizeFor(text) {
  const value = String(text || "");
  if (/\b(?:wide|landscape|widescreen|panorama|panoramic|banner|16\s*:\s*9)\b/i.test(value)) {
    return "wide";
  }
  if (/\b(?:tall|portrait|vertical|9\s*:\s*16)\b/i.test(value)) {
    return "tall";
  }
  return "square";
}

function sendPrompt(text, options = {}) {
  if (!ownsSession()) return;
  const prompt = text.trim();
  if (!prompt || state.streaming) return;
  if (voice.recorder) stopRecording({ discard: true });
  if (state.usageUntil > Date.now()) {
    applyUsageLock();
    toast("ShivanshAI usage over — wait for the reset.");
    return;
  }
  if (options.image === true || looksLikeImageRequest(prompt)) {
    sendImagePrompt(prompt, options.size || imageSizeFor(prompt), options);
    return;
  }

  const chat = ensureChat();
  chat.messages.push({ id: options.userId || uid(), role: "user", content: prompt });
  if (chat.messages.length === 1) {
    chat.title = prompt.length > 42 ? prompt.slice(0, 40).trim() + "…" : prompt;
  }
  chat.updatedAt = Date.now();
  persist();
  renderMessages();
  renderChatList();
  els.promptInput.value = "";
  autoResize();
  updateSendBtn();

  state.streaming = true;
  state.stopped = false;
  state.abort = new AbortController();
  setSendMode(true);
  setStatus("Thinking…", "busy");
  updateSendBtn();

  const model = DEFAULT_MODEL_NAME; chat.model = DEFAULT_MODEL_NAME; state.model = DEFAULT_MODEL_NAME;
  const assistantMsg = { id: options.replyId || uid(), role: "assistant", content: "", model };
  chat.messages.push(assistantMsg);

  // Everything said so far, minus the empty placeholder above.
  const history = chat.messages
    .filter((msg) => (msg.role === "user" || msg.role === "assistant") && msg.content)
    .map((msg) => ({
      role: msg.role,
      content: msg.content,
    }));

  els.messages.hidden = false;
  els.welcome.hidden = true;

  const thinking = document.createElement("div");
  thinking.className = "message assistant";
  thinking.innerHTML = `
    <div class="msg-avatar"></div>
    <div class="msg-body"><div class="msg-name">${escapeHTML(model)}</div><div class="thinking-dots"><span></span><span></span><span></span></div></div>`;
  els.messages.appendChild(thinking);
  scrollToBottom();

  let bubble = null;
  let target = null;
  let lastPaint = 0;
  let paintTimer = null;

  const paint = (final = false) => {
    if (!target) return;
    const pinned = nearBottom();
    target.innerHTML = formatText(assistantMsg.content, !final);
    if (pinned) scrollToBottom();
    updateScrollLatest();
  };

  const schedulePaint = () => {
    if (!target) return;
    const now = performance.now();
    if (now - lastPaint >= 50) {
      lastPaint = now;
      paint();
    } else if (!paintTimer) {
      paintTimer = setTimeout(() => {
        paintTimer = null;
        lastPaint = performance.now();
        paint();
      }, 50);
    }
  };

  const mount = () => {
    if (bubble) return;
    thinking.remove();
    bubble = buildMessage(assistantMsg, true);
    els.messages.appendChild(bubble);
    target = bubble.querySelector(".msg-text");
    scrollToBottom();
  };

  const settle = (finalContent) => {
    clearTimeout(paintTimer);
    paintTimer = null;
    if (finalContent !== undefined) assistantMsg.content = finalContent;

    const finalBubble = buildMessage(assistantMsg);
    if (bubble) bubble.replaceWith(finalBubble);
    else {
      thinking.remove();
      els.messages.appendChild(finalBubble);
    }
    bubble = finalBubble;

    scrollToBottom();
    chat.updatedAt = Date.now();
    persist(chat);
    state.streaming = false;
    state.abort = null;
    state.stopped = false;
    setSendMode(false);
    setStatus("Ready");
    updateSendBtn();
    if (!state.usageUntil) els.promptInput.focus();
  };

  (async () => {
    try {
      await streamAssistant(history, model, (delta) => {
        assistantMsg.content += delta;
        mount();
        schedulePaint();
      }, state.abort.signal);

      if (!assistantMsg.content.trim()) {
        settle("**No answer came back.** Try asking again.");
        return;
      }
      settle();
    } catch (error) {
      if (state.stopped) {
        settle(assistantMsg.content.trim() ? assistantMsg.content : "**Stopped.**");
        return;
      }

      if (error?.code === "banned") {
        window.location.replace("banned.html");
        return;
      }

      if (error?.code === "session_invalid") {
        toast("Your session expired — sign in again");
        window.location.replace("signup.html?mode=login&next=app.html");
        return;
      }

      if (error?.status === 429) {
        const wait = Math.max(1000, Number(error.retryAfterMs) || 60_000);
        applyUsageLock(Date.now() + wait);
        settle(
          `**ShivanshAI usage over — reset in: ${formatCountdown(wait)}.**\n\n` +
            "You've hit the model's rate limit. Messaging unlocks automatically when it resets."
        );
        toast(`ShivanshAI usage over — reset in: ${formatCountdown(wait)}`);
        return;
      }

      const message = error?.message || "Something went wrong.";
      if (assistantMsg.content.trim()) {
        toast(message);
        settle(assistantMsg.content + "\n\n**Reply interrupted. Regenerate to retry.**");
      } else {
        settle(`**I couldn't answer that one.**\n\n${message}`);
        toast(message);
      }
    }
  })();
}

/* Image requests: one prompt in, one generated picture back. It shares the
   streaming/stop state so the same send button cancels the request. */
async function sendImagePrompt(prompt, size = "square", options = {}) {
  const chat = ensureChat();
  chat.messages.push({ id: options.userId || uid(), role: "user", content: prompt });
  if (chat.messages.length === 1) {
    chat.title = prompt.length > 42 ? prompt.slice(0, 40).trim() + "…" : prompt;
  }
  chat.updatedAt = Date.now();
  persist();
  renderMessages();
  renderChatList();
  els.promptInput.value = "";
  autoResize();
  updateSendBtn();

  state.streaming = true;
  state.stopped = false;
  state.abort = new AbortController();
  setSendMode(true);
  setStatus("Creating image…", "busy");
  updateSendBtn();

  const assistantMsg = { id: options.replyId || uid(), role: "assistant", content: "", model: "ShivanshAI Image" };
  chat.messages.push(assistantMsg);

  els.messages.hidden = false;
  els.welcome.hidden = true;

  const thinking = document.createElement("div");
  thinking.className = "message assistant";
  thinking.innerHTML = `
    <div class="msg-avatar"></div>
    <div class="msg-body"><div class="msg-name">ShivanshAI Image</div><div class="thinking-dots"><span></span><span></span><span></span></div></div>`;
  els.messages.appendChild(thinking);
  scrollToBottom();

  const settle = (content) => {
    if (content !== undefined) assistantMsg.content = content;
    const bubble = buildMessage(assistantMsg);
    thinking.replaceWith(bubble);
    scrollToBottom();
    chat.updatedAt = Date.now();
    persist(chat);
    state.streaming = false;
    state.abort = null;
    state.stopped = false;
    setSendMode(false);
    setStatus("Ready");
    updateSendBtn();
    if (!state.usageUntil) els.promptInput.focus();
  };

  try {
    const result = await generateImage(prompt, size, state.abort.signal);
    await preloadImage(result.url, state.abort.signal);
    const alt = prompt.replace(/[\[\]\n\r]/g, " ").slice(0, 200).trim() || "Generated image";
    settle(`![${alt}](${result.url})`);
  } catch (error) {
    if (state.stopped || error?.name === "AbortError") {
      settle("**Stopped.**");
      return;
    }

    if (error?.code === "banned") {
      window.location.replace("banned.html");
      return;
    }

    if (error?.code === "session_invalid") {
      toast("Your session expired — sign in again");
      window.location.replace("signup.html?mode=login&next=app.html");
      return;
    }

    if (error?.status === 429) {
      const wait = Math.max(1000, Number(error.retryAfterMs) || 60_000);
      settle(
        `**The image service is busy — try again in ${formatCountdown(wait)}.**\n\n` +
          "Images unlock automatically when the service is ready."
      );
      toast(`Image service busy — try again in ${formatCountdown(wait)}`);
      return;
    }

    const message = error?.message || "Something went wrong.";
    settle(`**I couldn't create that image.**\n\n${message}`);
    toast(message);
  }
}

function syncComposerHeight() {
  const area = document.querySelector(".composer-area");
  const main = document.querySelector(".main");
  if (!area || !main) return;
  main.style.setProperty("--composer-h", Math.ceil(area.getBoundingClientRect().height) + "px");
}

function autoResize() {
  const maxHeight = isMobile() ? 124 : 180;
  els.promptInput.style.height = "auto";
  els.promptInput.style.height = Math.min(els.promptInput.scrollHeight, maxHeight) + "px";
  syncComposerHeight();
}

function updateSendBtn() {
  els.sendBtn.disabled = !ownsSession() || (state.streaming
    ? false
    : state.usageUntil > Date.now() || !els.promptInput.value.trim());
}

function stopStreaming() {
  if (!state.streaming) return;
  state.stopped = true;
  state.abort?.abort();
  setStatus("Stopped");
  toast("Stopped generating");
}

/* ------------------------- share links ------------------------- */
const share = {
  chatId: null,
  share: null,
  busy: false,
};

function shareLinkFor(token) {
  return new URL("share.html?t=" + encodeURIComponent(token), window.location.href).href;
}

function shareErrorText(err) {
  const message = err?.message || err?.error_description || String(err || "");
  if (/does not exist|schema cache|42P01|PGRST202|could not find the function/i.test(message)) {
    return "Sharing isn't set up in the database yet. Run supabase-share.sql in Supabase, then try again.";
  }
  if (/row-level security|permission denied|new row violates/i.test(message)) {
    return "Your account doesn't have permission to share this chat. Make sure you're signed in and the chat has been saved.";
  }
  return message || "Something went wrong. Try again.";
}

function showShareState(which) {
  els.shareAuth.hidden = which !== "auth";
  els.shareEmpty.hidden = which !== "empty";
  els.shareWorkspace.hidden = which !== "workspace";
}

function setShareStatus(text, tone = "") {
  els.shareStatus.textContent = text || "";
  els.shareStatus.dataset.tone = tone;
}

function expiryValueFor(active) {
  if (!active?.expiresAt) return "never";
  const days = Math.max(0, (active.expiresAt - Date.now()) / 86400000);
  if (days <= 1.5) return "1";
  if (days <= 10) return "7";
  return "30";
}

function expiryFromValue(value) {
  if (value === "never") return null;
  const days = Number(value);
  return Date.now() + Math.max(1, days) * 86400000;
}

function syncShareControls() {
  const active = share.share;
  const hasLink = Boolean(active?.token);
  els.shareLinkInput.value = hasLink ? shareLinkFor(active.token) : "";
  els.shareCopyBtn.disabled = !hasLink || share.busy;
  els.shareRevokeRow.hidden = !hasLink;
  els.shareCreateBtn.disabled = share.busy;
  els.shareCreateBtn.textContent = share.busy ? "Working…" : hasLink ? "Update expiry" : "Create link";
  if (hasLink && !share.busy) els.shareExpiry.value = expiryValueFor(active);
}

async function copyShareLink() {
  const value = els.shareLinkInput.value;
  if (!value) return false;
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    try {
      els.shareLinkInput.focus();
      els.shareLinkInput.select();
      return document.execCommand("copy");
    } catch { return false; }
  }
}

async function openShareDialog() {
  const chat = currentChat();
  share.chatId = chat && chat.messages.length ? chat.id : null;
  share.share = null;
  share.busy = false;

  if (!els.shareModal.open) els.shareModal.showModal();

  const db = window.SHIVANSHAI_DB;
  if (!db?.isReady?.()) {
    showShareState("auth");
    return;
  }

  await db.ready();
  if (!db.isSignedIn()) {
    showShareState("auth");
    return;
  }
  if (!share.chatId) {
    showShareState("empty");
    return;
  }

  showShareState("workspace");
  els.shareLinkInput.value = "";
  els.shareCopyBtn.disabled = true;
  els.shareRevokeRow.hidden = true;
  els.shareCreateBtn.disabled = true;
  els.shareCreateBtn.textContent = "Loading…";
  setShareStatus("Checking for an existing link…");

  try {
    share.share = await db.getChatShare(share.chatId);
    syncShareControls();
    if (share.share) {
      setShareStatus(
        share.share.expiresAt
          ? `Active · expires ${new Date(share.share.expiresAt).toLocaleString()}`
          : "Active · never expires",
        "ok"
      );
    } else {
      setShareStatus("");
    }
  } catch (err) {
    els.shareCreateBtn.disabled = false;
    els.shareCreateBtn.textContent = "Create link";
    setShareStatus(shareErrorText(err), "error");
    console.warn("ShivanshAI share: could not load link", err);
  }
}

async function saveChatShare() {
  if (share.busy || !share.chatId) return;
  const db = window.SHIVANSHAI_DB;
  if (!db?.isSignedIn?.()) {
    showShareState("auth");
    return;
  }

  const chat = state.chats.find((c) => c.id === share.chatId);
  if (!chat) {
    setShareStatus("This conversation is no longer available.", "error");
    return;
  }

  share.busy = true;
  syncShareControls();
  setShareStatus("Saving the conversation and link…");

  try {
    // Make sure the chat and its messages exist in the database before the
    // share row snapshots them (the local mirror may still be debouncing).
    if (!ownsSession() || state.streaming) throw new Error("Wait for your chat to finish syncing.");
    await saving;
    if (chat.pending) await enqueueSave([chat]);
    const expiresAt = expiryFromValue(els.shareExpiry.value);
    share.share = share.share
      ? await db.updateChatShare(share.share.id, expiresAt)
      : await db.createChatShare(share.chatId, expiresAt);

    if (!share.share?.token) throw new Error("The share link wasn't created. Try again.");
    syncShareControls();
    const copied = await copyShareLink();
    const when = share.share.expiresAt
      ? `It expires ${new Date(share.share.expiresAt).toLocaleString()}.`
      : "It never expires.";
    setShareStatus(copied ? `Link ready and copied. ${when}` : `Link ready. ${when} Copy it above.`, "ok");
    if (copied) toast("Share link copied");
  } catch (err) {
    setShareStatus(shareErrorText(err), "error");
    console.warn("ShivanshAI share: could not save link", err);
  } finally {
    share.busy = false;
    syncShareControls();
  }
}

async function revokeChatShare() {
  if (share.busy || !share.share) return;
  const db = window.SHIVANSHAI_DB;
  share.busy = true;
  syncShareControls();
  setShareStatus("Revoking the link…");

  try {
    await db.revokeChatShare(share.share.id);
    share.share = null;
    setShareStatus("Link revoked. Anyone who had it will see that it is no longer available.", "ok");
    toast("Share link revoked");
  } catch (err) {
    setShareStatus(shareErrorText(err), "error");
    console.warn("ShivanshAI share: could not revoke link", err);
  } finally {
    share.busy = false;
    syncShareControls();
  }
}

/* ------------------------- events ------------------------- */
els.composer.addEventListener("submit", (e) => {
  e.preventDefault();
  if (state.streaming) {
    stopStreaming();
    return;
  }
  sendPrompt(els.promptInput.value);
});

els.promptInput.addEventListener("input", () => { autoResize(); updateSendBtn(); });
els.promptInput.addEventListener("focus", () => {
  if (!isMobile()) return;
  setTimeout(() => {
    syncComposerHeight();
    if (nearBottom()) scrollToBottom();
  }, 320);
});
els.promptInput.addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  const touchKeyboard = window.matchMedia("(pointer: coarse)").matches;
  if (e.key === "Enter" && !e.shiftKey && !touchKeyboard) {
    e.preventDefault();
    sendPrompt(els.promptInput.value);
  }
});

els.suggestions.addEventListener("click", (e) => {
  const card = e.target.closest(".suggestion-card");
  if (!card) return;
  if (state.usageUntil > Date.now()) {
    applyUsageLock();
    toast("ShivanshAI usage over — wait for the reset.");
    return;
  }
  els.promptInput.value = card.dataset.prompt;
  autoResize();
  updateSendBtn();
  sendPrompt(card.dataset.prompt);
});

els.newChatBtn.addEventListener("click", newChat);

/* ------------------------- AI humanizer view ------------------------- */
const HUMANIZER_WIDGET_ID = "9abdabcd3fcb48a0af4acecf5269b2cf";
const HUMANIZER_ORIGIN = "https://widgets.cleverhumanizer.ai";
let humanizerAbort;

function humanizerTheme() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

/* Load Clever directly in a sandboxed cross-origin frame. */
function mountHumanizer(theme) {
  const mount = els.humanizerMount;
  if (!mount) return;
  humanizerAbort?.abort();
  humanizerAbort = new AbortController();
  const { signal } = humanizerAbort;
  els.humanizerStatus.textContent = "Loading AI Humanizer…";
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const channel = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  const frame = document.createElement("iframe");
  frame.title = "Clever AI Humanizer";
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox");
  frame.setAttribute("allow", "clipboard-write");
  frame.referrerPolicy = "origin";
  frame.dataset.theme = theme;
  const send = (message) => frame.contentWindow?.postMessage({ ...message, channel }, HUMANIZER_ORIGIN);
  frame.addEventListener("load", () => {
    send({ type: "clever:init", scheme: theme });
  }, { signal });
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.origin !== HUMANIZER_ORIGIN || event.source !== frame.contentWindow || data?.channel !== channel) return;
    if (data.type === "clever:credit" && Array.isArray(data.rects)) {
      const box = frame.getBoundingClientRect();
      const host = els.humanizerView.getBoundingClientRect();
      const scale = frame.clientWidth ? box.width / frame.clientWidth : 1;
      let report = { scale, offscreen: false, cropped: false, covered: false, masked: false, hidden: false, opacity: 1, filter: "" };
      for (let node = frame; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        report.opacity *= Number(style.opacity);
        if (style.display === "none" || style.visibility === "hidden") report.hidden = true;
        if (style.maskImage !== "none" || style.clipPath !== "none") report.masked = true;
        if (style.filter !== "none") report.filter += style.filter + " ";
      }
      for (const rect of data.rects.slice(0, 10)) {
        if (![rect?.x, rect?.y, rect?.width, rect?.height].every(Number.isFinite)) continue;
        const x = box.left + scale * (rect.x + rect.width / 2);
        const y = box.top + scale * (rect.y + rect.height / 2);
        if (x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) report.offscreen = true;
        else if (x < host.left || x > host.right || y < host.top || y > host.bottom) report.cropped = true;
        else if (document.elementFromPoint(x, y) !== frame) report.covered = true;
      }
      send({ type: "clever:host", report });
      return;
    }
    if (data.type !== "clever:resize" || !Number.isFinite(data.height) || data.height < 100 || data.height > 20000) return;
    clearTimeout(timer);
    frame.hidden = false;
    frame.style.height = `${data.height}px`;
    frame.style.opacity = "1";
    els.humanizerStatus.textContent = "";
  }, { signal });
  const timer = setTimeout(() => {
    if (!frame.isConnected) return;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry";
    retry.addEventListener("click", () => mountHumanizer(theme), { once: true });
    const link = document.createElement("a");
    link.href = "https://cleverhumanizer.ai/";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "open Clever AI";
    frame.hidden = true;
    els.humanizerStatus.replaceChildren("AI Humanizer could not load. ", retry, " or ", link, ".");
  }, 12000);
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  frame.style.opacity = "0";
  frame.style.height = "540px";
  frame.src = `${HUMANIZER_ORIGIN}/embed/${HUMANIZER_WIDGET_ID}?theme=${theme}`;
  mount.replaceChildren(frame);
}

function openHumanizer() {
  const main = document.querySelector(".main");
  if (!main) return;
  if (adminOpen) closeAdminView();
  main.classList.add("view-humanizer");
  els.humanizerView.hidden = false;
  els.humanizerBtn?.classList.add("active");
  els.humanizerBtn?.setAttribute("aria-pressed", "true");

  const theme = humanizerTheme();
  if (els.humanizerMount && (!els.humanizerMount.querySelector("iframe") || els.humanizerMount.dataset.theme !== theme)) {
    els.humanizerMount.dataset.theme = theme;
    mountHumanizer(theme);
  }
  if (isMobile()) setSidebar(false);
}

function closeHumanizer() {
  const main = document.querySelector(".main");
  if (!main) return;
  humanizerAbort?.abort();
  els.humanizerMount.replaceChildren();
  els.humanizerStatus.textContent = "";
  main.classList.remove("view-humanizer");
  els.humanizerView.hidden = true;
  els.humanizerBtn?.classList.remove("active");
  els.humanizerBtn?.setAttribute("aria-pressed", "false");
}

els.humanizerBack.addEventListener("click", closeHumanizer);
els.humanizerBtn?.addEventListener("click", () => {
  if (!els.humanizerView.hidden) { closeHumanizer(); return; }
  if (voice.recorder) stopRecording({ discard: true });
  openHumanizer();
  els.humanizerBack.focus();
});

/* ------------------------- owner console view ------------------------- */
let adminOpen = false;

function isAdminRoute() {
  return new URLSearchParams(window.location.search).get("view") === "admin";
}

function adminViewUrl(open) {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set("view", "admin");
  else url.searchParams.delete("view");
  return url.pathname + url.search + url.hash;
}

function openAdminView({ push = true } = {}) {
  if (adminOpen || !els.adminView) return;
  closeHumanizer();
  if (voice.recorder) stopRecording({ discard: true });
  adminOpen = true;
  document.querySelector(".main")?.classList.add("view-admin");
  els.adminView.hidden = false;
  els.adminView.scrollTop = 0;
  els.adminLink?.classList.add("active");
  els.adminLink?.setAttribute("aria-current", "page");
  document.title = "Admin console — ShivanshAI";
  if (push) history.pushState({ view: "admin" }, "", adminViewUrl(true));
  window.SHIVANSHAI_ADMIN?.open?.({ onExit: () => closeAdminView() });
  if (isMobile()) setSidebar(false);
}

function closeAdminView({ push = true } = {}) {
  if (!adminOpen) return;
  adminOpen = false;
  document.querySelector(".main")?.classList.remove("view-admin");
  if (els.adminView) els.adminView.hidden = true;
  els.adminLink?.classList.remove("active");
  els.adminLink?.removeAttribute("aria-current");
  document.title = "ShivanshAI — Chat";
  window.SHIVANSHAI_ADMIN?.close?.();
  if (push) {
    if (history.state?.view === "admin") history.back();
    else history.replaceState({}, "", adminViewUrl(false));
  }
  if (isMobile()) setSidebar(false);
}

els.adminLink?.addEventListener("click", (event) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  openAdminView({ push: !adminOpen });
});

window.addEventListener("popstate", () => {
  if (isAdminRoute() && !adminOpen) openAdminView({ push: false });
  else if (!isAdminRoute() && adminOpen) closeAdminView({ push: false });
});

const BROWSER_USE_SUB = "Download the ShivanshAI extension, load it in Chrome, then connect it to your account.";

function needsDesktopForBrowserUse() {
  return window.matchMedia("(pointer: coarse)").matches || window.innerWidth <= 640;
}

function openBrowserUseModal() {
  closeHumanizer();
  if (isMobile()) setSidebar(false);
  const computerRequired = needsDesktopForBrowserUse();
  if (els.browserUseTitle) els.browserUseTitle.textContent = computerRequired ? "Browser Use needs a computer" : "Browser Use";
  if (els.browserUseSub) {
    els.browserUseSub.textContent = computerRequired
      ? "This feature runs in desktop Chrome."
      : BROWSER_USE_SUB;
  }
  if (els.browserUseMobileNotice) els.browserUseMobileNotice.hidden = !computerRequired;
  if (els.browserUseDesktopContent) els.browserUseDesktopContent.hidden = computerRequired;

  els.browserUseModal?.showModal?.();
  if (computerRequired) {
    els.browserUseMobileDismiss?.focus({ preventScroll: true });
    return;
  }
  if (els.browserUseStatus) {
    els.browserUseStatus.textContent = extensionPresent
      ? "Extension detected. Click Connect extension."
      : "Checking for extension...";
  }
  // Ping so the content script (if present) announces itself.
  window.postMessage({ source: "shivanshai-web", type: "ping-extension" }, window.location.origin);
  setTimeout(() => {
    if (!els.browserUseStatus || computerRequired) return;
    if (extensionPresent) {
      els.browserUseStatus.textContent = "Extension detected. Click Connect extension.";
    } else if (els.browserUseStatus.textContent === "Checking for extension...") {
      els.browserUseStatus.textContent = "Extension not detected yet. Install/reload the extension, reload this page, then try again.";
    }
  }, 1200);
}
function closeBrowserUseModal() { els.browserUseModal?.close?.(); }

let extensionPresent = false;
window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  const data = event.data || {};
  if (data.source === "shivanshai-extension" && data.type === "extension-present") {
    extensionPresent = true;
    if (els.browserUseStatus && els.browserUseModal?.open && !els.browserUseDesktopContent?.hidden && !/Connecting|connected/i.test(els.browserUseStatus.textContent || "")) {
      els.browserUseStatus.textContent = "Extension detected. Click Connect extension.";
    }
  }
});

function connectExtensionFromWebsite() {
  if (els.browserUseStatus) els.browserUseStatus.textContent = "Connecting extension...";
  const hasAccountSession = (() => {
    try {
      const s = JSON.parse(localStorage.getItem("shivanshai.session.v1") || "null");
      return Boolean(s && s.provider && s.provider !== "guest");
    } catch { return false; }
  })();
  if (!hasAccountSession) {
    window.location.href = "signup.html?next=" + encodeURIComponent("app.html?connectExtension=1");
    return;
  }

  let done = false;
  const finish = (ok, message) => {
    if (done) return;
    done = true;
    window.removeEventListener("message", onResult);
    if (els.browserUseStatus) els.browserUseStatus.textContent = message;
    if (ok) toast("Extension connected.");
  };
  const onResult = (event) => {
    if (event.source !== window) return;
    const data = event.data || {};
    if (data.source !== "shivanshai-extension") return;
    if (data.type === "extension-present") {
      extensionPresent = true;
      window.postMessage({ source: "shivanshai-web", type: "connect-extension" }, window.location.origin);
      return;
    }
    if (data.type !== "extension-connect-result") return;
    if (data.ok) {
      finish(true, "Extension connected. Your account is synced.");
    } else if (data.error === "no-session") {
      finish(false, "Signed-in website session not found. Sign in again, then click Connect extension.");
    } else {
      finish(false, "Couldn't connect. Make sure the extension is installed and enabled.");
    }
  };
  window.addEventListener("message", onResult);

  // Ping first (content script announces presence on load; ping catches it if already loaded).
  window.postMessage({ source: "shivanshai-web", type: "ping-extension" }, window.location.origin);
  window.postMessage({ source: "shivanshai-web", type: "connect-extension" }, window.location.origin);
  setTimeout(() => {
    if (!done) window.postMessage({ source: "shivanshai-web", type: "connect-extension" }, window.location.origin);
  }, 800);
  setTimeout(() => {
    if (done) return;
    finish(false, extensionPresent
      ? "Extension was detected but didn't connect. Reload this page and try again."
      : "Extension not detected. Install the extension, reload this website page, then click Connect extension.");
  }, 3500);
}

els.browserUseBtn?.addEventListener("click", openBrowserUseModal);
els.browserUseClose?.addEventListener("click", closeBrowserUseModal);
els.browserUseMobileDismiss?.addEventListener("click", closeBrowserUseModal);
els.browserUseModal?.addEventListener("click", (e) => {
  if (e.target === els.browserUseModal) closeBrowserUseModal();
});
els.browserUseConnectBtn?.addEventListener("click", connectExtensionFromWebsite);

els.chatList.addEventListener("click", async (e) => {
  const del = e.target.closest(".chat-delete");
  if (del) {
    e.stopPropagation();
    const id = del.closest(".chat-item").dataset.chatId;
    const index = state.chats.findIndex((c) => c.id === id);
    if (index < 0) return;
    if (!ownsSession() || state.streaming || del.disabled) return;
    const removed = state.chats[index];
    const userId = owner;
    del.disabled = true;
    revision++;
    try {
      await saving;
      if (!ownsSession() || owner !== userId) return;
      if (userId !== "guest") await account.deleteChat(id, userId);
    } catch {
      del.disabled = false;
      toast("Couldn’t delete the saved chat. Please retry.");
      return;
    }
    if (!ownsSession() || owner !== userId) return;
    revision++;
    state.chats = state.chats.filter(chat => chat.id !== id);
    if (state.currentId === id) state.currentId = null;
    saveChats();
    if (!ownsSession() || owner !== userId) return;
    renderChatList();
    renderMessages();
    toast("Chat deleted", "Undo", () => {
      if (!ownsSession() || owner !== userId || state.chats.some(chat => chat.id === id)) return;
      state.chats.splice(Math.min(index, state.chats.length), 0, removed);
      if (!state.currentId) state.currentId = removed.id;
      persist(removed);
      renderChatList();
      renderMessages();
      toast("Chat restored");
    });
    return;
  }
  const item = e.target.closest(".chat-item");
  if (item) openChat(item.dataset.chatId);
});

els.searchChats.addEventListener("input", renderChatList);

els.collapseSidebar.addEventListener("click", () => setSidebar(false));
els.openSidebar.addEventListener("click", () => setSidebar(true));
els.backdrop.addEventListener("click", () => setSidebar(false));
els.expandSidebar.addEventListener("click", () => setSidebar(true));

// Message actions
els.messages.addEventListener("click", (e) => {
  const btn = e.target.closest(".msg-actions button");
  if (!btn) return;
  const action = btn.dataset.action;
  const message = btn.closest(".message");
  const raw = message?.querySelector(".msg-body")?.dataset.raw;
  const text = raw != null ? raw : message.querySelector(".msg-text").innerText;

  if (action === "copy") {
    navigator.clipboard?.writeText(text).then(() => toast("Copied to clipboard")).catch(() => toast("Copy unavailable"));
  } else if (action === "regenerate") {
    const chat = currentChat();
    if (!chat || state.streaming) return;
    const lastUserIndex = chat.messages.map((m) => m.role).lastIndexOf("user");
    if (lastUserIndex < 0) return;
    const lastUser = chat.messages[lastUserIndex];
    const lastReply = chat.messages[chat.messages.length - 1];
    const wasImage =
      lastReply?.role === "assistant" && /\/api\/image\?/.test(lastReply.content || "");
    const previousSize = /[?&]ar=tall\b/.test(lastReply?.content || "")
      ? "tall"
      : /[?&]ar=wide\b/.test(lastReply?.content || "")
        ? "wide"
        : "square";
    if (!ownsSession() || state.usageUntil > Date.now()) return;
    chat.messages.splice(lastUserIndex);
    chat.updatedAt = Date.now();
    renderMessages();
    els.promptInput.value = lastUser.content;
    autoResize();
    updateSendBtn();
    sendPrompt(lastUser.content, {
      image: wasImage, size: previousSize, userId: lastUser.id,
      replyId: lastReply?.role === "assistant" ? lastReply.id : undefined,
    });
  }
});

// Toolbar / misc
els.themeBtn.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  const prefs = window.SHIVANSHAI_PREFS;
  if (prefs) prefs.setTheme(next);
  else {
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("shivanshai.theme", next); } catch { /* tab only */ }
  }
  if (!els.humanizerView.hidden) {
    els.humanizerMount.dataset.theme = next;
    mountHumanizer(next);
  }
});

els.micBtn.addEventListener("click", () => {
  if (voice.busy || voice.starting) return;
  if (voice.recorder) {
    stopRecording();
    return;
  }
  if (state.streaming) {
    toast("Wait for the current answer to finish.");
    return;
  }
  startRecording();
});

els.scrollLatest?.addEventListener("click", () => {
  scrollToBottom(true);
  updateScrollLatest();
});
els.conversation.addEventListener("scroll", updateScrollLatest, { passive: true });

els.shareBtn.addEventListener("click", openShareDialog);
els.shareClose.addEventListener("click", () => els.shareModal.close());
els.shareModal.addEventListener("click", (e) => {
  if (e.target === els.shareModal) els.shareModal.close();
});
els.shareCopyBtn.addEventListener("click", async () => {
  const copied = await copyShareLink();
  if (copied) {
    toast("Share link copied");
    setShareStatus("Link copied to your clipboard.", "ok");
  } else {
    setShareStatus("Couldn't copy automatically. Select the link and copy it manually.", "error");
  }
});
els.shareCreateBtn.addEventListener("click", saveChatShare);
els.shareRevokeBtn.addEventListener("click", revokeChatShare);

document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    newChat();
  }
  if (e.key === "Escape") {
    if (voice.recorder) stopRecording({ discard: true });
    if (isMobile()) setSidebar(false);
  }
});

let wasMobileLayout = isMobile();
window.addEventListener("resize", () => {
  syncViewportHeight();
  syncComposerHeight();
  restorePromptPlaceholder();
  const mobile = isMobile();
  if (mobile === wasMobileLayout) return;
  wasMobileLayout = mobile;
  setSidebar(!mobile);
});

window.addEventListener("online", () => {
  if (!state.streaming) setStatus("Ready");
});
window.addEventListener("offline", () => {
  if (!state.streaming) setStatus("Offline", "offline");
});

window.addEventListener("pagehide", () => {
  if (voice.recorder) stopRecording({ discard: true });
  flushGuestSync();
});

/* ------------------------- signed-in session in chat ------------------------- */
function applySessionToChat() {
  let session;
  try { session = JSON.parse(localStorage.getItem("shivanshai.session.v1") || "null"); }
  catch { return; }
  if (!session || !session.provider) return;

  const isGuest = session.provider === "guest";
  const initial = (session.name || session.email || "S").charAt(0).toUpperCase();
  const first = (session.name || session.email || "").trim().split(/[\s@]+/)[0];
  const sidebarAvatar = document.querySelector(".user-profile .avatar");
  const name = document.querySelector(".user-meta strong");
  const sub = document.querySelector(".user-meta small");

  if (els.welcomeTitle) {
    const greeting = !isGuest && first && first.length <= 20 ? `, ${first}` : "";
    els.welcomeTitle.textContent = `What can I help with${greeting}?`;
  }

  if (name) name.textContent = session.name || "ShivanshAI user";
  if (sub) {
    sub.textContent = isGuest
      ? "Guest mode — chats saved to this device"
      : session.provider === "google"
        ? "Signed in with Google"
        : "Signed in with email";
  }

  if (isGuest) {
    if (els.userProfile) els.userProfile.title = "Create an account to save your chats across devices";
    if (els.topAvatar) els.topAvatar.setAttribute("aria-label", "Create an account to save your chats");
  }

  if (els.adminLink) {
    const isOwner =
      !isGuest &&
      String(session.email || "").trim().toLowerCase() === "shivanshprint11@gmail.com";
    els.adminLink.hidden = !isOwner;
  }

  [sidebarAvatar, els.topAvatar].forEach((node) => {
    if (!node) return;
    if (session.picture) {
      node.style.backgroundImage = `url("${session.picture}")`;
      node.style.backgroundSize = "cover";
      node.style.backgroundPosition = "center";
      node.textContent = "";
    } else {
      node.textContent = initial;
    }
  });
}

/* ------------------------- moderation ban gate ------------------------- */
async function checkAccountBan() {
  if (banRedirecting) return true;
  let token = "";
  try {
    token = (await window.SHIVANSHAI_DB?.getAccessToken?.()) || "";
  } catch {
    /* fall through: treat as a guest */
  }

  // Signed-in accounts are checked by token; guests are checked by IP
  // and both are checked by this browser's device id.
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
      banRedirecting = true;
      window.location.replace("banned.html");
      return true;
    }
  } catch {
    /* Offline or transient failure: do not lock a working app. */
  }
  return false;
}

/* ------------------------- init ------------------------- */
(function init() {
  const prefs = window.SHIVANSHAI_PREFS;
  const savedTheme = prefs?.getTheme();
  if (savedTheme) prefs.applyTheme(savedTheme);
  else if (window.matchMedia("(prefers-color-scheme: dark)").matches) document.documentElement.dataset.theme = "dark";

  checkAccountBan();
  setInterval(checkAccountBan, 15_000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkAccountBan();
  });
  window.addEventListener("focus", checkAccountBan);

  syncViewportHeight();
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", syncViewportHeight);
    window.visualViewport.addEventListener("scroll", syncViewportHeight);
  }
  if (window.matchMedia("(pointer: coarse)").matches) els.promptInput.setAttribute("enterkeyhint", "enter");
  setSidebar(!isMobile());
  closeSidebarOnSwipe();
  renderChatList();
  renderMessages();
  applyUsageLock();
  updateSendBtn();
  syncComposerHeight();
  setStatus(navigator.onLine === false ? "Offline" : "Ready", navigator.onLine === false ? "offline" : "ready");
  if (window.matchMedia("(pointer: fine)").matches && !state.usageUntil) els.promptInput.focus();

  prefs?.syncFromAccount();
  startHistory();
  if (isAdminRoute()) openAdminView({ push: false });

  // Extension connect flow: website session -> extension side panel.
  const connectRequested = new URLSearchParams(window.location.search).get("connectExtension") === "1";
  if (connectRequested) {
    const hasAccountSession = (() => {
      try {
        const s = JSON.parse(localStorage.getItem("shivanshai.session.v1") || "null");
        return Boolean(s && s.provider && s.provider !== "guest");
      } catch { return false; }
    })();

    if (!hasAccountSession) {
      toast("Sign in to connect your extension...");
      setTimeout(() => {
        window.location.replace("signup.html?next=" + encodeURIComponent("app.html?connectExtension=1"));
      }, 700);
    } else {
      const sendConnect = () => {
        window.postMessage({ source: "shivanshai-web", type: "connect-extension" }, window.location.origin);
      };
      const onExt = (event) => {
        if (event.source !== window) return;
        const data = event.data || {};
        if (data.source !== "shivanshai-extension") return;
        if (data.type === "extension-present") sendConnect();
        if (data.type === "extension-connect-result") {
          if (data.ok) {
            toast("Extension connected. You can close this tab.");
            window.removeEventListener("message", onExt);
          } else if (data.error === "no-session") {
            toast("Sign in first to connect the extension.");
          } else {
            toast("Couldn't connect the extension. Make sure it's installed.");
          }
        }
      };
      window.addEventListener("message", onExt);
      setTimeout(sendConnect, 600);
      setTimeout(sendConnect, 1800);
      setTimeout(sendConnect, 3500);
      toast("Connecting your ShivanshAI extension...");
    }
  }
})();
