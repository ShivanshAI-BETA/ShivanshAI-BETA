/* =========================================================
   ShivanshAI — AI ban appeals

   A person banned by automatic moderation can ask the owner to
   review it. The ticket stores the exact message that triggered
   the ban, the moderation reason, and the person's explanation.
   Only the server writes tickets; the owner console resolves them
   through /api/admin.

   Manual bans are not appealable here: a human already made that
   decision, and the ban screen shows the contact address instead.
   ========================================================= */

const {
  json,
  readBody,
  sameOrigin,
  getBearer,
  accountFromToken,
  banForUser,
  ipBanForIp,
  supabaseFetch,
  clientIp,
  rateLimit,
  getConfig,
  normalizeIp,
  isIpLike,
} = require("./_admin.js");

const MAX_NOTE = 1000;
const UUID = /^[a-f0-9-]{36}$/i;

/* Resolve the caller the same way /api/ban-status does, then load
   their active ban from the server-side table. */
async function banForRequest(req) {
  const token = getBearer(req);
  if (token) {
    const account = await accountFromToken(token);
    if (account.banned) {
      const ban = account.userId
        ? await banForUser({ id: account.userId })
        : null;
      return {
        signedIn: true,
        invalid: false,
        userId: account.userId,
        email: account.email,
        ip: "",
        ban,
      };
    }
    if (!account.ok) {
      return { signedIn: true, invalid: true, userId: "", email: "", ip: "", ban: null };
    }
    const ban = await banForUser(account.user);
    return {
      signedIn: true,
      invalid: false,
      userId: account.userId,
      email: account.email,
      ip: "",
      ban,
    };
  }

  const ip = normalizeIp(clientIp(req));
  const ban = await ipBanForIp(ip);
  return {
    signedIn: false,
    invalid: false,
    userId: "",
    email: "",
    ip,
    ban: isIpLike(ip) ? ban : null,
    banIp: ip,
  };
}

function subjectFrom(viewer) {
  return viewer.signedIn
    ? { scope: "account", userId: viewer.userId, ip: "" }
    : { scope: "ip", userId: "", ip: viewer.ip };
}

function subjectFilter(subject) {
  return subject.scope === "account"
    ? `user_id=eq.${encodeURIComponent(subject.userId)}`
    : `ip=eq.${encodeURIComponent(subject.ip)}`;
}

/* A ticket belongs to one ban. The ban's started-at timestamp is the
   snapshot, so a later ban always gets a fresh ticket instead of
   inheriting an old accepted or denied decision. */
async function appealForBan(subject, ban) {
  if (!ban?.bannedAt) return null;
  const res = await supabaseFetch(
    `/rest/v1/ban_appeals?select=*&${subjectFilter(subject)}` +
      `&ban_banned_at=eq.${encodeURIComponent(ban.bannedAt)}` +
      `&order=created_at.desc&limit=1`,
    { service: true }
  );
  if (!res.ok) return null;
  return Array.isArray(res.data) ? res.data[0] || null : null;
}

/* Older versions allowed only one open ticket per person. If a new ban
   arrives while an older ticket is still open, close the old one so the
   unique index cannot block the new ticket. The old ban is no longer
   active, and the owner console says the ticket was closed automatically. */
async function closeStaleOpenAppeals(subject, ban) {
  if (!ban?.bannedAt) return;
  const res = await supabaseFetch(
    `/rest/v1/ban_appeals?select=*&${subjectFilter(subject)}&status=eq.open`,
    { service: true }
  );
  if (!res.ok) return;
  const rows = Array.isArray(res.data) ? res.data : [];
  const now = new Date().toISOString();
  for (const row of rows) {
    if (isSameBan(row, ban)) continue;
    await supabaseFetch(
      `/rest/v1/ban_appeals?id=eq.${encodeURIComponent(row.id)}&status=eq.open`,
      {
        method: "PATCH",
        service: true,
        body: {
          status: "denied",
          resolved_at: now,
          resolved_by: "system",
          decision_note:
            "Closed automatically because this appeal was for an earlier ban.",
          updated_at: now,
        },
      }
    );
  }
}

function publicAppeal(appeal) {
  if (!appeal) return null;
  return {
    id: appeal.id,
    status: appeal.status,
    createdAt: appeal.created_at || null,
    resolvedAt: appeal.resolved_at || null,
  };
}

function isSameBan(appeal, ban) {
  if (!appeal?.ban_banned_at || !ban?.bannedAt) return false;
  return (
    new Date(appeal.ban_banned_at).getTime() ===
    new Date(ban.bannedAt).getTime()
  );
}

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
    return json(res, 503, { error: "Human review is not available right now." });
  }

  if (!rateLimit(`appeal:${clientIp(req)}`, 20, 60_000)) {
    return json(res, 429, { error: "Too many requests. Try again shortly." });
  }

  let body;
  try {
    body = await readBody(req);
  } catch {
    return json(res, 400, { error: "Bad request." });
  }
  const action = body?.action === "status" ? "status" : "create";

  const viewer = await banForRequest(req);
  if (viewer.invalid) {
    return json(res, 401, { error: "Your session is invalid. Sign in again." });
  }

  const subject = subjectFrom(viewer);
  const ban = viewer.ban;
  const canAppeal = Boolean(
    ban?.active && ban.bannedBy === "auto-moderation"
  );

  if (action === "status") {
    const appeal = canAppeal ? await appealForBan(subject, ban) : null;
    return json(res, 200, {
      ok: true,
      banned: Boolean(ban?.active),
      canAppeal,
      appeal: publicAppeal(appeal),
    });
  }

  if (!ban?.active) {
    return json(res, 403, {
      error: "You're not banned right now, so there is nothing to review.",
      code: "not_banned",
    });
  }
  if (ban.bannedBy !== "auto-moderation") {
    return json(res, 403, {
      error:
        "This ban was set by a person, not automatic moderation. Use the contact address on the ban screen to ask for a review.",
      code: "manual_ban",
    });
  }

  await closeStaleOpenAppeals(subject, ban);
  const existing = await appealForBan(subject, ban);
  if (existing) {
    return json(res, 200, {
      ok: true,
      alreadyOpen: existing.status === "open",
      alreadyReviewed: existing.status !== "open",
      appeal: publicAppeal(existing),
    });
  }

  const now = new Date().toISOString();
  const row = {
    scope: subject.scope,
    user_id:
      subject.scope === "account" && UUID.test(subject.userId)
        ? subject.userId
        : null,
    ip: subject.scope === "ip" ? subject.ip : "",
    email: String(viewer.email || "").slice(0, 200),
    evidence: String(ban.evidence || "").slice(0, 12_000),
    ban_reason: String(ban.reason || "").slice(0, 300),
    ban_banned_at: ban.bannedAt || null,
    message: String(body?.message || "").trim().slice(0, MAX_NOTE),
    status: "open",
    created_at: now,
    updated_at: now,
  };
  // Keep the whole chat with the ticket. Older bans have no transcript,
  // and a project that has not run the migration yet simply omits it.
  if (Array.isArray(ban.transcript) && ban.transcript.length) {
    row.transcript = ban.transcript;
  }

  let write = await supabaseFetch("/rest/v1/ban_appeals", {
    method: "POST",
    service: true,
    headers: { Prefer: "return=representation" },
    body: [row],
  });
  if (!write.ok && row.transcript) {
    const { transcript, ...legacy } = row;
    write = await supabaseFetch("/rest/v1/ban_appeals", {
      method: "POST",
      service: true,
      headers: { Prefer: "return=representation" },
      body: [legacy],
    });
  }

  if (!write.ok) {
    // A simultaneous submit (or a duplicate open ticket) is fine.
    const again = await appealForBan(subject, ban);
    if (again && again.status === "open") {
      return json(res, 200, {
        ok: true,
        alreadyOpen: true,
        appeal: publicAppeal(again),
      });
    }
    return json(res, 503, {
      error:
        "Human review isn't available right now. Please try again in a moment.",
    });
  }

  const created = Array.isArray(write.data) ? write.data[0] : write.data;
  return json(res, 200, {
    ok: true,
    alreadyOpen: false,
    appeal: publicAppeal(created),
  });
};
