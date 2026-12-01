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
      picture: user.user_metadata?.avatar_url || "",
      signedInAt: Date.now(),
    };
  }

  function publishSession(session) {
    localStorage.setItem("shivanshai.session.v1", JSON.stringify(session));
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
        currentUser = null;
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

  const api = {
    ready: () => ready,
    isReady: () => Boolean(client),
    isSignedIn: () => Boolean(currentUser),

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
      if (data?.user) {
        const session = JSON.parse(localStorage.getItem("shivanshai.session.v1") || "null") ||
          sessionFromUser(data.user);
        await adoptSession(session, data.user);
      }
      return data?.user || null;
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

      if (data?.user) {
        await adoptSession(sessionFromUser(data.user), data.user);
      }
      return data?.user || null;
    },

    async signOut() {
      if (!client) return;
      const { error } = await client.auth.signOut();
      currentUser = null;
      if (error) throw error;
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
      if (!client || !currentUser) return null;

      const { data: chats, error: chatError } = await client
        .from("chats")
        .select("*")
        .eq("user_id", currentUser.id)
        .order("updated_at", { ascending: false });

      if (chatError) throw chatError;
      if (!chats?.length) return [];

      const { data: messages, error: msgError } = await client
        .from("messages")
        .select("*")
        .in("chat_id", chats.map((c) => c.id))
        .order("created_at", { ascending: true });

      if (msgError) throw msgError;

      return chats.map((chat) => ({
        id: chat.id,
        title: chat.title,
        model: chat.model || "ShivanshAI-1.1",
        createdAt: new Date(chat.created_at).getTime(),
        updatedAt: new Date(chat.updated_at).getTime(),
        messages: (messages || [])
          .filter((m) => m.chat_id === chat.id)
          .map((m) => ({ role: m.role, content: m.content })),
      }));
    },

    async saveAllChats(chats) {
      if (!client || !currentUser || !Array.isArray(chats)) return;

      const rows = chats.map((chat) => ({
        id: chat.id,
        user_id: currentUser.id,
        title: chat.title || "New conversation",
        model: chat.model || "ShivanshAI-1.1",
        created_at: new Date(chat.createdAt || Date.now()).toISOString(),
        updated_at: new Date(chat.updatedAt || Date.now()).toISOString(),
      }));

      const { error: chatError } = await client.from("chats").upsert(rows, { onConflict: "id" });
      if (chatError) throw chatError;

      for (const chat of chats) {
        const { error: deleteError } = await client
          .from("messages")
          .delete()
          .eq("chat_id", chat.id)
          .eq("user_id", currentUser.id);
        if (deleteError) throw deleteError;

        if (chat.messages?.length) {
          const { error: insertError } = await client.from("messages").insert(
            chat.messages.map((m) => ({
              chat_id: chat.id,
              user_id: currentUser.id,
              role: m.role,
              content: m.content,
            }))
          );
          if (insertError) throw insertError;
        }
      }
    },

    async deleteChat(id) {
      if (!client || !currentUser) return;
      const { error } = await client
        .from("chats")
        .delete()
        .eq("id", id)
        .eq("user_id", currentUser.id);
      if (error) throw error;
    },

    async migrateLocalChats(chats) {
      if (!client || !currentUser || !Array.isArray(chats)) return [];
      const converted = chats.map((chat) => ({
        ...chat,
        id: newId(),
        messages: (chat.messages || []).map((m) => ({ ...m })),
      }));
      await api.saveAllChats(converted);
      return converted;
    },
  };

  window.SHIVANSHAI_DB = api;
})();
