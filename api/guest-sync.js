/* =========================================================
   ShivanshAI — guest session heartbeat

   Guest chats stay in the browser. This endpoint records only
   session metadata (a random device id, request IP, browser
   user agent, and last-seen time) so manual device and IP bans
   can be enforced. It never accepts or stores chat content and
   never returns another guest's data.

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
  // networks keeps the device ban; changing both evades these keys.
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
  const upsert = await supabaseFetch("/rest/v1/guest_sessions?on_conflict=device_id", {
    method: "POST",
    service: true,
    headers: {
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: {
      device_id: deviceId,
      ip,
      user_agent: userAgent,
      last_seen: new Date().toISOString(),
    },
  });
  if (!upsert.ok) return json(res, 500, { error: "Could not save guest session." });

  return json(res, 200, { ok: true });
};
