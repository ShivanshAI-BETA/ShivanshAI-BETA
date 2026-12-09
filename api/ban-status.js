/* =========================================================
   ShivanshAI — account ban status

   The signed-in browser calls this to learn whether the account
   is currently banned. The token is verified server-side; no
   client-side flag is trusted. Used by the app gate and the
   banned screen, which both refresh automatically.
   ========================================================= */

const {
  json,
  sameOrigin,
  getBearer,
  accountFromToken,
  banForUser,
  ipBanForIp,
  supabaseFetch,
  clientIp,
  rateLimit,
  getConfig,
} = require("./_admin.js");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");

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

  if (!rateLimit(`ban-status:${clientIp(req)}`, 300, 60_000)) {
    return json(res, 429, { error: "Too many checks. Try again shortly." });
  }

  // Guests have no account, so a guest ban is keyed by request IP.
  if (!token) {
    const ipBan = await ipBanForIp(clientIp(req));
    if (!ipBan) {
      return json(res, 200, { ok: true, signedIn: false, banned: false });
    }
    return json(res, 200, {
      ok: true,
      signedIn: false,
      banned: true,
      scope: "ip",
      reason: ipBan.reason || "",
      evidence: ipBan.evidence || "",
      permanent: Boolean(ipBan.permanent),
      expiresAt: ipBan.expiresAt || null,
      bannedAt: ipBan.bannedAt || null,
      bannedBy: ipBan.bannedBy || "",
      ip: ipBan.ip || "",
    });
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

  const ban = banned
    ? (await banForUser(user)) || {
        active: true,
        reason: "",
        evidence: "",
        bannedAt: null,
        expiresAt: user.banned_until || null,
        permanent: false,
        bannedBy: "",
      }
    : await banForUser(user);

  if (!ban) {
    return json(res, 200, {
      ok: true,
      signedIn: true,
      banned: false,
      email: user.email || "",
    });
  }

  return json(res, 200, {
    ok: true,
    signedIn: true,
    banned: true,
    scope: "account",
    reason: ban.reason || "",
    evidence: ban.evidence || "",
    permanent: Boolean(ban.permanent),
    expiresAt: ban.expiresAt || null,
    bannedAt: ban.bannedAt || null,
    bannedBy: ban.bannedBy || "",
  });
};
