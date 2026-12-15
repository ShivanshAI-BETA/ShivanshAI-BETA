/* =========================================================
   ShivanshAI — guest chat snapshot

   Guest chats are saved to the server so the owner console can
   review them. This endpoint is write-only from the public side:
   it never returns another guest's data.

   Identity: the browser's random device id plus the request IP.
   The service_role key is used only here, server-side.
   ========================================================= */

const {
  json,
  readBody,
  sameOrigin,
  applyCors,
  clientIp,
  rateLimit,
  getConfig,
  supabaseFetch,
  ipBanForIp,
  deviceBanForId,
  normalizeDeviceId,
} = require("./_admin.js");

const MAX_CHATS = 200;
const MAX_MESSAGES = 200;
const MAX_MESSAGE_CHARS = 12_000;

function cleanChat(chat) {
  if (!chat || typeof chat !== "object") return null;
  const chatId = String(chat.id || "").trim().slice(0, 120);
  if (!chatId) return null;

  const updatedAt = Number(chat.updatedAt);
  return {
    chat_id: chatId,
    title: String(chat.title || "New conversation").slice(0, 200),
    model: String(chat.model || "ShivanshAI-1.1").slice(0, 120),
    updated_at:
      Number.isFinite(updatedAt) && updatedAt > 0
        ? new Date(updatedAt).toISOString()
        : new Date().toISOString(),
    messages: Array.isArray(chat.messages)
      ? chat.messages.slice(0, MAX_MESSAGES).map((message) => ({
          role: message?.role === "user" ? "user" : "assistant",
          content: String(message?.content || "").slice(0, MAX_MESSAGE_CHARS),
        }))
      : [],
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  applyCors(req, res);
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed." });
  if (!sameOrigin(req)) {
    return json(res, 403, { error: "Cross-origin requests are not allowed." });
  }

  const { serviceRoleKey } = getConfig();
  if (!serviceRoleKey) return json(res, 503, { error: "Guest sync is not configured." });

  const ip = clientIp(req);
  if (!rateLimit(`guest-sync:${ip}`, 120, 60_000)) {
    return json(res, 429, { error: "Too many requests." });
  }

  let body;
  try {
    body = await readBody(req);
  } catch {
    return json(res, 400, { error: "Bad request." });
  }

  const deviceId = normalizeDeviceId(body?.deviceId);
  if (!deviceId) {
    return json(res, 400, { error: "Invalid device id." });
  }

  // Block by network first, then by browser. A guest who changes
  // networks keeps the device ban; changing both evades these keys,
  // but the account/IP history still records the activity.
  const ipBan = await ipBanForIp(ip);
  if (ipBan) {
    return json(res, 403, {
      error: "You've been banned from ShivanshAI by its Moderation team.",
      code: "banned",
      scope: "ip",
      reason: ipBan.reason || "",
      permanent: Boolean(ipBan.permanent),
      expiresAt: ipBan.expiresAt || null,
    });
  }
  const deviceBan = await deviceBanForId(deviceId);
  if (deviceBan) {
    return json(res, 403, {
      error: "You've been banned from ShivanshAI by its Moderation team.",
      code: "banned",
      scope: "device",
      reason: deviceBan.reason || "",
      permanent: Boolean(deviceBan.permanent),
      expiresAt: deviceBan.expiresAt || null,
    });
  }

  const userAgent = String(req.headers["user-agent"] || "").slice(0, 300);
  const chats = Array.isArray(body?.chats)
    ? body.chats.slice(0, MAX_CHATS).map(cleanChat).filter(Boolean)
    : [];

  const sessionRow = {
    device_id: deviceId,
    ip,
    user_agent: userAgent,
    last_seen: new Date().toISOString(),
    chat_count: chats.length,
  };

  const upsert = await supabaseFetch("/rest/v1/guest_sessions?on_conflict=device_id", {
    method: "POST",
    service: true,
    headers: {
      Prefer: "resolution=merge-duplicates,return=representation",
    },
    body: sessionRow,
  });
  if (!upsert.ok) return json(res, 500, { error: "Could not save guest session." });

  const sessionId = Array.isArray(upsert.data) ? upsert.data[0]?.id : null;

  // Replace this device's stored snapshot with the latest one (bounded).
  await supabaseFetch(
    `/rest/v1/guest_chats?device_id=eq.${encodeURIComponent(deviceId)}`,
    { method: "DELETE", service: true }
  );

  if (chats.length) {
    const rows = chats.map((chat) => ({
      ...chat,
      ...(sessionId ? { guest_id: sessionId } : {}),
      device_id: deviceId,
    }));
    const insert = await supabaseFetch("/rest/v1/guest_chats", {
      method: "POST",
      service: true,
      body: rows,
    });
    if (!insert.ok) return json(res, 500, { error: "Could not save guest chats." });
  }

  return json(res, 200, { ok: true });
};
