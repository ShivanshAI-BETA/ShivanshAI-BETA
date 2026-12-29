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
  consumeSharedRateLimits,
  getConfig,
  supabaseFetch,
  ipBanForIp,
  deviceBanForId,
  normalizeDeviceId,
} = require("./_admin.js");

const { randomUUID } = require("node:crypto");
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
      Number.isFinite(updatedAt) && updatedAt > 0 && updatedAt <= 8.64e15
        ? new Date(updatedAt).toISOString()
        : new Date().toISOString(),
    messages: Array.isArray(chat.messages)
      ? chat.messages.slice(0, MAX_MESSAGES).map((message) => ({
          role: message?.role === "user" ? "user" : "assistant",
          content: /data:image\//i.test(message?.content || "")
            ? "[Image available on the original device]"
            : String(message?.content || "").slice(0, MAX_MESSAGE_CHARS),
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
  const [limit] = await consumeSharedRateLimits([`guest-sync:ip:${ip}`], 120, 60_000);
  if (!limit.allowed) {
    res.setHeader("Retry-After", String(Math.ceil(limit.retryAfterMs / 1000)));
    return json(res, 429, { error: "Too many requests.", retryAfterMs: limit.retryAfterMs });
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
  let ipBan;
  let deviceBan;
  try {
    ipBan = await ipBanForIp(ip);
    deviceBan = await deviceBanForId(deviceId);
  } catch (error) {
    console.error("[guest-sync] ban lookup failed", error);
    return json(res, 503, { error: "Account safety checks are temporarily unavailable. Try again shortly." });
  }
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
  if (!Array.isArray(body?.chats) || body.chats.length > MAX_CHATS) {
    return json(res, 400, { error: "Invalid chat snapshot." });
  }
  const chats = body.chats.map(cleanChat);
  if (chats.some(chat => !chat) || new Set(chats.map(chat => chat.chat_id)).size !== chats.length) {
    return json(res, 400, { error: "Invalid or duplicate chat." });
  }

  const sessionRow = {
    device_id: deviceId,
    ip,
    user_agent: userAgent,
    last_seen: new Date().toISOString(),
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

  if (!sessionId) return json(res, 500, { error: "Could not identify guest session." });
  const atomic = await supabaseFetch("/rest/v1/rpc/replace_guest_snapshot", {
    method: "POST",
    service: true,
    body: {
      p_device_id: deviceId,
      p_guest_id: sessionId,
      p_chats: chats.map((chat) => ({ ...chat, updated_at: chat.updated_at })),
    },
  }).catch(() => null);
  if (atomic?.ok) return json(res, 200, { ok: true });
  if (atomic && atomic.status !== 404) {
    return json(res, 500, { error: "Could not atomically save guest chats." });
  }

  // Old installations remain usable during rollout. The migration enables
  // the transaction above, while this path preserves the prior safe ordering.
  // Resolve database IDs only within this device. Never trust a client-supplied row ID.
  const scope = "/rest/v1/guest_chats?device_id=eq." + encodeURIComponent(deviceId);
  const previous = await supabaseFetch(scope + "&select=id,chat_id&order=id", { service: true });
  if (!previous.ok || !Array.isArray(previous.data)) {
    return json(res, 500, { error: "Could not read guest snapshot." });
  }
  const byChat = new Map(previous.data.map(row => [row.chat_id, row.id]));
  const rows = chats.map(chat => ({
    ...chat, id: byChat.get(chat.chat_id) || randomUUID(), guest_id: sessionId, device_id: deviceId,
  }));
  if (rows.length) {
    const saved = await supabaseFetch("/rest/v1/guest_chats?on_conflict=id", {
      method: "POST", service: true,
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: rows,
    });
    if (!saved.ok) return json(res, 500, { error: "Could not save guest chats." });
  }

  // Prune only rows observed before the successful write.
  const kept = new Set(rows.map(row => row.id));
  const stale = previous.data.map(row => row.id).filter(id => !kept.has(id));
  for (let i = 0; i < stale.length; i += 80) {
    const deleted = await supabaseFetch(scope + "&id=in.(" + stale.slice(i, i + 80).join(",") + ")", {
      method: "DELETE", service: true,
    });
    if (!deleted.ok) return json(res, 500, { error: "Could not remove old guest chats." });
  }

  const countUpdate = await supabaseFetch(
    `/rest/v1/guest_sessions?id=eq.${encodeURIComponent(sessionId)}`,
    { method: "PATCH", service: true, body: { chat_count: chats.length, last_seen: new Date().toISOString() } }
  );
  if (!countUpdate.ok) return json(res, 500, { error: "Could not update guest session." });

  return json(res, 200, { ok: true });
};
