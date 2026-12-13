/* =========================================================
   ShivanshAI — image generation (serverless)

   POST /api/image  { prompt, size, deviceId }
     → { url, prompt, width, height }

   GET  /api/image?i=generated/…
     → a stored image, streamed through this domain.

   Generation runs on the server and the result is saved to a
   private Supabase Storage bucket, so the transcript only holds a
   short branded link.

   Providers, in order:
     1. Vercel AI Gateway (clean images, no watermark). It uses
        AI_GATEWAY_API_KEY when set, or the deployment's automatic
        VERCEL_OIDC_TOKEN, so on Vercel there is nothing to paste.
        Every Vercel team gets $5 of free credits a month.
     2. Google Gemini directly, when GEMINI_API_KEY is set.
     3. The keyless Pollinations classic API as a last resort. Note
        that its anonymous free tier stamps a watermark and ignores
        nologo, so it is only a safety net.

   Every prompt goes through the same ban and moderation checks as
   chat before anything is painted.
   ========================================================= */

const crypto = require("crypto");

const POLLINATIONS_BASE = (
  process.env.IMAGE_BASE_URL || "https://image.pollinations.ai/prompt"
).replace(/\/+$/, "");
const GEMINI_BASE = (
  process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta"
).replace(/\/+$/, "");
const GEMINI_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";
const GATEWAY_BASE = (
  process.env.AI_GATEWAY_BASE_URL || "https://ai-gateway.vercel.sh/v1"
).replace(/\/+$/, "");
const GATEWAY_MODEL = process.env.GATEWAY_IMAGE_MODEL || "openai/gpt-image-2";
const STORAGE_BUCKET = process.env.IMAGE_STORAGE_BUCKET || "generated-images";

/* Square/Wide/Tall. Pollinations stays inside its free 768×768 area
   cap; the gateway uses the model's native pixel sizes. */
const SIZES = {
  square: { width: 768, height: 768, ratio: "1:1", gateway: "1024x1024" },
  wide: { width: 1024, height: 576, ratio: "16:9", gateway: "1536x1024" },
  tall: { width: 576, height: 1024, ratio: "9:16", gateway: "1024x1536" },
};
const LEGACY_SIZES = [
  { width: 1024, height: 1024 },
  { width: 1344, height: 768 },
  { width: 768, height: 1344 },
];
const DEFAULT_SIZE = "square";
const MAX_PROMPT = 700;
const WINDOW_MS = 60_000;
const MAX_IMAGES_PER_MINUTE = 8;
const GENERATION_TIMEOUT = 45_000;

const {
  json,
  readBody,
  sameOrigin,
  getBearer,
  accountFromToken,
  banForUser,
  ipBanForIp,
  deviceBanForId,
  logAccountDevice,
  normalizeDeviceId,
  clientIp,
  rateLimit,
  getConfig,
} = require("./_admin.js");
const { moderateAndMaybeBan } = require("./_moderation.js");

function geminiKey() {
  return (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_AI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    ""
  );
}

/* On Vercel, VERCEL_OIDC_TOKEN is injected automatically and the gateway
   bills the team's free monthly credits. Locally you can set
   AI_GATEWAY_API_KEY instead. */
function gatewayKey() {
  return process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || "";
}

function cleanPrompt(value) {
  return String(value || "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_PROMPT);
}

function sizeFrom(value) {
  return SIZES[value] || SIZES[DEFAULT_SIZE];
}

function sizeName(size) {
  return (
    Object.keys(SIZES).find(
      (key) => SIZES[key].width === size.width && SIZES[key].height === size.height
    ) || DEFAULT_SIZE
  );
}

function seedFrom(value) {
  const seed = Number(value);
  if (Number.isInteger(seed) && seed > 0 && seed <= 2_147_483_647) return seed;
  return Math.floor(Math.random() * 2_000_000_000) + 1;
}

function storageImageUrl(path) {
  return `/api/image?i=${encodeURIComponent(path)}`;
}

function safePath(value) {
  const path = String(value || "").trim();
  if (!/^generated\/[a-f0-9-]{20,80}\.(png|jpe?g|webp)$/i.test(path)) return "";
  return path;
}

function extensionFor(type) {
  if (type.includes("png")) return "png";
  if (type.includes("webp")) return "webp";
  return "jpg";
}

/* ------------------------- providers ------------------------- */

/* Vercel AI Gateway → OpenAI-compatible Images API. Returns base64 in
   data[0].b64_json (or a URL we then download). No watermark. */
async function paintWithGateway(prompt, size, seed, signal) {
  const key = gatewayKey();
  if (!key) return null;

  const response = await fetch(`${GATEWAY_BASE}/images/generations`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: GATEWAY_MODEL,
      prompt,
      n: 1,
      size: size.gateway,
      response_format: "b64_json",
    }),
    signal,
  });

  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }

  if (!response.ok) {
    const detail = data?.error?.message || text.slice(0, 200);
    const error = new Error("The image model couldn't paint that.");
    error.status = response.status;
    error.detail = detail;
    const retry = Number(response.headers.get("retry-after"));
    if (response.status === 429 && Number.isFinite(retry) && retry > 0) {
      error.retryAfterMs = retry * 1000;
    }
    throw error;
  }

  const item = data?.data?.[0] || null;
  if (item?.b64_json) {
    return {
      buffer: Buffer.from(item.b64_json, "base64"),
      type: "image/png",
    };
  }

  // Some models answer with a hosted URL instead of base64.
  if (item?.url) {
    const download = await fetch(item.url, { signal });
    const type = String(download.headers.get("content-type") || "");
    if (download.ok && type.startsWith("image/")) {
      return { buffer: Buffer.from(await download.arrayBuffer()), type };
    }
  }

  const error = new Error("The image model returned no picture.");
  error.status = 502;
  throw error;
}

async function paintWithGemini(prompt, size, seed, signal) {
  const key = geminiKey();
  if (!key) return null;

  const response = await fetch(
    `${GEMINI_BASE}/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(key)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseModalities: ["IMAGE"],
          imageConfig: { aspectRatio: size.ratio },
        },
      }),
      signal,
    }
  );

  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }

  if (!response.ok) {
    const detail = data?.error?.message || text.slice(0, 200);
    const error = new Error("The image model couldn't paint that.");
    error.status = response.status;
    error.detail = detail;
    throw error;
  }

  const parts = data?.candidates?.[0]?.content?.parts || [];
  const part = parts.find((item) => item?.inlineData?.data || item?.inline_data?.data);
  const inline = part?.inlineData || part?.inline_data;
  if (!inline?.data) {
    const error = new Error("The image model returned no picture.");
    error.status = 502;
    throw error;
  }

  return {
    buffer: Buffer.from(inline.data, "base64"),
    type: String(inline.mimeType || inline.mime_type || "image/png"),
  };
}

async function paintWithPollinations(prompt, size, seed, signal) {
  const query = new URLSearchParams({
    width: String(size.width),
    height: String(size.height),
    seed: String(seed),
    nologo: "true",
    safe: "true",
  });
  const response = await fetch(`${POLLINATIONS_BASE}/${encodeURIComponent(prompt)}?${query}`, {
    headers: { Accept: "image/*", "User-Agent": "ShivanshAI/1.0 (image)" },
    signal,
  });

  const type = String(response.headers.get("content-type") || "");
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 200);
    const error = new Error(
      response.status === 402
        ? "The free image service is at its limit right now."
        : "ShivanshAI couldn't paint that image."
    );
    error.status = response.status;
    error.detail = detail;
    if (response.status === 402) {
      const retry = Number(response.headers.get("retry-after"));
      error.retryAfterMs = Number.isFinite(retry) && retry > 0 ? retry * 1000 : 60_000;
    }
    throw error;
  }
  if (!type.startsWith("image/")) {
    const error = new Error("ShivanshAI couldn't paint that image.");
    error.status = 502;
    throw error;
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) {
    const error = new Error("ShivanshAI couldn't paint that image.");
    error.status = 502;
    throw error;
  }
  return { buffer, type };
}

async function generate(prompt, size, seed, signal) {
  const forced = String(process.env.IMAGE_PROVIDER || "").toLowerCase().trim();
  const order = forced ? [forced] : ["gateway", "gemini", "pollinations"];
  const providers = {
    gateway: paintWithGateway,
    gemini: paintWithGemini,
    pollinations: paintWithPollinations,
  };

  let lastError = null;
  for (const name of order) {
    const provider = providers[name];
    if (!provider) continue;
    if (name === "gateway" && !gatewayKey()) continue;
    if (name === "gemini" && !geminiKey()) continue;

    try {
      const picture = await provider(prompt, size, seed, signal);
      if (picture) return picture;
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      lastError = error;
      console.warn(
        `[image] ${name} failed: ${error?.status || "?"} ${(
          error?.detail || error?.message || ""
        ).slice(0, 160)}`
      );
    }
  }

  if (lastError) throw lastError;
  const error = new Error("No image provider is configured.");
  error.status = 502;
  throw error;
}

/* ------------------------- storage ------------------------- */

let bucketReady = false;

async function ensureBucket() {
  const { projectUrl, serviceRoleKey } = getConfig();
  if (!serviceRoleKey) return false;
  if (bucketReady) return true;

  const headers = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
  };
  const check = await fetch(`${projectUrl}/storage/v1/bucket/${STORAGE_BUCKET}`, { headers });
  if (check.ok) {
    bucketReady = true;
    return true;
  }

  const create = await fetch(`${projectUrl}/storage/v1/bucket`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ id: STORAGE_BUCKET, name: STORAGE_BUCKET, public: false }),
  });
  bucketReady = create.ok || create.status === 409;
  return bucketReady;
}

async function uploadImage(buffer, type) {
  if (!(await ensureBucket())) return "";
  const { projectUrl, serviceRoleKey } = getConfig();
  const path = `generated/${crypto.randomUUID()}.${extensionFor(type)}`;

  const upload = await fetch(
    `${projectUrl}/storage/v1/object/${STORAGE_BUCKET}/${path}`,
    {
      method: "POST",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": type,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
      body: buffer,
    }
  );
  if (!upload.ok) {
    console.error(`[image] storage ${upload.status}: ${(await upload.text().catch(() => "")).slice(0, 200)}`);
    return "";
  }
  return path;
}

async function readStoredImage(path) {
  const { projectUrl, serviceRoleKey } = getConfig();
  if (!serviceRoleKey) return null;
  const response = await fetch(
    `${projectUrl}/storage/v1/object/${STORAGE_BUCKET}/${path}`,
    {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
    }
  );
  if (!response.ok) return null;
  return {
    buffer: Buffer.from(await response.arrayBuffer()),
    type: String(response.headers.get("content-type") || "image/jpeg"),
  };
}

/* ------------------------- ban gate ------------------------- */

async function guard(req, deviceId) {
  const ip = clientIp(req);
  const userAgent = String(req.headers["user-agent"] || "").slice(0, 300);
  const token = getBearer(req);
  let viewer = { userId: "", email: "", ip, deviceId };

  if (token) {
    const account = await accountFromToken(token);
    if (account.banned) {
      const ban = account.userId ? await banForUser({ id: account.userId }) : null;
      return { blocked: { scope: "account", ban } };
    }
    if (!account.ok) return { invalid: true };

    viewer = { userId: account.userId || "", email: account.email || "", ip, deviceId };

    if (viewer.userId && deviceId) {
      await logAccountDevice({ userId: viewer.userId, deviceId, ip, userAgent }).catch(
        () => null
      );
    }

    const ban = await banForUser(account.user);
    if (ban) return { blocked: { scope: "account", ban } };

    const deviceBan = await deviceBanForId(deviceId);
    if (deviceBan) return { blocked: { scope: "device", ban: deviceBan } };

    return { viewer };
  }

  const ipBan = await ipBanForIp(ip);
  if (ipBan) return { blocked: { scope: "ip", ban: ipBan } };

  const deviceBan = await deviceBanForId(deviceId);
  if (deviceBan) return { blocked: { scope: "device", ban: deviceBan } };

  return { viewer };
}

function banPayload({ scope, ban }) {
  return {
    error: "You've been banned from ShivanshAI by its Moderation team.",
    code: "banned",
    scope,
    reason: ban?.reason || "",
    permanent: Boolean(ban?.permanent),
    expiresAt: ban?.expiresAt || null,
  };
}

function upstreamError(res, error) {
  const status = Number(error?.status) || 502;
  const retryAfterMs = Number(error?.retryAfterMs) || 0;
  if (retryAfterMs) {
    res.setHeader("Retry-After", String(Math.ceil(retryAfterMs / 1000)));
    return json(res, 429, {
      error: "The image service is busy right now. Try again in a moment.",
      code: "image_busy",
      retryAfterMs: Math.max(5000, retryAfterMs),
      resetAt: Date.now() + Math.max(5000, retryAfterMs),
    });
  }
  console.error(`[image] generation ${status}: ${error?.detail || error?.message || "no detail"}`);
  return json(res, status === 429 ? 429 : 502, {
    error:
      status === 429
        ? "The image service is busy right now. Try again in a moment."
        : "ShivanshAI couldn't paint that image. Try again.",
    code: status === 429 ? "image_busy" : "image_failed",
  });
}

/* ------------------------- routes ------------------------- */

async function handlePost(req, res) {
  let body = req.body;
  if (body === undefined) {
    try {
      body = await readBody(req);
    } catch {
      return json(res, 413, { error: "That request is too long." });
    }
  }
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return json(res, 400, { error: "Invalid JSON body." });
    }
  }
  if (!body || typeof body !== "object") {
    return json(res, 400, { error: "Missing request body." });
  }

  const deviceId = normalizeDeviceId(body.deviceId);
  const ip = clientIp(req);
  const gate = await guard(req, deviceId);
  if (gate.invalid) {
    return json(res, 401, {
      error: "Your session is invalid. Sign in again.",
      code: "session_invalid",
    });
  }
  if (gate.blocked) return json(res, 403, banPayload(gate.blocked));
  const viewer = gate.viewer;

  const prompt = cleanPrompt(body.prompt);
  if (prompt.length < 2) {
    return json(res, 400, { error: "Describe the image you want first." });
  }

  const autoBan = await moderateAndMaybeBan({
    messages: [{ role: "user", content: prompt }],
    transcript: [{ role: "user", content: prompt }],
    userId: viewer.userId,
    email: viewer.email,
    ip: viewer.ip,
    deviceId: viewer.deviceId,
  });
  if (autoBan) {
    return json(res, 403, {
      error: "You've been banned from ShivanshAI by its Moderation team.",
      code: "banned",
      scope: autoBan.scope || "device",
      reason: autoBan.reason || "",
      permanent: Boolean(autoBan.permanent),
      expiresAt: autoBan.expiresAt || null,
    });
  }

  if (
    !rateLimit(
      `image:${viewer.userId || viewer.deviceId || ip}`,
      MAX_IMAGES_PER_MINUTE,
      WINDOW_MS
    )
  ) {
    res.setHeader("Retry-After", "60");
    return json(res, 429, {
      error: "ShivanshAI image usage over. Try again in a minute.",
      code: "image_busy",
      retryAfterMs: WINDOW_MS,
      resetAt: Date.now() + WINDOW_MS,
    });
  }

  const size = sizeFrom(body.size);
  const seed = seedFrom(body.seed);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), GENERATION_TIMEOUT);

  let picture;
  try {
    picture = await generate(prompt, size, seed, controller.signal);
  } catch (error) {
    return upstreamError(res, error);
  } finally {
    clearTimeout(timeout);
  }

  const path = await uploadImage(picture.buffer, picture.type);
  if (path) {
    return json(res, 200, {
      url: storageImageUrl(path),
      prompt,
      width: size.width,
      height: size.height,
      size: sizeName(size),
      seed,
    });
  }

  // Storage is optional. If the upload failed, hand back the painted
  // bytes directly so the picture still appears, without ever exposing
  // the provider to the browser.
  return json(res, 200, {
    url: `data:${picture.type};base64,${picture.buffer.toString("base64")}`,
    prompt,
    width: size.width,
    height: size.height,
    size: sizeName(size),
    seed,
  });
}

async function handleGet(req, res) {
  const url = new URL(req.url || "/", "http://shivanshai.local");
  const ip = clientIp(req);

  const stored = safePath(url.searchParams.get("i"));
  if (stored) {
    if (!rateLimit(`image-get:${ip}`, 60, WINDOW_MS)) {
      res.setHeader("Retry-After", "60");
      return json(res, 429, { error: "Too many images at once. Try again in a minute." });
    }
    const image = await readStoredImage(stored);
    if (!image) return json(res, 404, { error: "That image is not available." });
    res.statusCode = 200;
    res.setHeader("Content-Type", image.type);
    res.setHeader("Content-Length", String(image.buffer.length));
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.end(image.buffer);
  }

  // Older transcripts link straight to a deterministic prompt URL.
  const prompt = cleanPrompt(url.searchParams.get("q"));
  const width = Number(url.searchParams.get("w"));
  const height = Number(url.searchParams.get("h"));
  const size =
    [...Object.values(SIZES), ...LEGACY_SIZES].find(
      (item) => item.width === width && item.height === height
    ) || null;

  if (prompt.length < 2 || !size) {
    return json(res, 400, { error: "That image link is not valid." });
  }
  if (!rateLimit(`image-get:${ip}`, 60, WINDOW_MS)) {
    res.setHeader("Retry-After", "60");
    return json(res, 429, { error: "Too many images at once. Try again in a minute." });
  }

  const seed = seedFrom(url.searchParams.get("s"));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 50_000);
  try {
    const image = await paintWithPollinations(prompt, size, seed, controller.signal);
    res.statusCode = 200;
    res.setHeader("Content-Type", image.type);
    res.setHeader("Content-Length", String(image.buffer.length));
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.end(image.buffer);
  } catch (error) {
    return upstreamError(res, error);
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== "POST" && req.method !== "GET") {
    return json(res, 405, { error: "Method not allowed." });
  }
  if (req.method === "POST" && !sameOrigin(req)) {
    return json(res, 403, { error: "Cross-origin requests are not allowed." });
  }

  if (req.method === "GET") return handleGet(req, res);
  return handlePost(req, res);
};
