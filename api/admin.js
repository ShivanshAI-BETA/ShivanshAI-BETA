/* =========================================================
   ShivanshAI — owner-only admin API

   Every action below is reachable only after requireAdmin()
   verifies the caller's Supabase access token and owner email.
   Never trust the admin page's own checks; this file is the gate.

   Supported actions:
     overview        users + guests + exact counts
     user_detail     one account and all of its chats/messages
     guest_detail    one guest device and its saved chats
     set_password    replace an account password
     generate_link   create a one-time sign-in link for an account
     delete_user     remove an account and its data (email-confirmed)
   ========================================================= */

const {
  json,
  readBody,
  sameOrigin,
  requestOrigin,
  supabaseFetch,
  countRows,
  safeUser,
  requireAdmin,
} = require("./_admin.js");

async function listAllUsers() {
  const users = [];
  for (let page = 1; page <= 25; page += 1) {
    const { ok, data } = await supabaseFetch(
      `/auth/v1/admin/users?page=${page}&per_page=200`,
      { service: true }
    );
    if (!ok) {
      throw new Error(
        data?.msg || data?.error_description || data?.message || "Could not load users."
      );
    }
    const batch = Array.isArray(data) ? data : data?.users || [];
    if (!Array.isArray(batch) || batch.length === 0) break;
    users.push(...batch);
    if (batch.length < 200) break;
  }
  return users;
}

async function loadChatsForUser(userId) {
  const chatsRes = await supabaseFetch(
    `/rest/v1/chats?select=*&user_id=eq.${encodeURIComponent(userId)}&order=updated_at.desc`,
    { service: true }
  );
  const chats = Array.isArray(chatsRes.data) ? chatsRes.data.slice(0, 200) : [];
  if (!chats.length) return [];

  const ids = chats.map((chat) => chat.id).join(",");
  const messagesRes = await supabaseFetch(
    `/rest/v1/messages?select=*&chat_id=in.(${ids})&order=created_at.asc&limit=5000`,
    { service: true }
  );
  const messages = Array.isArray(messagesRes.data) ? messagesRes.data : [];
  const byChat = new Map();
  for (const message of messages) {
    const list = byChat.get(message.chat_id) || [];
    list.push({
      role: message.role,
      content: message.content,
      created_at: message.created_at,
    });
    byChat.set(message.chat_id, list);
  }
  return chats.map((chat) => ({ ...chat, messages: byChat.get(chat.id) || [] }));
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed." });
  if (!sameOrigin(req)) {
    return json(res, 403, { error: "Cross-origin requests are not allowed." });
  }

  const admin = await requireAdmin(req, res);
  if (!admin) return;

  let body;
  try {
    body = await readBody(req);
  } catch {
    return json(res, 400, { error: "Bad request." });
  }
  const action = String(body?.action || "");

  try {
    if (action === "overview") {
      const [users, chatsRes, guestsRes, accountCount, chatCount, messageCount, guestCount] =
        await Promise.all([
          listAllUsers(),
          supabaseFetch(
            "/rest/v1/chats?select=id,user_id,title,model,created_at,updated_at&order=updated_at.desc&limit=500",
            { service: true }
          ),
          supabaseFetch(
            "/rest/v1/guest_sessions?select=*&order=last_seen.desc&limit=500",
            { service: true }
          ),
          countRows("profiles"),
          countRows("chats"),
          countRows("messages"),
          countRows("guest_sessions"),
        ]);

      const chats = Array.isArray(chatsRes.data) ? chatsRes.data : [];
      const guests = Array.isArray(guestsRes.data) ? guestsRes.data : [];

      const chatsByUser = new Map();
      for (const chat of chats) {
        const list = chatsByUser.get(chat.user_id) || [];
        if (list.length < 8) {
          list.push({
            id: chat.id,
            title: chat.title,
            model: chat.model,
            updated_at: chat.updated_at,
          });
        }
        chatsByUser.set(chat.user_id, list);
      }

      return json(res, 200, {
        ok: true,
        admin: admin.email,
        stats: {
          accounts: accountCount || users.length,
          chats: chatCount,
          messages: messageCount,
          guests: guestCount,
        },
        users: users.map((user) => ({
          ...safeUser(user),
          chats: chatsByUser.get(user.id) || [],
        })),
        guests,
      });
    }

    if (action === "user_detail") {
      const userId = String(body?.userId || "").trim();
      if (!/^[a-f0-9-]{36}$/i.test(userId)) {
        return json(res, 400, { error: "Missing or invalid userId." });
      }

      const [userRes, chats] = await Promise.all([
        supabaseFetch(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, { service: true }),
        loadChatsForUser(userId),
      ]);
      if (!userRes.ok) return json(res, 404, { error: "User not found." });

      return json(res, 200, {
        ok: true,
        user: safeUser(userRes.data),
        chats,
      });
    }

    if (action === "guest_detail") {
      const guestId = String(body?.guestId || "").trim();
      if (!/^[a-f0-9-]{36}$/i.test(guestId)) {
        return json(res, 400, { error: "Missing or invalid guestId." });
      }

      const guestRes = await supabaseFetch(
        `/rest/v1/guest_sessions?select=*&id=eq.${encodeURIComponent(guestId)}&limit=1`,
        { service: true }
      );
      const guest = Array.isArray(guestRes.data) ? guestRes.data[0] : null;
      if (!guest) return json(res, 404, { error: "Guest not found." });

      const chatsRes = await supabaseFetch(
        `/rest/v1/guest_chats?select=*&device_id=eq.${encodeURIComponent(guest.device_id)}&order=updated_at.desc&limit=200`,
        { service: true }
      );

      return json(res, 200, {
        ok: true,
        guest,
        chats: Array.isArray(chatsRes.data) ? chatsRes.data : [],
      });
    }

    if (action === "set_password") {
      const userId = String(body?.userId || "").trim();
      const password = String(body?.password || "");
      if (!/^[a-f0-9-]{36}$/i.test(userId)) {
        return json(res, 400, { error: "Missing or invalid userId." });
      }
      if (password.length < 8) {
        return json(res, 400, { error: "Use a password with at least 8 characters." });
      }
      if (password.length > 200) {
        return json(res, 400, { error: "That password is too long." });
      }

      const result = await supabaseFetch(
        `/auth/v1/admin/users/${encodeURIComponent(userId)}`,
        { method: "PUT", service: true, body: { password } }
      );
      if (!result.ok) {
        return json(res, 400, {
          error:
            result.data?.msg ||
            result.data?.error_description ||
            result.data?.message ||
            "Could not update the password.",
        });
      }
      return json(res, 200, { ok: true });
    }

    if (action === "generate_link") {
      const email = String(body?.email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json(res, 400, { error: "Missing or invalid email." });
      }

      // Always send the user back to this deployment, never to a URL supplied
      // by the browser. This keeps the one-time link from becoming an open redirect.
      const origin = requestOrigin(req);
      const redirectTo = origin ? `${origin}/app.html` : undefined;

      const result = await supabaseFetch("/auth/v1/admin/generate_link", {
        method: "POST",
        service: true,
        body: {
          type: "magiclink",
          email,
          ...(redirectTo ? { redirect_to: redirectTo } : {}),
        },
      });
      if (!result.ok) {
        return json(res, 400, {
          error:
            result.data?.msg ||
            result.data?.error_description ||
            result.data?.message ||
            "Could not create a sign-in link.",
        });
      }

      const link = result.data?.action_link || result.data?.properties?.action_link || "";
      if (!link) return json(res, 400, { error: "No sign-in link was returned." });
      return json(res, 200, { ok: true, link, email });
    }

    if (action === "delete_user") {
      const userId = String(body?.userId || "").trim();
      const confirmEmail = String(body?.confirmEmail || "").trim().toLowerCase();
      if (!/^[a-f0-9-]{36}$/i.test(userId)) {
        return json(res, 400, { error: "Missing or invalid userId." });
      }

      const userRes = await supabaseFetch(
        `/auth/v1/admin/users/${encodeURIComponent(userId)}`,
        { service: true }
      );
      if (!userRes.ok) return json(res, 404, { error: "User not found." });

      const actualEmail = String(userRes.data?.email || "").toLowerCase();
      if (!confirmEmail || confirmEmail !== actualEmail) {
        return json(res, 400, { error: "Type the account email exactly to confirm deletion." });
      }

      const result = await supabaseFetch(
        `/auth/v1/admin/users/${encodeURIComponent(userId)}`,
        { method: "DELETE", service: true }
      );
      if (!result.ok) {
        return json(res, 400, {
          error:
            result.data?.msg ||
            result.data?.error_description ||
            result.data?.message ||
            "Could not delete the account.",
        });
      }
      return json(res, 200, { ok: true });
    }

    return json(res, 400, { error: "Unknown action." });
  } catch (err) {
    console.error("ShivanshAI admin error", err);
    return json(res, 500, { error: "Admin request failed." });
  }
};
