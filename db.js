/* =========================================================
   ShivanshAI — Supabase database layer

   Stores profiles, chats, and messages for signed-in users.
   Uses the publishable key only. Row Level Security in
   supabase-schema.sql keeps each user's data private.
   ========================================================= */

(function () {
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

  let currentUser = null;

  function sessionFromUser(user) {
    const email = user.email || "";
    return {
      provider: user.app_metadata?.provider || "email",
      sub: user.id,
      name:
        user.user_metadata?.full_name ||
        user.user_metadata?.name ||
        (email ? email.split("@")[0] : "ShivanshAI user"),
      email,
      picture: user.user_metadata?.avatar_url || user.user_metadata?.picture || "",
      signedInAt: Date.now(),
    };
  }

  function publishSession(session) {
    try { localStorage.setItem("shivanshai.session.v1", JSON.stringify(session)); }
    catch { /* Keep the verified in-memory session available. */ }
    window.dispatchEvent(new CustomEvent("shivanshai:session", { detail: session }));
  }

  async function ensureProfile(user, session) {
    if (!client || !user) return;
    await client.from("profiles").upsert(
      {
        id: user.id,
        display_name: session.name,
        avatar_url: session.picture,
        provider: session.provider,
      },
      { onConflict: "id" }
    );
  }

  /* Theme is a per-account preference. It is not part of ensureProfile(),
     otherwise every sign-in would overwrite the account's theme with the
     device's current one. */
  async function loadTheme() {
    if (!client || !currentUser) return null;
    const { data, error } = await client
      .from("profiles")
      .select("theme")
      .eq("id", currentUser.id)
      .maybeSingle();
    if (error) throw error;
    return data?.theme === "dark" || data?.theme === "light" ? data.theme : null;
  }

  async function saveTheme(theme) {
    if (!client || !currentUser) return;
    if (theme !== "dark" && theme !== "light") return;
    // Upsert covers a profile row that has not been created yet.
    const { error } = await client
      .from("profiles")
      .upsert({ id: currentUser.id, theme }, { onConflict: "id" });
    if (error) throw error;
  }

  async function adoptSession(session, user) {
    const detail = session || sessionFromUser(user);
    currentUser = user;
    publishSession(detail);
    try { await ensureProfile(user, detail); }
    catch (err) { console.warn("ShivanshAI DB: profile save failed", err); }
  }

  async function init() {
    if (!client) return;

    const { data } = await client.auth.getSession();
    if (data?.session?.user) {
      await adoptSession(sessionFromUser(data.session.user), data.session.user);
    }

    client.auth.onAuthStateChange((_event, session) => {
      if (session?.user) {
        adoptSession(sessionFromUser(session.user), session.user).catch((err) =>
          console.warn("ShivanshAI DB: session sync failed", err)
        );
      } else {
        const previous = currentUser;
        currentUser = null;
        if (previous || _event === "SIGNED_OUT") {
          try {
            const saved = JSON.parse(localStorage.getItem("shivanshai.session.v1") || "null");
            if (saved?.provider !== "guest" && (!previous || saved?.sub === previous.id)) {
              localStorage.removeItem("shivanshai.session.v1");
            }
          } catch { /* storage unavailable */ }
          window.dispatchEvent(new CustomEvent("shivanshai:session", { detail: null }));
        }
      }
    });
  }

  const ready = init().catch((err) => {
    console.warn("ShivanshAI DB: initialization failed", err);
  });

  function newId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return "chat_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  /* URL-safe 32-character token for public share links. */
  function newShareToken() {
    const bytes = new Uint8Array(24);
    if (window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    let binary = "";
    bytes.forEach((b) => { binary += String.fromCharCode(b); });
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function shareFromRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      chatId: row.chat_id,
      token: row.token,
      createdAt: new Date(row.created_at).getTime(),
      expiresAt: row.expires_at ? new Date(row.expires_at).getTime() : null,
      revokedAt: row.revoked_at ? new Date(row.revoked_at).getTime() : null,
    };
  }

  /* create_chat_share() returns JSON with camelCase keys but ISO date
     strings. Normalize to the same numeric timestamps as shareFromRow(). */
  function shareFromRpc(row) {
    if (!row) return null;
    return {
      id: row.id,
      chatId: row.chatId,
      token: row.token,
      createdAt: row.createdAt ? new Date(row.createdAt).getTime() : null,
      expiresAt: row.expiresAt ? new Date(row.expiresAt).getTime() : null,
      revokedAt: row.revokedAt ? new Date(row.revokedAt).getTime() : null,
    };
  }

  async function pages(query) {
    const rows = [];
    for (;;) {
      const { data, error } = await query().range(rows.length, rows.length + 499);
      if (error) throw error;
      rows.push(...data);
      if (data.length < 500) return rows;
    }
  }

  const api = {
    ready: () => ready,
    isReady: () => Boolean(client),
    isSignedIn: () => Boolean(currentUser),

    async getAccessToken() {
      if (!client) return "";
      const { data } = await client.auth.getSession();
      return data?.session?.access_token || "";
    },

    async refreshAccessToken() {
      if (!client) return "";
      try {
        const { data, error } = await client.auth.refreshSession();
        if (error) return "";
        return data?.session?.access_token || "";
      } catch {
        return "";
      }
    },

    getUserId() {
      return currentUser?.id || "";
    },

    getUserEmail() {
      return currentUser?.email || "";
    },

    stopAutoRefresh() {
      try {
        client?.auth?.stopAutoRefresh?.();
      } catch { /* ignore */ }
    },

    loadTheme,
    saveTheme,

    onAuthStateChange(callback) {
      if (!client) return () => {};
      const { data } = client.auth.onAuthStateChange(callback);
      return () => data?.subscription?.unsubscribe?.();
    },

    async signInWithGoogleToken(token) {
      if (!client) return null;
      const { data, error } = await client.auth.signInWithIdToken({
        provider: "google",
        token,
      });
      if (error) throw error;
      if (!data?.session?.access_token || !data.session.user) throw new Error("Sign-in did not create a session.");
      await adoptSession(sessionFromUser(data.session.user), data.session.user);
      return data.session.user;
    },

    /* Full-page Google OAuth. Unlike the Google Identity Services iframe,
       this keeps working when a browser profile blocks third-party cookies,
       has an extension that interferes with the GSI prompt, or has stale
       Google session state. The redirect target stays the plain, allow-listed
       signup.html; the destination after sign-in is kept in sessionStorage. */
    async signInWithGoogleRedirect() {
      if (!client) throw new Error("Account service is not available");
      const redirectTo = new URL("signup.html", window.location.href);
      redirectTo.search = "";
      redirectTo.hash = "";
      const { data, error } = await client.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: redirectTo.href,
          queryParams: { prompt: "select_account" },
        },
      });
      if (error) throw error;
      return data;
    },

    async signUpWithEmail(email, password, name) {
      if (!client) throw new Error("Account service is not available");
      const { data, error } = await client.auth.signUp({
        email: String(email).trim(),
        password,
        options: {
          data: { full_name: String(name).trim() },
          // Keep confirmation links on the site the user signed up from.
          emailRedirectTo: new URL("signup.html", window.location.href).href,
        },
      });
      if (error) throw error;

      if (data?.session?.user) {
        await adoptSession(sessionFromUser(data.session.user), data.session.user);
      }
      return { user: data?.user || null, session: data?.session || null };
    },

    async signInWithEmail(email, password) {
      if (!client) throw new Error("Account service is not available");
      const { data, error } = await client.auth.signInWithPassword({
        email: String(email).trim(),
        password,
      });
      if (error) throw error;

      if (!data?.session?.access_token || !data.session.user) throw new Error("Sign-in did not create a session.");
      await adoptSession(sessionFromUser(data.session.user), data.session.user);
      return data.session.user;
    },

    async signOut() {
      if (!client) return;
      const { error } = await client.auth.signOut();
      if (error) throw error;
      currentUser = null;
    },

    /* Password reset via an 8-digit code from the Recovery email template. */
    async sendPasswordReset(email) {
      if (!client) throw new Error("Database is not available");
      // The Recovery template can contain a link, a code, or both. Send link
      // clicks back to this page so the same form can handle either.
      const redirectTo = new URL("reset.html", window.location.href).href;
      const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) throw error;
    },

    async verifyPasswordResetCode(email, token) {
      if (!client) throw new Error("Database is not available");
      const { data, error } = await client.auth.verifyOtp({
        email,
        token: String(token).trim(),
        type: "recovery",
      });
      if (error) throw error;
      if (data?.user) currentUser = data.user;
      return data?.user || null;
    },

    async setNewPassword(password) {
      if (!client) throw new Error("Database is not available");
      const { error } = await client.auth.updateUser({ password });
      if (error) throw error;
    },

    async loadChats() {
      if (!client || !currentUser) throw new Error("Sign in to load chats.");
      const owner = currentUser.id;
      const chats = await pages(() => client.from("chats").select("*")
        .eq("user_id", owner).order("updated_at", { ascending: false }).order("id"));
      const byId = new Map(chats.map(chat => [chat.id, {
        id: chat.id, title: chat.title, model: chat.model || "ShivanshAI-1.1",
        createdAt: Date.parse(chat.created_at), updatedAt: Date.parse(chat.updated_at), messages: [],
      }]));
      for (let i = 0; i < chats.length; i += 80) {
        const ids = chats.slice(i, i + 80).map(chat => chat.id);
        const messages = await pages(() => client.from("messages").select("id,chat_id,role,content,created_at")
          .eq("user_id", owner).in("chat_id", ids).order("created_at").order("id"));
        for (const { id, chat_id, role, content } of messages) {
          byId.get(chat_id)?.messages.push({ id, role, content });
        }
      }
      return [...byId.values()];
    },

    async saveAllChats(chats, owner = currentUser?.id) {
      if (!client || !owner || owner !== currentUser?.id) throw new Error("Account changed.");
      if (!chats.length) return;
      const rows = chats.map(chat => ({
        id: chat.id, user_id: owner, title: chat.title || "New conversation",
        model: chat.model || "ShivanshAI-1.1",
        created_at: new Date(chat.createdAt || Date.now()).toISOString(),
        updated_at: new Date(chat.updatedAt || Date.now()).toISOString(),
      }));
      const { error } = await client.from("chats").upsert(rows, { onConflict: "id" });
      if (error) throw error;

      for (const chat of chats) {
        if (owner !== currentUser?.id) throw new Error("Account changed.");
        // Reuse the original IDs on retry and regeneration.
        const messages = chat.messages.map((m, i) => ({
          id: m.id ||= newId(), chat_id: chat.id, user_id: owner, role: m.role, content: m.content,
          created_at: new Date(chat.updatedAt - chat.messages.length + i).toISOString(),
        }));
        if (messages.length) {
          const { error } = await client.from("messages").upsert(messages, { onConflict: "id" });
          if (error) throw error;
        }
      }
    },

    async deleteChat(id, owner) {
      if (!client || !owner || currentUser?.id !== owner) throw new Error("Account changed.");
      // The foreign keys remove related messages and shares in this same operation.
      const { error } = await client.from("chats").delete().eq("id", id).eq("user_id", owner);
      if (error) throw error;
    },

    /* ------------------------- share links ------------------------- */

    async getChatShare(chatId) {
      if (!client || !currentUser) throw new Error("Sign in to manage share links");
      const { data, error } = await client
        .from("chat_shares")
        .select("*")
        .eq("chat_id", chatId)
        .eq("user_id", currentUser.id)
        .is("revoked_at", null)
        .order("created_at", { ascending: false });
      if (error) throw error;

      const now = Date.now();
      const active = (data || [])
        .map(shareFromRow)
        .find((share) => !share.expiresAt || share.expiresAt > now);
      return active || null;
    },

    async createChatShare(chatId, expiresAt) {
      if (!client || !currentUser) throw new Error("Sign in to create a share link");
      const owner = currentUser.id;
      const create = async () => {
        if (currentUser?.id !== owner) throw new Error("Account changed.");
        // Another tab may have created a link while this one waited.
        const active = await api.getChatShare(chatId);
        if (currentUser?.id !== owner) throw new Error("Account changed.");
        if (active) return active;
        const { data, error } = await client.rpc("create_chat_share", {
          p_chat_id: chatId,
          p_token: newShareToken(),
          p_expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
        });
        if (error) throw error;
        return shareFromRpc(data);
      };
      // A database constraint is still needed across different browsers.
      return navigator.locks
        ? navigator.locks.request("shivanshai.share:" + chatId, create)
        : create();
    },

    async updateChatShare(id, expiresAt) {
      if (!client || !currentUser) throw new Error("Sign in to update a share link");
      const { data, error } = await client
        .from("chat_shares")
        .update({ expires_at: expiresAt ? new Date(expiresAt).toISOString() : null })
        .eq("id", id)
        .eq("user_id", currentUser.id)
        .select("*")
        .single();
      if (error) throw error;
      return shareFromRow(data);
    },

    async revokeChatShare(id) {
      if (!client || !currentUser) throw new Error("Sign in to revoke a share link");
      const { error } = await client
        .from("chat_shares")
        .update({ revoked_at: new Date().toISOString() })
        .eq("id", id)
        .eq("user_id", currentUser.id);
      if (error) throw error;
    },

    /* Public read for share.html. Works signed out; the database function
       returns nothing for revoked, expired, or unknown tokens. */
    async getSharedChat(token) {
      if (!client) throw new Error("Sharing is not configured");
      const { data, error } = await client.rpc("get_shared_chat", { p_token: token });
      if (error) throw error;
      return data || null;
    },

  };

  window.SHIVANSHAI_DB = api;
})();
