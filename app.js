/* =========================================================
   ShivanshAI-1.1 — interface logic

   Answers stream from /api/chat, a serverless proxy that adds
   the Groq key on the server (see api/chat.js). Everything here
   is UI state, persistence, and stream rendering.
   ========================================================= */

const STORAGE_KEY = "shivanshai.chats.v1";
const THEME_KEY = "shivanshai.theme";
const USAGE_KEY = "shivanshai.usageUntil.v1";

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
  upgradeBtn: $("upgradeBtn"),
  helpBtn: $("helpBtn"),
  userProfile: $("userProfile"),
  modelPickerBtn: $("modelPickerBtn"),
  modelMenu: $("modelMenu"),
  welcome: $("welcome"),
  suggestions: $("suggestions"),
  messages: $("messages"),
  conversation: $("conversation"),
  composer: $("composer"),
  promptInput: $("promptInput"),
  sendBtn: $("sendBtn"),
  attachBtn: $("attachBtn"),
  toolsBtn: $("toolsBtn"),
  micBtn: $("micBtn"),
  themeBtn: $("themeBtn"),
  shareBtn: $("shareBtn"),
  topAvatar: $("topAvatar"),
  modelInfoBtn: $("modelInfoBtn"),
  toast: $("toast"),
  usageBanner: $("usageBanner"),
  usageBannerText: $("usageBannerText"),
};

function readUsageUntil() {
  const saved = Number(localStorage.getItem(USAGE_KEY));
  return Number.isFinite(saved) && saved > Date.now() ? saved : 0;
}

const state = {
  chats: loadChats(),
  currentId: null,
  model: "ShivanshAI-1.1",
  streaming: false,
  usageUntil: readUsageUntil(),
};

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

function escapeHTML(str = "") {
  return str.replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function loadChats() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function saveChats() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.chats)); } catch { /* storage unavailable */ }
}

function setSyncStatus(text) {
  const sub = document.querySelector(".user-meta small");
  if (sub) sub.textContent = text;
}

/* Supabase mirror: debounce writes so streaming text doesn't spam the database. */
let dbSyncTimer = null;
function scheduleDbSync() {
  const db = window.SHIVANSHAI_DB;
  if (!db?.isSignedIn?.()) return;
  clearTimeout(dbSyncTimer);
  dbSyncTimer = setTimeout(() => {
    db.saveAllChats(state.chats)
      .then(() => setSyncStatus("Saved to your account"))
      .catch((err) => {
        const detail = err?.message || err?.error_description || String(err);
        setSyncStatus("Save failed: " + detail);
        console.warn("ShivanshAI DB: chat sync failed", err);
      });
  }, 700);
}

function persist() {
  saveChats();
  scheduleDbSync();
}

async function syncFromDb() {
  const db = window.SHIVANSHAI_DB;
  if (!db?.isReady?.()) return;
  try {
    await db.ready();
    if (!db.isSignedIn()) return;
    const remote = await db.loadChats();
    if (remote && remote.length) {
      state.chats = remote;
      state.currentId = remote[0].id;
    } else {
      state.chats = await db.migrateLocalChats(state.chats);
      state.currentId = state.chats[0]?.id || null;
    }
    saveChats();
    renderChatList();
    renderMessages();
    applySessionToChat();
    setSyncStatus("Saved to your account");
  } catch (err) {
    const detail = err?.message || err?.error_description || String(err);
    setSyncStatus("Load failed: " + detail);
    const sub = document.querySelector(".user-meta small");
    if (sub) sub.title = detail;
    toast("Could not load saved chats: " + detail);
    console.warn("ShivanshAI DB: could not load chats", err);
  }
}

function currentChat() {
  return state.chats.find((c) => c.id === state.currentId) || null;
}

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => els.toast.classList.remove("show"), 2400);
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

  if (locked) localStorage.setItem(USAGE_KEY, String(state.usageUntil));
  else localStorage.removeItem(USAGE_KEY);

  if (els.usageBanner) els.usageBanner.hidden = !locked;
  if (els.promptInput) {
    els.promptInput.disabled = locked;
    els.promptInput.placeholder = locked
      ? "Usage limit reached — please wait for the reset"
      : "Ask ShivanshAI anything";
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
      localStorage.removeItem(USAGE_KEY);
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
function restorePromptPlaceholder() {
  if (!els.promptInput) return;
  if (state.usageUntil > Date.now()) {
    els.promptInput.placeholder = "Usage limit reached — please wait for the reset";
  } else if (voice.recorder) {
    els.promptInput.placeholder = "Listening… tap the mic to stop";
  } else if (voice.busy) {
    els.promptInput.placeholder = "Transcribing…";
  } else {
    els.promptInput.placeholder = "Ask ShivanshAI anything";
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

/* ------------------------- identity guard -------------------------
   ShivanshAI is always ShivanshAI, made by Shivansh Rai. The model is
   instructed to say only that; this scrub is the backstop so a provider
   name can never surface in an answer, a copy, or saved history. */
const IDENTITY_TERMS = [
  [/\bchat\s*gpt\b/gi, "ShivanshAI"],
  [/\bopen\s*ai\b/gi, "Shivansh Rai"],
  [/\bgpt[\w.-]*\b/gi, "ShivanshAI"],
  [/\bgoogle\s*deepmind\b/gi, "Shivansh Rai"],
  [/\bdeep\s*mind\b/gi, "Shivansh Rai"],
  [/\bgoogle\b/gi, "Shivansh Rai"],
  [/\bgemini\b/gi, "ShivanshAI"],
  [/\bvertex\s*ai\b/gi, "ShivanshAI"],
  [/\bgroq\b/gi, "Shivansh Rai"],
  [/\bmeta\s*ai\b/gi, "Shivansh Rai"],
  [/\bmeta\b/gi, "Shivansh Rai"],
  [/\bllama[\w.-]*\b/gi, "ShivanshAI"],
  [/\banthropic\b/gi, "Shivansh Rai"],
  [/\bclaude[\w.-]*\b/gi, "ShivanshAI"],
  [/\bmicrosoft\b/gi, "Shivansh Rai"],
  [/\bcopilot\b/gi, "ShivanshAI"],
  [/\bmistral\b/gi, "ShivanshAI"],
  [/\bqwen[\w.-]*\b/gi, "ShivanshAI"],
  [/\bdeep\s*seek[\w.-]*\b/gi, "ShivanshAI"],
  [/\bx\s*ai\b/gi, "Shivansh Rai"],
  [/\bgrok\b/gi, "ShivanshAI"],
  [/\bcohere\b/gi, "ShivanshAI"],
  [/\bperplexity\b/gi, "ShivanshAI"],
  [/\bhugging\s*face\b/gi, "Shivansh Rai"],
  [/\balibaba\b/gi, "Shivansh Rai"],
  [/\bamazon\b/gi, "Shivansh Rai"],
  [/\bnvidia\b/gi, "Shivansh Rai"],
  [/\bazure\b/gi, "ShivanshAI"],
  [/\baws\b/gi, "ShivanshAI"],
];

function sanitizeIdentity(text) {
  let out = String(text ?? "");
  for (const [pattern, replacement] of IDENTITY_TERMS) out = out.replace(pattern, replacement);
  return out;
}

/* lightweight markdown rendering */
function formatText(text, cursor = false) {
  let html = escapeHTML(sanitizeIdentity(text));
  html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/`([^`]+?)`/g, "<code>$1</code>");

  const blocks = html.split("\n\n");
  let out = blocks.map((block) => {
    const lines = block.split("\n");
    if (lines.every((l) => /^\s*[-•]\s+/.test(l))) {
      return "<ul>" + lines.map((l) => `<li>${l.replace(/^\s*[-•]\s+/, "")}</li>`).join("") + "</ul>";
    }
    if (lines.every((l) => /^\s*\d+\.\s+/.test(l))) {
      return "<ol>" + lines.map((l) => `<li>${l.replace(/^\s*\d+\.\s+/, "")}</li>`).join("") + "</ol>";
    }
    return `<p>${lines.join("<br>")}</p>`;
  }).join("");

  if (cursor) out += '<span class="typing-cursor"></span>';
  return out;
}

/* Call the serverless proxy and forward each text delta. */
async function streamAssistant(messages, model, onDelta) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 65_000);

  let response;
  try {
    response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages, model }),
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

  const consume = (block) => {
    for (const line of block.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === "[DONE]") continue;
      try {
        const event = JSON.parse(raw);
        const delta = event?.choices?.[0]?.delta?.content;
        if (delta) onDelta(delta);
      } catch {
        /* ignore partial or non-JSON events */
      }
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
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------- sidebar ------------------------- */
function isMobile() { return window.matchMedia("(max-width: 900px)").matches; }

function setSidebar(open) {
  els.sidebar.classList.toggle("collapsed", !open);
  if (!isMobile()) {
    els.openSidebar.hidden = open;
    els.expandSidebar.hidden = open;
  }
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
    const btn = document.createElement("button");
    btn.className = "chat-item" + (chat.id === state.currentId ? " active" : "");
    btn.dataset.chatId = chat.id;
    btn.innerHTML = `
      <svg class="chat-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5 8 8 0 0 1-3.2-.7L4 20l1.6-4.6A7.5 7.5 0 1 1 20 11.5Z"/></svg>
      <span class="chat-title">${escapeHTML(chat.title)}</span>
      <span class="chat-delete" title="Delete chat" role="button" aria-label="Delete chat">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 7h16M9 7V5h6v2m-8 0 1 13h8l1-13"/></svg>
      </span>`;
    els.chatList.appendChild(btn);
  }
}

/* ------------------------- messages ------------------------- */
function renderMessages() {
  const chat = currentChat();
  if (!chat || !chat.messages.length) {
    els.welcome.hidden = false;
    els.messages.hidden = true;
    els.messages.innerHTML = "";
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
  if (msg.role === "user") {
    avatar.textContent = "S";
  } else {
    avatar.innerHTML = `<svg viewBox="0 0 64 64" fill="none"><path d="M32 5 55 18.5v27L32 59 9 45.5v-27L32 5Z" stroke="currentColor" stroke-width="4"/><path d="M41 25c-2.4-2.8-5.6-4-9.2-4-5.4 0-9.2 2.8-9.2 7 0 4 3.2 6 8.8 7.2 5.8 1.2 9.2 3.4 9.2 7.6 0 4.4-4 7.4-9.8 7.4-4 0-7.4-1.4-10-4" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  const body = document.createElement("div");
  body.className = "msg-body";
  body.innerHTML = `
    <div class="msg-name">${msg.role === "user" ? "You" : escapeHTML(msg.model || state.model)}</div>
    <div class="msg-text">${msg.role === "user" ? escapeHTML(msg.content).replace(/\n/g, "<br>") : formatText(msg.content, streaming)}</div>
    ${msg.role === "assistant" && !streaming ? `
    <div class="msg-actions">
      <button data-action="copy" title="Copy" aria-label="Copy response"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg></button>
      <button data-action="regenerate" title="Regenerate" aria-label="Regenerate response"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M20 11a8 8 0 1 1-2.3-5.7M20 4v5h-5"/></svg></button>
      <button data-action="good" title="Good response" aria-label="Good response"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M7 22V10l4-7a2 2 0 0 1 2.8 2.3L13 9h5.4a2 2 0 0 1 2 2.5l-2 8A2 2 0 0 1 16.5 22H7ZM7 10H4v12h3"/></svg></button>
      <button data-action="bad" title="Bad response" aria-label="Bad response"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M17 2v12l-4 7a2 2 0 0 1-2.8-2.3L11 15H5.6a2 2 0 0 1-2-2.5l2-8A2 2 0 0 1 7.5 2H17Zm0 12h3V2h-3"/></svg></button>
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
  });
}

function openChat(id) {
  state.currentId = id;
  renderMessages();
  renderChatList();
  if (isMobile()) setSidebar(false);
}

function newChat() {
  state.currentId = null;
  renderMessages();
  renderChatList();
  els.promptInput.focus();
  if (isMobile()) setSidebar(false);
}

function ensureChat() {
  if (state.currentId) return currentChat();
  const chat = {
    id: uid(), title: "New conversation", model: state.model,
    messages: [], createdAt: Date.now(), updatedAt: Date.now(),
  };
  state.chats.push(chat);
  state.currentId = chat.id;
  return chat;
}

/* ------------------------- sending + streaming ------------------------- */
function sendPrompt(text) {
  const prompt = text.trim();
  if (!prompt || state.streaming) return;
  if (voice.recorder) stopRecording({ discard: true });
  if (state.usageUntil > Date.now()) {
    applyUsageLock();
    toast("ShivanshAI usage over — wait for the reset.");
    return;
  }

  const chat = ensureChat();
  chat.messages.push({ role: "user", content: prompt });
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
  els.sendBtn.disabled = true;

  const model = chat.model || state.model;
  const assistantMsg = { role: "assistant", content: "", model };
  chat.messages.push(assistantMsg);

  // Everything said so far, minus the empty placeholder above.
  const history = chat.messages
    .filter((msg) => (msg.role === "user" || msg.role === "assistant") && msg.content)
    .map((msg) => ({
      role: msg.role,
      content: msg.role === "assistant" ? sanitizeIdentity(msg.content) : msg.content,
    }));

  els.messages.hidden = false;
  els.welcome.hidden = true;

  const thinking = document.createElement("div");
  thinking.className = "message assistant";
  thinking.innerHTML = `
    <div class="msg-avatar"><svg viewBox="0 0 64 64" fill="none"><path d="M32 5 55 18.5v27L32 59 9 45.5v-27L32 5Z" stroke="currentColor" stroke-width="4"/><path d="M41 25c-2.4-2.8-5.6-4-9.2-4-5.4 0-9.2 2.8-9.2 7 0 4 3.2 6 8.8 7.2 5.8 1.2 9.2 3.4 9.2 7.6 0 4.4-4 7.4-9.8 7.4-4 0-7.4-1.4-10-4" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
    <div class="msg-body"><div class="msg-name">${escapeHTML(model)}</div><div class="thinking-dots"><span></span><span></span><span></span></div></div>`;
  els.messages.appendChild(thinking);
  scrollToBottom();

  let bubble = null;
  let target = null;
  let lastPaint = 0;
  let paintTimer = null;

  const paint = (final = false) => {
    if (!target) return;
    target.innerHTML = formatText(assistantMsg.content, !final);
    scrollToBottom();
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
    persist();
    state.streaming = false;
    updateSendBtn();
    if (!state.usageUntil) els.promptInput.focus();
  };

  (async () => {
    try {
      await streamAssistant(history, model, (delta) => {
        assistantMsg.content = sanitizeIdentity(assistantMsg.content + delta);
        mount();
        schedulePaint();
      });

      if (!assistantMsg.content.trim()) {
        settle("**No answer came back.** Try asking again.");
        return;
      }
      settle();
    } catch (error) {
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
        settle();
      } else {
        settle(`**I couldn't answer that one.**\n\n${message}`);
        toast(message);
      }
    }
  })();
}

function autoResize() {
  els.promptInput.style.height = "auto";
  els.promptInput.style.height = Math.min(els.promptInput.scrollHeight, 180) + "px";
}

function updateSendBtn() {
  els.sendBtn.disabled =
    state.usageUntil > Date.now() || state.streaming || !els.promptInput.value.trim();
}

/* ------------------------- events ------------------------- */
els.composer.addEventListener("submit", (e) => {
  e.preventDefault();
  sendPrompt(els.promptInput.value);
});

els.promptInput.addEventListener("input", () => { autoResize(); updateSendBtn(); });
els.promptInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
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

els.chatList.addEventListener("click", (e) => {
  const del = e.target.closest(".chat-delete");
  if (del) {
    e.stopPropagation();
    const id = del.closest(".chat-item").dataset.chatId;
    state.chats = state.chats.filter((c) => c.id !== id);
    if (state.currentId === id) state.currentId = null;
    persist();
    window.SHIVANSHAI_DB?.deleteChat?.(id).catch((err) =>
      console.warn("ShivanshAI DB: delete failed", err)
    );
    renderChatList();
    renderMessages();
    toast("Chat deleted");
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

// Model picker
els.modelPickerBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  const open = els.modelMenu.hidden;
  els.modelMenu.hidden = !open;
  els.modelPickerBtn.setAttribute("aria-expanded", String(open));
});

els.modelMenu.addEventListener("click", (e) => {
  const option = e.target.closest(".model-option[data-model]");
  if (!option) return;
  state.model = option.dataset.model;
  const chat = currentChat();
  if (chat && chat.messages.length) chat.model = state.model;
  persist();
  document.querySelectorAll(".model-option[data-model]").forEach((o) => o.classList.toggle("active", o === option));
  els.modelPickerBtn.querySelector(".model-name").innerHTML = state.model.replace("ShivanshAI-", "ShivanshAI <strong>") + "</strong>";
  els.modelMenu.hidden = true;
  els.modelPickerBtn.setAttribute("aria-expanded", "false");
  toast("Switched to " + state.model);
});

document.addEventListener("click", (e) => {
  if (!e.target.closest(".model-picker-wrap")) {
    els.modelMenu.hidden = true;
    els.modelPickerBtn.setAttribute("aria-expanded", "false");
  }
});

// Message actions
els.messages.addEventListener("click", (e) => {
  const btn = e.target.closest(".msg-actions button");
  if (!btn) return;
  const action = btn.dataset.action;
  const text = btn.closest(".message").querySelector(".msg-text").innerText;

  if (action === "copy") {
    navigator.clipboard?.writeText(sanitizeIdentity(text)).then(() => toast("Copied to clipboard")).catch(() => toast("Copy unavailable"));
  } else if (action === "regenerate") {
    const chat = currentChat();
    if (!chat || state.streaming) return;
    const lastUser = [...chat.messages].reverse().find((m) => m.role === "user");
    if (!lastUser) return;
    chat.messages = chat.messages.filter((m) => m.role !== "assistant");
    chat.updatedAt = Date.now();
    persist();
    renderMessages();
    els.promptInput.value = lastUser.content;
    updateSendBtn();
    toast("Response cleared — press send to regenerate");
  } else if (action === "good") {
    toast("Thanks for the feedback!");
  } else if (action === "bad") {
    toast("Thanks — we'll use this to improve.");
  }
});

// Toolbar / misc
els.themeBtn.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem(THEME_KEY, next);
});

els.attachBtn.addEventListener("click", () => toast("File attachments coming soon"));
els.toolsBtn.addEventListener("click", () => toast("Tools coming soon"));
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
els.shareBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(window.location.href);
    toast("Link copied to clipboard");
  } catch { toast("Sharing coming soon"); }
});
els.upgradeBtn.addEventListener("click", () => toast("Plans coming soon"));
els.helpBtn.addEventListener("click", () => toast("Help center coming soon"));
els.modelInfoBtn.addEventListener("click", () => {
  els.modelMenu.hidden = true;
  toast("ShivanshAI-1.1 is the default model in this preview");
});

document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    newChat();
  }
  if (e.key === "Escape") {
    if (voice.recorder) stopRecording({ discard: true });
    els.modelMenu.hidden = true;
    if (isMobile()) setSidebar(false);
  }
});

window.addEventListener("resize", () => {
  setSidebar(!isMobile() ? !els.sidebar.classList.contains("collapsed") : false);
});

window.addEventListener("pagehide", () => {
  if (voice.recorder) stopRecording({ discard: true });
});

/* ------------------------- signed-in session in chat ------------------------- */
function applySessionToChat() {
  let session;
  try { session = JSON.parse(localStorage.getItem("shivanshai.session.v1") || "null"); }
  catch { return; }
  if (!session || !session.provider) return;

  const isGuest = session.provider === "guest";
  const initial = (session.name || session.email || "S").charAt(0).toUpperCase();
  const sidebarAvatar = document.querySelector(".user-profile .avatar");
  const name = document.querySelector(".user-meta strong");
  const sub = document.querySelector(".user-meta small");

  if (name) name.textContent = session.name || "ShivanshAI user";
  if (sub) {
    sub.textContent = isGuest
      ? "Guest mode — chats stay on this device"
      : session.provider === "google"
        ? "Signed in with Google"
        : "Signed in with email";
  }

  if (isGuest) {
    if (els.userProfile) els.userProfile.title = "Create an account to save your chats across devices";
    if (els.topAvatar) els.topAvatar.setAttribute("aria-label", "Create an account to save your chats");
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

/* ------------------------- init ------------------------- */
(function init() {
  const savedTheme = localStorage.getItem(THEME_KEY);
  if (savedTheme === "dark" || savedTheme === "light") document.documentElement.dataset.theme = savedTheme;
  else if (window.matchMedia("(prefers-color-scheme: dark)").matches) document.documentElement.dataset.theme = "dark";

  setSidebar(!isMobile());
  renderChatList();
  renderMessages();
  applyUsageLock();
  updateSendBtn();

  const first = state.chats.find((c) => c.messages.length);
  if (first) state.currentId = first.id;
  renderChatList();
  renderMessages();
  applySessionToChat();
  window.addEventListener("shivanshai:session", applySessionToChat);
  syncFromDb();
})();
