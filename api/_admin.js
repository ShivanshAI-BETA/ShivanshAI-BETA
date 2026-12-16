/* =========================================================
   ShivanshAI — shared server-side admin guard

   SECURITY: admin access is decided only here on the server.
   The caller's Supabase access token is verified with Supabase
   Auth, then the verified email is compared with ADMIN_EMAIL.
   Client-side JavaScript can hide or show the panel, but it can
   never grant access to these endpoints.

   The service_role key is read from server environment only and
   is never returned to the browser or committed to this repo.
   ========================================================= */

const ADMIN_EMAIL = "shivanshprint11@gmail.com";
const DEFAULT_PROJECT_URL = "https://swzmttwzohfoglnpkfxh.supabase.co";
const DEFAULT_PUBLISHABLE_KEY = "sb_publishable_91jCSQa_s-B_kuU_1g5HKg_9x0Pt1GD";
const PERMANENT_BAN_DURATION = "876000h"; // about 100 years

// Supabase Auth reads ban_duration as a Go duration and has no "d" unit.
function goDuration(ms) {
  let seconds = Math.max(60, Math.round(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  seconds -= hours * 3600;
  const minutes = Math.floor(seconds / 60);
  seconds -= minutes * 60;
  let out = "";
  if (hours) out += `${hours}h`;
  if (minutes) out += `${minutes}m`;
  if (seconds) out += `${seconds}s`;
  return out || "1m";
}

function getConfig() {
  return {
    projectUrl: String(process.env.SUPABASE_URL || DEFAULT_PROJECT_URL).replace(/\/+$/, ""),
    serviceRoleKey:
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_SERVICE_KEY ||
      process.env.SUPABASE_SERVICE_ROLE ||
      "",
    anonKey:
      process.env.SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      DEFAULT_PUBLISHABLE_KEY,
    adminEmail: ADMIN_EMAIL,
  };
}

function json(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.end(JSON.stringify(payload));
}

function getBearer(req) {
  const header = req.headers.authorization || req.headers.Authorization || "";
  const match = String(header).match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 500_000) {
        reject(new Error("too-large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error("bad-json"));
      }
    });
    req.on("error", reject);
  });
}

function allowedExtensionOrigins() {
  return String(process.env.ALLOWED_EXTENSION_ORIGINS || "")
    .split(/[,\s]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function allowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return "";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  try {
    if (host && new URL(origin).host === host) return origin;
  } catch {
    /* ignore */
  }
  // Dev convenience: local web app origins can call local API.
  try {
    const u = new URL(origin);
    const h = u.hostname;
    if (h === "localhost" || h === "127.0.0.1" || h === "[::1]") return origin;
  } catch {
    /* ignore */
  }

  const allow = allowedExtensionOrigins();
  // Allow configured chrome-extension IDs/origins. If no allowlist is set,
  // allow any chrome-extension origin so local unpacked installs work per user.
  try {
    const u = new URL(origin);
    if (u.protocol === "chrome-extension:") {
      if (!allow.length || allow.includes(origin) || allow.includes(u.host) || allow.includes("chrome-extension:*")) return origin;
      return "";
    }
  } catch {
    /* ignore */
  }
  if (allow.includes(origin)) return origin;
  return "";
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // curl / server-side calls have no Origin
  return Boolean(allowedOrigin(req));
}

function applyCors(req, res) {
  const origin = allowedOrigin(req);
  if (!origin) return "";
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("Vary", "Origin");
  return origin;
}

function requestOrigin(req) {
  const proto = req.headers["x-forwarded-proto"] || (req.socket?.encrypted ? "https" : "http");
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return host ? `${String(proto).split(",")[0].trim()}://${host}` : "";
}

function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded) return forwarded.split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
}

/* Small in-memory guard so a public write endpoint cannot be hammered.
   Vercel may run several instances, so this is a speed bump, not a wall. */
const buckets = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const entry = buckets.get(key);
  if (!entry || now - entry.start > windowMs) {
    buckets.set(key, { start: now, count: 1 });
    return true;
  }
  entry.count += 1;
  if (entry.count > max) return false;
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) {
      if (now - v.start > windowMs) buckets.delete(k);
    }
  }
  return true;
}

async function supabaseFetch(path, { method = "GET", headers = {}, body, service = false } = {}) {
  const { projectUrl, serviceRoleKey, anonKey } = getConfig();
  const key = service ? serviceRoleKey : anonKey;
  const res = await fetch(`${projectUrl}${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { ok: res.ok, status: res.status, data, headers: res.headers };
}

async function countRows(table, filter = "") {
  const { projectUrl, serviceRoleKey } = getConfig();
  const query = `${projectUrl}/rest/v1/${table}?select=id&limit=1${filter ? `&${filter}` : ""}`;
  const res = await fetch(query, {
    method: "HEAD",
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      Prefer: "count=exact",
    },
  });
  const range = res.headers.get("content-range") || "";
  const total = Number(range.split("/")[1]);
  return Number.isFinite(total) ? total : 0;
}

/* Everything returned to the admin panel about a user is deliberately
   allow-listed. Password hashes, refresh tokens, and raw metadata stay in
   Supabase and never travel to the browser. */
function safeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email || "",
    name: user.user_metadata?.full_name || user.user_metadata?.name || "",
    provider: user.app_metadata?.provider || user.identities?.[0]?.provider || "email",
    providers: Array.isArray(user.identities)
      ? [...new Set(user.identities.map((i) => i.provider).filter(Boolean))]
      : [],
    created_at: user.created_at || null,
    last_sign_in_at: user.last_sign_in_at || null,
    email_confirmed_at: user.email_confirmed_at || null,
    banned_until: user.banned_until || null,
    avatar_url: user.user_metadata?.avatar_url || "",
  };
}

async function requireAdmin(req, res) {
  const { serviceRoleKey, adminEmail } = getConfig();
  if (!serviceRoleKey) {
    json(res, 503, {
      error:
        "Admin backend is not configured. Add SUPABASE_SERVICE_ROLE_KEY to the server environment.",
    });
    return null;
  }

  const token = getBearer(req);
  if (!token) {
    json(res, 401, { error: "Sign in as the admin account to continue." });
    return null;
  }

  // Verify the caller's token with Supabase Auth, server-side.
  const { ok, data } = await supabaseFetch("/auth/v1/user", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const email = String(data?.email || "").toLowerCase();
  if (!ok || !email) {
    json(res, 401, { error: "Your session is invalid. Sign in again." });
    return null;
  }
  if (email !== adminEmail.toLowerCase()) {
    json(res, 403, { error: "This account does not have admin access." });
    return null;
  }

  return { email, userId: data.id, token };
}

/* Decode a JWT payload without trusting it. Only used after Supabase
   itself has confirmed the token is valid but the account is banned. */
function decodeJwtPayload(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return null;
    const json = Buffer.from(
      part.replace(/-/g, "+").replace(/_/g, "/"),
      "base64"
    ).toString("utf8");
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/* Resolve a token to an account. A banned account gets a distinct
   result because Supabase answers its user lookup with 403
   user_banned instead of a user object. */
async function accountFromToken(token) {
  if (!token) return { ok: false, banned: false, user: null, userId: "", email: "" };
  const res = await supabaseFetch("/auth/v1/user", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.ok && res.data?.id) {
    return { ok: true, banned: false, user: res.data, userId: res.data.id, email: res.data.email || "" };
  }
  if (res.status === 403 && res.data?.error_code === "user_banned") {
    const payload = decodeJwtPayload(token) || {};
    return {
      ok: false,
      banned: true,
      user: null,
      userId: typeof payload.sub === "string" ? payload.sub : "",
      email: typeof payload.email === "string" ? payload.email : "",
    };
  }
  return { ok: false, banned: false, user: null, userId: "", email: "" };
}

/* Keep only real conversation turns and cap the stored size. */
function cleanTranscript(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (turn) =>
        turn &&
        (turn.role === "user" || turn.role === "assistant") &&
        typeof turn.content === "string" &&
        turn.content.trim()
    )
    .map((turn) => ({
      role: turn.role,
      content: String(turn.content).slice(0, 12_000),
    }))
    .slice(0, 200);
}

/* Turn a user_bans row into an active ban, or null when it is
   revoked or expired. */
function activeBanFromRow(row) {
  if (!row || row.revoked_at) return null;
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) return null;
  return {
    active: true,
    reason: String(row.reason || ""),
    evidence: String(row.evidence || ""),
    transcript: cleanTranscript(row.transcript),
    bannedAt: row.banned_at || null,
    expiresAt: row.expires_at || null,
    permanent: !row.expires_at,
    bannedBy: row.banned_by || "",
    ip: row.ip || "",
  };
}

function normalizeIp(value) {
  return String(value || "").trim().toLowerCase().slice(0, 64);
}

function normalizeDeviceId(value) {
  const id = String(value || "").trim().slice(0, 120);
  return /^[a-zA-Z0-9._-]{8,120}$/.test(id) ? id : "";
}

function isIpLike(value) {
  const ip = normalizeIp(value);
  return ip.length >= 3 && ip !== "unknown" && /^[0-9a-f:.]+$/i.test(ip);
}

/* Guest bans are keyed by request IP because guest chats are not
   tied to an account. Only used when the caller is not signed in. */
async function ipBanForIp(value) {
  const ip = normalizeIp(value);
  if (!isIpLike(ip)) return null;
  const res = await supabaseFetch(
    `/rest/v1/ip_bans?select=*&ip=eq.${encodeURIComponent(ip)}&limit=1`,
    { service: true }
  );
  if (!res.ok) return null;
  const row = Array.isArray(res.data) ? res.data[0] : null;
  return activeBanFromRow(row);
}

/* Device bans survive signing out, switching accounts, and continuing
   as a guest. The id is the random value this browser stores, so it is
   a strong second signal next to the account and IP checks. */
async function deviceBanForId(value) {
  const deviceId = normalizeDeviceId(value);
  if (!deviceId) return null;
  const res = await supabaseFetch(
    `/rest/v1/device_bans?select=*&device_id=eq.${encodeURIComponent(
      deviceId
    )}&limit=1`,
    { service: true }
  );
  if (!res.ok) return null;
  const row = Array.isArray(res.data) ? res.data[0] : null;
  const ban = activeBanFromRow(row);
  if (!ban) return null;
  ban.scope = "device";
  ban.deviceId = deviceId;
  ban.ip = row.last_ip || "";
  ban.email = row.last_email || "";
  return ban;
}

/* One row per account + browser, refreshed on signed-in requests. The
   owner console uses this to see which IPs and browsers an account
   actually uses, and to ban a specific device. */
async function logAccountDevice({ userId, deviceId, ip, userAgent }) {
  const id = normalizeDeviceId(deviceId);
  if (!userId || !id) return false;
  const write = await supabaseFetch(
    "/rest/v1/account_devices?on_conflict=user_id,device_id",
    {
      method: "POST",
      service: true,
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: [
        {
          user_id: userId,
          device_id: id,
          ip: normalizeIp(ip),
          user_agent: String(userAgent || "").slice(0, 300),
          last_seen: new Date().toISOString(),
        },
      ],
    }
  );
  return write.ok;
}

/* Revoke a device ban, or every device ban sharing a timestamp (the
   siblings an automatic account/IP ban wrote at the same instant). */
async function revokeDeviceBan(value, revokedBy, bannedAt = "") {
  const deviceId = normalizeDeviceId(value);
  const now = new Date().toISOString();
  const filter = bannedAt
    ? `banned_at=eq.${encodeURIComponent(
        new Date(bannedAt).toISOString()
      )}&banned_by=eq.auto-moderation`
    : deviceId
      ? `device_id=eq.${encodeURIComponent(deviceId)}`
      : "";
  if (!filter) return { tableOk: false };
  const write = await supabaseFetch(`/rest/v1/device_bans?${filter}`, {
    method: "PATCH",
    service: true,
    body: { revoked_at: now, revoked_by: revokedBy, updated_at: now },
  });
  return { tableOk: write.ok };
}

/* Check the ban table first, then fall back to Supabase Auth's own
   banned_until so a ban set in the dashboard is respected too. */
async function banForUser(user) {
  if (!user?.id) return null;
  const res = await supabaseFetch(
    `/rest/v1/user_bans?select=*&user_id=eq.${encodeURIComponent(user.id)}&limit=1`,
    { service: true }
  );
  if (res.ok) {
    const row = Array.isArray(res.data) ? res.data[0] : null;
    const active = activeBanFromRow(row);
    if (active) return active;
  }
  const until = user.banned_until ? new Date(user.banned_until).getTime() : 0;
  if (until && until > Date.now()) {
    return {
      active: true,
      reason: "",
      bannedAt: null,
      expiresAt: user.banned_until,
      permanent: false,
      bannedBy: "",
      source: "auth",
    };
  }
  return null;
}

module.exports = {
  ADMIN_EMAIL,
  PERMANENT_BAN_DURATION,
  goDuration,
  getConfig,
  getBearer,
  json,
  readBody,
  sameOrigin,
  allowedOrigin,
  applyCors,
  requestOrigin,
  clientIp,
  rateLimit,
  supabaseFetch,
  countRows,
  safeUser,
  requireAdmin,
  accountFromToken,
  activeBanFromRow,
  banForUser,
  normalizeIp,
  normalizeDeviceId,
  isIpLike,
  ipBanForIp,
  deviceBanForId,
  logAccountDevice,
  revokeDeviceBan,
};
