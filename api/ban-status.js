/* =========================================================
   ShivanshAI — account ban status

   The signed-in browser calls this to learn whether the account
   is currently banned. The token is verified server-side; no
   client-side flag is trusted. Used by the app gate and the
   banned screen, which both refresh automatically.
   ========================================================= */

const {
  json,
  readBody,
  sameOrigin,
  applyCors,
  getBearer,
  accountFromToken,
  banForUser,
  ipBanForIp,
  deviceBanForId,
  normalizeDeviceId,
  logAccountDevice,
  supabaseFetch,
  clientIp,
  consumeSharedRateLimits,
  getConfig,
} = require("./_admin.js");

// Keep signed-in device/IP history fresh without writing on every
// 2-second ban check. Keyed by account + browser + network.
const deviceLogAt = new Map();
const DEVICE_LOG_INTERVAL = 10 * 60 * 1000;

async function rememberAccountDevice({ userId, deviceId, ip, userAgent }) {
  if (!userId || !deviceId) return;
  const key = `${userId}:${deviceId}:${ip}`;
  const last = deviceLogAt.get(key) || 0;
  if (Date.now() - last < DEVICE_LOG_INTERVAL) return;
  if (deviceLogAt.size > 5000) deviceLogAt.clear();
  deviceLogAt.set(key, Date.now());
  await logAccountDevice({ userId, deviceId, ip, userAgent }).catch(() => null);
}

function bannedPayload(scope, ban, signedIn) {
  return {
    ok: true,
    signedIn: Boolean(signedIn),
    banned: true,
    scope,
    reason: ban.reason || "",
    permanent: Boolean(ban.permanent),
    expiresAt: ban.expiresAt || null,
    bannedAt: ban.bannedAt || null,
    bannedBy: ban.bannedBy || "",
    ip: ban.ip || "",
  };
}

async function status(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  applyCors(req, res);

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== "POST") {
    return json(res, 405, { error: "Method not allowed." });
  }
  if (!sameOrigin(req)) {
    return json(res, 403, { error: "Cross-origin requests are not allowed." });
  }

  const { serviceRoleKey } = getConfig();
  if (!serviceRoleKey) {
    return json(res, 503, {
      error: "Account status is unavailable because the server is not configured.",
    });
  }

  const token = getBearer(req);

  let body = req.body;
  if (body === undefined) {
    try {
      body = await readBody(req);
    } catch {
      body = {};
    }
  }
  const deviceId = normalizeDeviceId(body?.deviceId);

  const [limit] = await consumeSharedRateLimits([`ban-status:ip:${clientIp(req)}`], 300, 60_000);
  if (!limit.allowed) {
    res.setHeader("Retry-After", String(Math.ceil(limit.retryAfterMs / 1000)));
    return json(res, 429, { error: "Too many checks. Try again shortly.", retryAfterMs: limit.retryAfterMs });
  }

  // Guests have no account, so a guest ban is keyed by request IP and
  // the browser's device id.
  if (!token) {
    const [ipBan, deviceBan] = await Promise.all([
      ipBanForIp(clientIp(req)), deviceBanForId(deviceId),
    ]);
    if (ipBan) return json(res, 200, bannedPayload("ip", ipBan, false));
    if (deviceBan) {
      return json(res, 200, bannedPayload("device", deviceBan, false));
    }
    return json(res, 200, { ok: true, signedIn: false, banned: false });
  }

  const account = await accountFromToken(token);
  let user = account.user;
  let banned = account.banned;

  // A banned account's token is still valid proof of identity, but
  // Supabase refuses the normal user lookup. Read the account with the
  // service role so the notice can show the stored reason and end date.
  if (banned && /^[a-f0-9-]{36}$/i.test(account.userId)) {
    const accountRes = await supabaseFetch(
      `/auth/v1/admin/users/${encodeURIComponent(account.userId)}`,
      { service: true }
    );
    if (accountRes.ok && accountRes.data?.id) user = accountRes.data;
    else user = { id: account.userId, email: account.email, banned_until: null };
  }

  if (!user) {
    return json(res, 401, { error: "Your session is invalid. Sign in again." });
  }

  // Record the account's browser and IP so the owner can see where the
  // account is used and lock a device even before it sends a message.
  await rememberAccountDevice({
    userId: user.id,
    deviceId,
    ip: clientIp(req),
    userAgent: String(req.headers["user-agent"] || "").slice(0, 300),
  });

  const ban = banned
    ? (await banForUser(user)) || {
        active: true,
        reason: "",
        bannedAt: null,
        expiresAt: user.banned_until || null,
        permanent: false,
        bannedBy: "",
      }
    : await banForUser(user);

  if (!ban) {
    // Even an unbanned account can be blocked by a device ban written
    // for an earlier account on the same browser.
    const deviceBan = await deviceBanForId(deviceId);
    if (deviceBan) {
      return json(res, 200, bannedPayload("device", deviceBan, true));
    }
    return json(res, 200, {
      ok: true,
      signedIn: true,
      banned: false,
      email: user.email || "",
    });
  }

  return json(res, 200, bannedPayload("account", ban, true));
}

module.exports = async function handler(req, res) {
  try {
    await status(req, res);
  } catch {
    if (!res.headersSent) json(res, 503, { error: "Account checks are temporarily unavailable." });
  }
};
