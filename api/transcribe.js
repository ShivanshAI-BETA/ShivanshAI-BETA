/* =========================================================
   ShivanshAI — voice transcription (serverless)

   The browser records a short clip with MediaRecorder and POSTs
   it here. This function forwards the audio to the speech-to-text
   model using the server-side key, so the key never reaches the
   browser.

   Deploy: uses the same server key as api/chat.js
   (GROQ_API_KEY) in Vercel → Settings → Environment Variables.
   ========================================================= */

const BASE = (process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/+$/, "");
const STT_URL = `${BASE}/audio/transcriptions`;
const STT_MODEL = process.env.GROQ_TRANSCRIBE_MODEL || "whisper-large-v3-turbo";

const MAX_AUDIO = 4 * 1024 * 1024; // under Vercel's request limit
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 12;
const buckets = new Map();

const TYPES = {
  "audio/webm": "audio.webm",
  "audio/ogg": "audio.ogg",
  "audio/mp4": "audio.mp4",
  "audio/m4a": "audio.m4a",
  "audio/x-m4a": "audio.m4a",
  "audio/aac": "audio.m4a",
  "audio/mpeg": "audio.mp3",
  "audio/mp3": "audio.mp3",
  "audio/wav": "audio.wav",
  "audio/x-wav": "audio.wav",
  "audio/wave": "audio.wav",
  "audio/flac": "audio.flac",
  "audio/x-flac": "audio.flac",
};

function json(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded) return forwarded.split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
}

/* Returns 0 when allowed, otherwise the milliseconds until a slot frees up. */
function overLimit(ip) {
  const now = Date.now();
  const recent = (buckets.get(ip) || []).filter((time) => now - time < WINDOW_MS);
  if (recent.length >= MAX_REQUESTS) {
    buckets.set(ip, recent);
    return Math.max(1000, WINDOW_MS - (now - recent[0]));
  }
  recent.push(now);
  buckets.set(ip, recent);

  if (buckets.size > 5000) {
    for (const [key, times] of buckets) {
      if (!times.some((time) => now - time < WINDOW_MS)) buckets.delete(key);
    }
  }
  return 0;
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

function readRaw(req) {
  return new Promise((resolve, reject) => {
    if (Buffer.isBuffer(req.body)) return resolve(req.body);
    if (typeof req.body === "string") return resolve(Buffer.from(req.body, "binary"));

    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_AUDIO) {
        reject(new Error("too-large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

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

  const key = process.env.GROQ_API_KEY;
  if (!key) {
    return json(res, 503, {
      error: "Voice input isn't connected yet. Add the server API key in your Vercel project settings and redeploy.",
    });
  }

  const wait = overLimit(clientIp(req));
  if (wait) {
    res.setHeader("Retry-After", String(Math.ceil(wait / 1000)));
    return json(res, 429, {
      error: "Too many voice clips at once. Give it a minute and try again.",
      retryAfterMs: wait,
    });
  }

  let audio;
  try {
    audio = await readRaw(req);
  } catch (error) {
    return json(res, error?.message === "too-large" ? 413 : 400, {
      error:
        error?.message === "too-large"
          ? "That recording is too long. Keep it under about two minutes."
          : "Couldn't read the recording.",
    });
  }

  if (audio?.length > MAX_AUDIO) return json(res, 413, { error: "Recording too large." });
  if (!audio || audio.length < 1000) {
    return json(res, 400, { error: "That recording was empty. Try again." });
  }

  const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (!type.startsWith("audio/") && type !== "application/octet-stream") {
    return json(res, 415, { error: "That file type isn't supported for voice input." });
  }
  const filename = TYPES[type] || "audio.webm";

  const form = new FormData();
  form.append("file", new Blob([audio], { type: type || "audio/webm" }), filename);
  form.append("model", STT_MODEL);
  form.append("response_format", "json");
  form.append("temperature", "0");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 55_000);
  let finished = false;
  res.on("close", () => {
    if (!finished) controller.abort();
  });

  let upstream;
  try {
    upstream = await fetch(STT_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timeout);
    finished = true;
    const aborted = error?.name === "AbortError";
    return json(res, aborted ? 504 : 502, {
      error: aborted
        ? "That recording took too long to transcribe. Try a shorter one."
        : "Couldn't reach voice input. Try again.",
    });
  }

  if (!upstream.ok) {
    let detail = "";
    try {
      const text = await upstream.text();
      try {
        const data = JSON.parse(text);
        detail = data?.error?.message || data?.error || data?.message || "";
      } catch {
        detail = text.slice(0, 300);
      }
    } catch {
      /* ignore read errors */
    }

    finished = true;
    clearTimeout(timeout);
    if (controller.signal.aborted) {
      return json(res, 504, { error: "That recording took too long to transcribe. Try a shorter one." });
    }

    console.error(`[transcribe] upstream ${upstream.status}: ${detail || "no detail"}`);

    if (upstream.status === 429) {
      res.setHeader("Retry-After", "30");
      return json(res, 429, {
        error: "Voice input is busy right now. Try again in a moment.",
        retryAfterMs: 30_000,
      });
    }
    if (upstream.status === 401 || upstream.status === 403) {
      return json(res, 502, { error: "Voice input key was rejected. Check the server API key in Vercel." });
    }
    return json(res, upstream.status, {
      error: `Voice input couldn't transcribe that (${upstream.status}). Try again.`,
    });
  }

  let data;
  try {
    data = await upstream.json();
  } catch {
    finished = true;
    clearTimeout(timeout);
    if (controller.signal.aborted) {
      return json(res, 504, { error: "That recording took too long to transcribe. Try a shorter one." });
    }
    return json(res, 502, { error: "Voice input returned an unreadable response. Try again." });
  }
  finished = true;
  clearTimeout(timeout);

  const text = String(data?.text || "").trim();
  if (!text) {
    return json(res, 422, { error: "Didn't catch any words. Try again a little closer to the mic." });
  }

  return json(res, 200, { text });
};
