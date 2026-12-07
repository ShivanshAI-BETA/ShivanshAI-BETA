/* =========================================================
   ShivanshAI — public shared conversation reader
   Calls the get_shared_chat() database function. The function
   returns nothing for unknown, expired, or revoked tokens, so
   this page never touches the private chat tables directly.
   ========================================================= */

(function () {
  const prefs = window.SHIVANSHAI_PREFS;
  const savedTheme = prefs?.getTheme();
  if (savedTheme) prefs.applyTheme(savedTheme);
  prefs?.syncFromAccount();

  const token = new URLSearchParams(window.location.search).get("t") || "";
  const loading = document.getElementById("shareLoading");
  const doc = document.getElementById("shareDoc");
  const error = document.getElementById("shareError");
  const errorText = document.getElementById("shareErrorText");
  const titleEl = document.getElementById("shareTitle");
  const metaEl = document.getElementById("shareMeta");
  const thread = document.getElementById("shareThread");

  document.getElementById("shareRetry")?.addEventListener("click", () => window.location.reload());

  function showError(message) {
    loading.hidden = true;
    doc.hidden = true;
    error.hidden = false;
    if (message) errorText.textContent = message;
    document.title = "Link unavailable — ShivanshAI";
  }

  function formatDate(value) {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString(undefined, {
      year: "numeric", month: "short", day: "numeric",
    });
  }

  function displayTitle(data) {
    const stored = String(data?.title || "").trim();
    if (stored && stored.toLowerCase() !== "new conversation") return stored;
    const firstUser = (data?.messages || []).find((m) => m.role === "user" && m.content);
    if (!firstUser) return "Shared conversation";
    const text = String(firstUser.content).replace(/\s+/g, " ").trim();
    return text.length > 68 ? text.slice(0, 66).trim() + "…" : text;
  }

  function renderMessage(message) {
    const isUser = message.role === "user";
    const wrap = document.createElement("div");
    wrap.className = "share-message " + (isUser ? "user" : "assistant");

    const avatar = document.createElement("div");
    avatar.className = "msg-avatar";
    if (isUser) avatar.textContent = "Y";

    const body = document.createElement("div");
    body.className = "msg-body";

    const name = document.createElement("div");
    name.className = "msg-name";
    name.textContent = isUser ? "You" : "ShivanshAI";

    const text = document.createElement("div");
    text.className = "msg-text";
    const content = String(message.content ?? "");
    text.innerHTML = isUser
      ? formatInlineText(content)
      : formatText(content);

    body.append(name, text);
    wrap.append(avatar, body);
    return wrap;
  }

  function render(data) {
    const messages = (data.messages || []).filter((m) => String(m.content ?? "").trim());
    if (!messages.length) {
      showError("This conversation is empty, so there is nothing to show.");
      return;
    }

    const title = displayTitle(data);
    titleEl.textContent = title;
    document.title = title + " — ShivanshAI";

    const count = messages.length;
    const sharedOn = formatDate(data.createdAt);
    metaEl.textContent = [
      "Read-only",
      count + (count === 1 ? " message" : " messages"),
      sharedOn ? "shared " + sharedOn : "",
    ].filter(Boolean).join(" · ");

    thread.replaceChildren(...messages.map(renderMessage));
    loading.hidden = true;
    error.hidden = true;
    doc.hidden = false;
  }

  (async function load() {
    if (!token || token.length < 16) {
      showError("This link is incomplete. Ask the person who shared it for the full link.");
      return;
    }

    const db = window.SHIVANSHAI_DB;
    if (!db?.isReady?.()) {
      showError("Sharing isn't configured on this site yet.");
      return;
    }

    try {
      await db.ready();
      const data = await db.getSharedChat(token);
      if (!data || !Array.isArray(data.messages)) {
        showError("The conversation may have expired, been revoked, or the link may be incomplete.");
        return;
      }
      render(data);
    } catch (err) {
      const message = err?.message || String(err || "");
      console.warn("ShivanshAI share: could not load conversation", err);
      if (/does not exist|schema cache|PGRST202|could not find the function/i.test(message)) {
        showError("Sharing isn't set up on this site yet. Ask the owner to run supabase-share.sql.");
      } else {
        showError("We couldn't load this conversation. Check your connection and try again.");
      }
    }
  })();
})();
