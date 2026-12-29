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
     ban_user        ban an account for a set time or permanently
     unban_user      revoke an account ban immediately
     ban_ip          ban guest access from an IP for a set time or permanently
     unban_ip        revoke an IP ban immediately
     ban_device      ban a browser's device id for a set time or permanently
     unban_device    revoke a device ban immediately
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
  banForUser,
  activeBanFromRow,
  normalizeIp,
  normalizeDeviceId,
  isIpLike,
  ipBanForIp,
  deviceBanForId,
  revokeDeviceBan,
  goDuration,
  PERMANENT_BAN_DURATION,
} = require("./_admin.js");

// Legacy preset values are still accepted so an old console tab cannot
// break, but the UI now sends an exact durationMs or permanent: true.
const LEGACY_BAN_DURATIONS = {
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};
const MIN_BAN_MS = 60 * 1000; // one minute
const MAX_BAN_MS = 5 * 365 * 24 * 60 * 60 * 1000; // five years

function resolveBanWindow(body) {
  if (body?.permanent === true || body?.duration === "perm") {
    return { permanent: true, expiresAt: null, authDuration: PERMANENT_BAN_DURATION };
  }

  let ms = Number(body?.durationMs);
  if (!Number.isFinite(ms) || ms <= 0) {
    ms = LEGACY_BAN_DURATIONS[String(body?.duration || "")] || 0;
  }
  if (!Number.isFinite(ms) || ms < MIN_BAN_MS) return null;
  ms = Math.min(ms, MAX_BAN_MS);

  return {
    permanent: false,
    durationMs: ms,
    expiresAt: new Date(Date.now() + ms).toISOString(),
    authDuration: goDuration(ms),
  };
}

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
  if (!chatsRes.ok) throw new Error("Could not load account chats.");
  const chats = Array.isArray(chatsRes.data) ? chatsRes.data.slice(0, 200) : [];
  if (!chats.length) return [];

  const ids = chats.map((chat) => chat.id).join(",");
  const messagesRes = await supabaseFetch(
    `/rest/v1/messages?select=*&chat_id=in.(${ids})&order=created_at.asc&limit=5000`,
    { service: true }
  );
  if (!messagesRes.ok) throw new Error("Could not load account messages.");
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

// Stable pagination and one batch write per page keep large accounts
// within the function time limit. Always report a partial write.
async function forAccountDevices(userId, write) {
  for (let offset = 0; ; ) {
    const page = await supabaseFetch(
      '/rest/v1/account_devices?select=device_id&user_id=eq.' + encodeURIComponent(userId) +
        '&order=device_id.asc&limit=100&offset=' + offset,
      { service: true }
    );
    if (!page.ok || !Array.isArray(page.data)) return false;
    if (!page.data.length) return true;
    const ids = page.data.map(row => normalizeDeviceId(row.device_id));
    if (ids.some(id => !id) || !(await write(ids)).ok) return false;
    offset += ids.length;
    if (ids.length < 100) return true;
  }
}

async function banDevicesForUser(userId, { reason, window, bannedBy, now }) {
  const linked = await supabaseFetch("/rest/v1/rpc/link_account_ban_devices", {
    method: "POST",
    service: true,
    body: { p_user_id: userId, p_banned_at: now.toISOString() },
  });
  if (linked.ok || linked.status !== 404) return linked;
  // Older schemas retain the original device table behavior until migration.
  return forAccountDevices(userId, (ids) =>
    supabaseFetch("/rest/v1/device_bans?on_conflict=device_id", {
      method: "POST", service: true,
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: ids.map(device_id => ({
        device_id, reason, banned_at: now.toISOString(), expires_at: window.expiresAt,
        banned_by: bannedBy, revoked_at: null, revoked_by: null, updated_at: now.toISOString(),
      })),
    })
  );
}

async function revokeAccountDevices(userId, bannedAt, revokedBy, now) {
  if (!bannedAt) return true;
  const stamp = "banned_at=eq." + encodeURIComponent(bannedAt);
  // A timestamp alone is not an identifier. Leave ambiguous rows for
  // individual review instead of lifting another account's device block.
  const others = await supabaseFetch(
    "/rest/v1/user_bans?select=user_id&" + stamp + "&user_id=neq." + encodeURIComponent(userId) + "&limit=1",
    { service: true }
  );
  if (!others.ok || !Array.isArray(others.data) || others.data.length) return false;
  return forAccountDevices(userId, ids =>
    supabaseFetch("/rest/v1/device_bans?" + stamp + "&device_id=in.(" + ids.map(encodeURIComponent).join(",") + ")", {
      method: "PATCH",
      service: true,
      body: { revoked_at: now, revoked_by: revokedBy, updated_at: now },
    })
  );
}

async function revokeAccountBan(userId, revokedBy) {
  const now = new Date().toISOString();
  const rowRes = await supabaseFetch(
    `/rest/v1/user_bans?select=banned_at&user_id=eq.${encodeURIComponent(
      userId
    )}&limit=1`,
    { service: true }
  ).catch(() => ({ ok: false }));
  if (!rowRes.ok || !Array.isArray(rowRes.data)) throw new Error("Could not read account ban.");
  const bannedAt = rowRes.data[0]?.banned_at;

  const write = await supabaseFetch(
    `/rest/v1/user_bans?user_id=eq.${encodeURIComponent(userId)}`,
    {
      method: "PATCH",
      service: true,
      body: { revoked_at: now, revoked_by: revokedBy, updated_at: now },
    }
  );
  const authRes = await supabaseFetch(
    `/auth/v1/admin/users/${encodeURIComponent(userId)}`,
    { method: "PUT", service: true, body: { ban_duration: "none" } }
  );
  const devicesOk = write.ok && await revokeAccountDevices(userId, bannedAt, revokedBy, now).catch(() => false);
  return { tableOk: write.ok, devicesOk, authOk: authRes.ok };
}

// An IP ban only creates an IP row. It does not own any device bans.
async function revokeIpBan(ip, revokedBy) {
  const now = new Date().toISOString();
  const write = await supabaseFetch(
    `/rest/v1/ip_bans?ip=eq.${encodeURIComponent(ip)}`,
    {
      method: "PATCH",
      service: true,
      body: { revoked_at: now, revoked_by: revokedBy, updated_at: now },
    }
  );
  return { tableOk: write.ok };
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
      const [
        users,
        chatsRes,
        guestsRes,
        bansRes,
        ipBansRes,
        deviceBansRes,
        accountDevicesRes,
        accountCount,
        chatCount,
        messageCount,
        guestCount,
      ] = await Promise.all([
        listAllUsers(),
        supabaseFetch(
          "/rest/v1/chats?select=id,user_id,title,model,created_at,updated_at&order=updated_at.desc&limit=500",
          { service: true }
        ),
        supabaseFetch(
          "/rest/v1/guest_sessions?select=*&order=last_seen.desc&limit=500",
          { service: true }
        ),
        supabaseFetch(
          "/rest/v1/user_bans?select=*&order=banned_at.desc&limit=2000",
          { service: true }
        ),
        supabaseFetch(
          "/rest/v1/ip_bans?select=*&order=banned_at.desc&limit=2000",
          { service: true }
        ),
        supabaseFetch(
          "/rest/v1/device_bans?select=*&order=banned_at.desc&limit=2000",
          { service: true }
        ),
        supabaseFetch(
          "/rest/v1/account_devices?select=*&order=last_seen.desc&limit=5000",
          { service: true }
        ),
        countRows("profiles"),
        countRows("chats"),
        countRows("messages"),
        countRows("guest_sessions"),
      ]);

      if ([chatsRes, guestsRes, bansRes, ipBansRes, deviceBansRes, accountDevicesRes].some((result) => !result.ok || !Array.isArray(result.data))) {
        return json(res, 503, { error: "The owner overview could not load all of its data. Try again." });
      }

      const chats = Array.isArray(chatsRes.data) ? chatsRes.data : [];
      const guests = Array.isArray(guestsRes.data) ? guestsRes.data : [];
      const banRows = Array.isArray(bansRes.data) ? bansRes.data : [];
      const ipBanRows = Array.isArray(ipBansRes.data) ? ipBansRes.data : [];
      const deviceBanRows = Array.isArray(deviceBansRes.data)
        ? deviceBansRes.data
        : [];
      const accountDeviceRows = Array.isArray(accountDevicesRes.data)
        ? accountDevicesRes.data
        : [];
      const devicesReady = Boolean(accountDevicesRes.ok);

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

      // One active ban per account; the newest row wins.
      const bansByUser = new Map();
      for (const row of banRows) {
        if (bansByUser.has(row.user_id)) continue;
        const active = activeBanFromRow(row);
        if (active) bansByUser.set(row.user_id, active);
      }

      // Active guest bans, keyed by IP.
      const ipBans = new Map();
      for (const row of ipBanRows) {
        const ip = normalizeIp(row.ip);
        if (!ip || ipBans.has(ip)) continue;
        const active = activeBanFromRow(row);
        if (active) ipBans.set(ip, active);
      }

      // Active device bans, keyed by device id.
      const deviceBans = new Map();
      for (const row of deviceBanRows) {
        const deviceId = normalizeDeviceId(row.device_id);
        if (!deviceId || deviceBans.has(deviceId)) continue;
        const active = activeBanFromRow(row);
        if (active) {
          active.scope = "device";
          active.deviceId = deviceId;
          deviceBans.set(deviceId, active);
        }
      }

      // Every browser/IP pair we have seen for an account.
      const devicesByUser = new Map();
      for (const device of accountDeviceRows) {
        const deviceId = normalizeDeviceId(device.device_id);
        if (!deviceId) continue;
        const list = devicesByUser.get(device.user_id) || [];
        if (list.length < 20) {
          list.push({
            device_id: deviceId,
            ip: device.ip || "",
            user_agent: device.user_agent || "",
            first_seen: device.first_seen || null,
            last_seen: device.last_seen || null,
            ban: deviceBans.get(deviceId) || null,
          });
        }
        devicesByUser.set(device.user_id, list);
      }

      // An account/IP ban also writes sibling device rows with the same
      // timestamp. Count that ban once in the "Banned" total, but still
      // count a device banned on its own.
      const primaryStamps = new Set(
        [...bansByUser.values(), ...ipBans.values()]
          .map((ban) => ban.bannedAt)
          .filter(Boolean)
      );
      let extraDeviceBans = 0;
      for (const ban of deviceBans.values()) {
        if (!ban.bannedAt || !primaryStamps.has(ban.bannedAt)) {
          extraDeviceBans += 1;
        }
      }

      return json(res, 200, {
        ok: true,
        admin: admin.email,
        stats: {
          accounts: accountCount || users.length,
          chats: chatCount,
          messages: messageCount,
          guests: guestCount,
          banned: bansByUser.size + ipBans.size + extraDeviceBans,
          bannedAccounts: bansByUser.size,
          bannedIps: ipBans.size,
          bannedDevices: deviceBans.size,
        },
        devicesReady,
        users: users.map((user) => ({
          ...safeUser(user),
          chats: chatsByUser.get(user.id) || [],
          devices: devicesByUser.get(user.id) || [],
          ban: bansByUser.get(user.id) || null,
        })),
        guests: guests.map((guest) => ({
          ...guest,
          ban: ipBans.get(normalizeIp(guest.ip)) || null,
          deviceBan: deviceBans.get(normalizeDeviceId(guest.device_id)) || null,
        })),
      });
    }

    if (action === "user_detail") {
      const userId = String(body?.userId || "").trim();
      if (!/^[a-f0-9-]{36}$/i.test(userId)) {
        return json(res, 400, { error: "Missing or invalid userId." });
      }

      const userRes = await supabaseFetch(
        `/auth/v1/admin/users/${encodeURIComponent(userId)}`,
        { service: true }
      );
      if (!userRes.ok) return json(res, 404, { error: "User not found." });

      const [chats, ban, devicesRes] = await Promise.all([
        loadChatsForUser(userId),
        banForUser(userRes.data),
        supabaseFetch(
          `/rest/v1/account_devices?select=*&user_id=eq.${encodeURIComponent(
            userId
          )}&order=last_seen.desc&limit=20`,
          { service: true }
        ),
      ]);

      if (!devicesRes.ok || !Array.isArray(devicesRes.data)) throw new Error("Incomplete admin data.");
      const devices = Array.isArray(devicesRes.data) ? devicesRes.data : [];
      const ids = devices
        .map((device) => normalizeDeviceId(device.device_id))
        .filter(Boolean);
      let deviceBans = new Map();
      if (ids.length) {
        const banRes = await supabaseFetch(
          `/rest/v1/device_bans?select=*&device_id=in.(${ids
            .map(encodeURIComponent)
            .join(",")})&limit=100`,
          { service: true }
        );
        if (!banRes.ok || !Array.isArray(banRes.data)) throw new Error("Incomplete admin data.");
        const rows = Array.isArray(banRes.data) ? banRes.data : [];
        for (const row of rows) {
          const active = activeBanFromRow(row);
          if (!active) continue;
          active.scope = "device";
          active.deviceId = row.device_id;
          deviceBans.set(row.device_id, active);
        }
      }

      return json(res, 200, {
        ok: true,
        user: safeUser(userRes.data),
        ban,
        chats,
        devicesReady: Boolean(devicesRes.ok),
        devices: devices.map((device) => ({
          device_id: device.device_id,
          ip: device.ip || "",
          user_agent: device.user_agent || "",
          first_seen: device.first_seen || null,
          last_seen: device.last_seen || null,
          ban: deviceBans.get(device.device_id) || null,
        })),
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
      if (!guestRes.ok || !Array.isArray(guestRes.data)) throw new Error("Incomplete admin data.");
      const guest = Array.isArray(guestRes.data) ? guestRes.data[0] : null;
      if (!guest) return json(res, 404, { error: "Guest not found." });

      // Fetch ALL chats for this guest device (paged) so the owner can review the full history.
      const chats = [];
      for (let offset = 0; offset < 5000; offset += 500) {
        const chatsRes = await supabaseFetch(
          `/rest/v1/guest_chats?select=*&device_id=eq.${encodeURIComponent(guest.device_id)}&order=updated_at.desc&limit=500&offset=${offset}`,
          { service: true }
        );
        if (!chatsRes.ok || !Array.isArray(chatsRes.data)) throw new Error("Incomplete admin data.");
        const batch = Array.isArray(chatsRes.data) ? chatsRes.data : [];
        chats.push(...batch);
        if (batch.length < 500) break;
      }

      const [ban, deviceBan] = await Promise.all([
        ipBanForIp(guest.ip),
        deviceBanForId(guest.device_id),
      ]);

      return json(res, 200, {
        ok: true,
        guest,
        ban,
        deviceBan,
        chats,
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

    if (action === "ban_user") {
      const userId = String(body?.userId || "").trim();
      const reason = String(body?.reason || "").trim().slice(0, 300);
      if (!/^[a-f0-9-]{36}$/i.test(userId)) {
        return json(res, 400, { error: "Missing or invalid userId." });
      }
      const window = resolveBanWindow(body);
      if (!window) {
        return json(res, 400, { error: "Enter a ban length of at least one minute." });
      }

      const userRes = await supabaseFetch(
        `/auth/v1/admin/users/${encodeURIComponent(userId)}`,
        { service: true }
      );
      if (!userRes.ok) return json(res, 404, { error: "User not found." });

      const email = String(userRes.data?.email || "").toLowerCase();
      if (email && email === admin.email.toLowerCase()) {
        return json(res, 400, { error: "You cannot ban the owner account." });
      }

      const now = new Date();
      const write = await supabaseFetch("/rest/v1/user_bans?on_conflict=user_id", {
        method: "POST",
        service: true,
        headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: [
          {
            user_id: userId,
            reason,
            banned_at: now.toISOString(),
            expires_at: window.expiresAt,
            banned_by: admin.email,
            revoked_at: null,
            revoked_by: null,
            updated_at: now.toISOString(),
          },
        ],
      });
      if (!write.ok) {
        return json(res, 500, {
          error:
            "Could not save the ban. Run supabase-bans.sql in Supabase, then try again.",
        });
      }

      // Also block new sign-ins at Supabase Auth. App-level enforcement
      // already works even if this call fails.
      const authRes = await supabaseFetch(
        `/auth/v1/admin/users/${encodeURIComponent(userId)}`,
        {
          method: "PUT",
          service: true,
          body: { ban_duration: window.authDuration },
        }
      );

      // Lock the browsers this account has used so signing out and
      // continuing as a guest does not lift the ban.
      const devicesOk = await banDevicesForUser(userId, {
        reason,
        window,
        bannedBy: admin.email,
        now,
      }).catch(() => false);

      const row = Array.isArray(write.data) ? write.data[0] : write.data;
      return json(res, 200, {
        ok: true,
        ban: activeBanFromRow(row),
        authBanned: authRes.ok,
        warning: [
          authRes.ok ? "" : "The app ban is active, but the sign-in block could not be applied.",
          devicesOk ? "" : "Some devices could not be blocked. Review the account devices and retry.",
        ].filter(Boolean).join(" "),
      });
    }

    if (action === "unban_user") {
      const userId = String(body?.userId || "").trim();
      if (!/^[a-f0-9-]{36}$/i.test(userId)) {
        return json(res, 400, { error: "Missing or invalid userId." });
      }

      const result = await revokeAccountBan(userId, admin.email);
      if (!result.tableOk) {
        return json(res, 500, {
          error:
            "Could not revoke the ban. Run supabase-bans.sql in Supabase, then try again.",
        });
      }

      return json(res, 200, {
        ok: true,
        authUnbanned: result.authOk,
        warning: [
          result.authOk ? "" : "The sign-in block could not be removed.",
          result.devicesOk ? "" : "Some device bans could not be safely cleared. Review this account’s devices.",
        ].filter(Boolean).join(" "),
      });
    }

    if (action === "ban_ip") {
      const ip = normalizeIp(body?.ip);
      const reason = String(body?.reason || "").trim().slice(0, 300);
      if (!isIpLike(ip)) {
        return json(res, 400, { error: "Missing or invalid IP address." });
      }
      const window = resolveBanWindow(body);
      if (!window) {
        return json(res, 400, { error: "Enter a ban length of at least one minute." });
      }

      const now = new Date();
      const write = await supabaseFetch("/rest/v1/ip_bans?on_conflict=ip", {
        method: "POST",
        service: true,
        headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: [
          {
            ip,
            reason,
            banned_at: now.toISOString(),
            expires_at: window.expiresAt,
            banned_by: admin.email,
            revoked_at: null,
            revoked_by: null,
            updated_at: now.toISOString(),
          },
        ],
      });
      if (!write.ok) {
        return json(res, 500, {
          error:
            "Could not save the IP ban. Run supabase-ip-bans.sql in Supabase, then try again.",
        });
      }

      const row = Array.isArray(write.data) ? write.data[0] : write.data;
      return json(res, 200, { ok: true, ban: activeBanFromRow(row), ip });
    }

    if (action === "unban_ip") {
      const ip = normalizeIp(body?.ip);
      if (!isIpLike(ip)) {
        return json(res, 400, { error: "Missing or invalid IP address." });
      }

      const result = await revokeIpBan(ip, admin.email);
      if (!result.tableOk) {
        return json(res, 500, {
          error:
            "Could not revoke the IP ban. Run supabase-ip-bans.sql in Supabase, then try again.",
        });
      }

      return json(res, 200, { ok: true, ip });
    }

    if (action === "ban_device") {
      const deviceId = normalizeDeviceId(body?.deviceId);
      const reason = String(body?.reason || "").trim().slice(0, 300);
      if (!deviceId) {
        return json(res, 400, { error: "Missing or invalid device id." });
      }
      const window = resolveBanWindow(body);
      if (!window) {
        return json(res, 400, { error: "Enter a ban length of at least one minute." });
      }

      const now = new Date();
      const write = await supabaseFetch(
        "/rest/v1/device_bans?on_conflict=device_id",
        {
          method: "POST",
          service: true,
          headers: {
            Prefer: "resolution=merge-duplicates,return=representation",
          },
          body: [
            {
              device_id: deviceId,
              reason,
              banned_at: now.toISOString(),
              expires_at: window.expiresAt,
              banned_by: admin.email,
              revoked_at: null,
              revoked_by: null,
              updated_at: now.toISOString(),
            },
          ],
        }
      );
      if (!write.ok) {
        return json(res, 500, {
          error:
            "Could not save the device ban. Run supabase-device-bans.sql in Supabase, then try again.",
        });
      }

      const row = Array.isArray(write.data) ? write.data[0] : write.data;
      return json(res, 200, {
        ok: true,
        ban: { ...activeBanFromRow(row), scope: "device", deviceId },
        deviceId,
      });
    }

    if (action === "unban_device") {
      const deviceId = normalizeDeviceId(body?.deviceId);
      if (!deviceId) {
        return json(res, 400, { error: "Missing or invalid device id." });
      }

      const result = await revokeDeviceBan(deviceId, admin.email);
      if (!result.tableOk) {
        return json(res, 500, {
          error:
            "Could not revoke the device ban. Run supabase-device-bans.sql in Supabase, then try again.",
        });
      }

      return json(res, 200, { ok: true, deviceId });
    }

    if (action === "delete_user") {
      const userId = String(body?.userId || "").trim();
      const confirmEmail = String(body?.confirmEmail || "").trim().toLowerCase();
      if (!/^[a-f0-9-]{36}$/i.test(userId)) {
        return json(res, 400, { error: "Missing or invalid userId." });
      }
      if (userId.toLowerCase() === admin.userId.toLowerCase()) {
        return json(res, 403, { error: "The owner account cannot be deleted from this console." });
      }

      const userRes = await supabaseFetch(
        `/auth/v1/admin/users/${encodeURIComponent(userId)}`,
        { service: true }
      );
      if (!userRes.ok) return json(res, 404, { error: "User not found." });

      const actualEmail = String(userRes.data?.email || "").toLowerCase();
      if (actualEmail === admin.email) return json(res, 403, { error: "Cannot delete the owner." });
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
