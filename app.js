/* =========================================================
   ShivanshAI-1.1 — interface logic
   The AI itself is intentionally not connected yet.
   Everything here is UI state, persistence, and a demo reply
   so the layout can be explored end to end.
   ========================================================= */

const STORAGE_KEY = "shivanshai.chats.v1";
const CHAT_OWNER_KEY = "shivanshai.chats.owner.v1";
const SESSION_KEY = "shivanshai.session.v1";
const THEME_KEY = "shivanshai.theme";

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
};

const state = {
  chats: loadChats(),
  currentId: null,
  model: "ShivanshAI-1.1",
  streaming: false,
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
    const owner = localStorage.getItem(CHAT_OWNER_KEY);
    const signedIn = Boolean(localStorage.getItem(SESSION_KEY));
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    const chats = Array.isArray(parsed) ? parsed : [];

    // Account chats must never be visible after sign-out.
    if (owner && owner !== "guest" && !signedIn) {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(CHAT_OWNER_KEY);
      return [];
    }

    // Legacy caches had no owner. Account chats use UUIDs from Supabase,
    // while old guest chats used ids starting with "chat_".
    if (!owner && !signedIn) {
      const looksLikeAccount = chats.some((c) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c.id)
      );
      if (looksLikeAccount) {
        localStorage.removeItem(STORAGE_KEY);
        return [];
      }
      if (chats.length) localStorage.setItem(CHAT_OWNER_KEY, "guest");
    }

    return chats;
  } catch { return []; }
}

function saveChats() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.chats)); } catch { /* storage unavailable */ }
}

function markChatOwner() {
  const id = window.SHIVANSHAI_DB?.getUserId?.();
  localStorage.setItem(CHAT_OWNER_KEY, id || "guest");
}

function clearAccountChats() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(CHAT_OWNER_KEY);
  } catch { /* storage unavailable */ }
  state.chats = [];
  state.currentId = null;
  renderChatList();
  renderMessages();
}

/* Supabase mirror: debounce writes so streaming text doesn't spam the database. */
let dbSyncTimer = null;
function scheduleDbSync() {
  const db = window.SHIVANSHAI_DB;
  if (!db?.isSignedIn?.()) return;
  clearTimeout(dbSyncTimer);
  dbSyncTimer = setTimeout(() => {
    db.saveAllChats(state.chats).catch((err) =>
      console.warn("ShivanshAI DB: chat sync failed", err)
    );
  }, 700);
}

function persist() {
  markChatOwner();
  saveChats();
  scheduleDbSync();
}

async function syncFromDb() {
  const db = window.SHIVANSHAI_DB;
  if (!db?.isReady?.()) return;
  try {
    await db.ready();
    if (!db.isSignedIn()) {
      const owner = localStorage.getItem(CHAT_OWNER_KEY);
      if (owner && owner !== "guest") clearAccountChats();
      return;
    }
    const remote = await db.loadChats();
    if (remote && remote.length) {
      state.chats = remote;
      state.currentId = remote[0].id;
    } else {
      state.chats = await db.migrateLocalChats(state.chats);
      state.currentId = state.chats[0]?.id || null;
    }
    markChatOwner();
    saveChats();
    renderChatList();
    renderMessages();
    applySessionToChat();
  } catch (err) {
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

/* lightweight markdown for demo replies */
function formatText(text, cursor = false) {
  let html = escapeHTML(text);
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

function demoReply(prompt, model) {
  const short = prompt.length > 90 ? prompt.slice(0, 87).trim() + "…" : prompt;
  return `**You asked:** “${short}”

I'm the interface for **${model}**, and my brain isn't wired in just yet — that's the next step. Everything you see here is fully interactive: the chat bubbles, model picker, history, themes, and composer.

Once the AI layer is connected, your answer will stream right here, with **formatting**, lists, and code blocks supported:

- Real answers grounded in your prompt
- Follow-up context across the conversation
- Regenerate, copy, and share controls

For now, try the sidebar, switch models, or send another message to explore the layout.`;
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

/* ------------------------- sending + demo streaming ------------------------- */
function sendPrompt(text) {
  const prompt = text.trim();
  if (!prompt || state.streaming) return;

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

  const assistantMsg = { role: "assistant", content: "", model: chat.model || state.model };
  chat.messages.push(assistantMsg);
  els.messages.hidden = false;
  els.welcome.hidden = true;

  const thinking = document.createElement("div");
  thinking.className = "message assistant";
  thinking.innerHTML = `
    <div class="msg-avatar"><svg viewBox="0 0 64 64" fill="none"><path d="M32 5 55 18.5v27L32 59 9 45.5v-27L32 5Z" stroke="currentColor" stroke-width="4"/><path d="M41 25c-2.4-2.8-5.6-4-9.2-4-5.4 0-9.2 2.8-9.2 7 0 4 3.2 6 8.8 7.2 5.8 1.2 9.2 3.4 9.2 7.6 0 4.4-4 7.4-9.8 7.4-4 0-7.4-1.4-10-4" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
    <div class="msg-body"><div class="msg-name">${escapeHTML(chat.model || state.model)}</div><div class="thinking-dots"><span></span><span></span><span></span></div></div>`;
  els.messages.appendChild(thinking);
  scrollToBottom();

  setTimeout(() => {
    thinking.remove();
    const el = buildMessage(assistantMsg, true);
    els.messages.appendChild(el);
    const target = el.querySelector(".msg-text");

    const full = demoReply(prompt, chat.model || state.model);
    const words = full.split(" ");
    let i = 0;
    const timer = setInterval(() => {
      i = Math.min(i + 2 + Math.floor(Math.random() * 3), words.length);
      assistantMsg.content = words.slice(0, i).join(" ");
      target.innerHTML = formatText(assistantMsg.content, true);
      scrollToBottom();
      if (i >= words.length) {
        clearInterval(timer);
        target.innerHTML = formatText(full);
        el.querySelectorAll(".msg-actions").forEach((n) => n.remove());
        const actions = buildMessage(assistantMsg).querySelector(".msg-actions");
        if (actions) el.querySelector(".msg-body").appendChild(actions);
        chat.updatedAt = Date.now();
        persist();
        state.streaming = false;
        updateSendBtn();
        els.promptInput.focus();
      }
    }, 26);
  }, 480);
}

function autoResize() {
  els.promptInput.style.height = "auto";
  els.promptInput.style.height = Math.min(els.promptInput.scrollHeight, 180) + "px";
}

function updateSendBtn() {
  els.sendBtn.disabled = !els.promptInput.value.trim() || state.streaming;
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
    navigator.clipboard?.writeText(text).then(() => toast("Copied to clipboard")).catch(() => toast("Copy unavailable"));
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
els.micBtn.addEventListener("click", () => toast("Voice input coming soon"));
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
    els.modelMenu.hidden = true;
    if (isMobile()) setSidebar(false);
  }
});

window.addEventListener("resize", () => {
  setSidebar(!isMobile() ? !els.sidebar.classList.contains("collapsed") : false);
});

/* ------------------------- Google session in chat ------------------------- */
function applySessionToChat() {
  let session;
  try { session = JSON.parse(localStorage.getItem("shivanshai.session.v1") || "null"); }
  catch { return; }
  if (!session || session.provider !== "google") return;

  const initial = (session.name || "G").charAt(0).toUpperCase();
  const sidebarAvatar = document.querySelector(".user-profile .avatar");
  const name = document.querySelector(".user-meta strong");
  const sub = document.querySelector(".user-meta small");

  if (name) name.textContent = session.name || "Google user";
  if (sub) sub.textContent = "Signed in with Google";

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
  updateSendBtn();

  const first = state.chats.find((c) => c.messages.length);
  if (first) state.currentId = first.id;
  renderChatList();
  renderMessages();
  applySessionToChat();
  window.addEventListener("shivanshai:session", applySessionToChat);
  window.addEventListener("shivanshai:signedout", clearAccountChats);
  syncFromDb();
})();
