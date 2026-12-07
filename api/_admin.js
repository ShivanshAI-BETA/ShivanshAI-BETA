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

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  if (!host) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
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

module.exports = {
  ADMIN_EMAIL,
  getConfig,
  json,
  readBody,
  sameOrigin,
  requestOrigin,
  clientIp,
  rateLimit,
  supabaseFetch,
  countRows,
  safeUser,
  requireAdmin,
};
