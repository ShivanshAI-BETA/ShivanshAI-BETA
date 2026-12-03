/* =========================================================
   ShivanshAI — Groq proxy (serverless)

   The browser calls /api/chat. This function adds the Groq key
   from the environment and streams the answer back, so the key
   never reaches the client.

   Deploy: add GROQ_API_KEY in Vercel → Settings → Environment
   Variables, then redeploy. Locally, use `node dev-server.mjs`.
   ========================================================= */

const GROQ_BASE = (process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/+$/, "");
const GROQ_URL = `${GROQ_BASE}/chat/completions`;

/* Branded model → real Groq model + reasoning effort.
   The defaults are the models this account actually has access to;
   override any of them with env vars if your plan differs. */
const MODELS = {
  "ShivanshAI-1.1": {
    model: process.env.GROQ_MODEL_BASE || "openai/gpt-oss-120b",
    effort: "medium",
  },
  "ShivanshAI-1.1 Fast": {
    model: process.env.GROQ_MODEL_FAST || "openai/gpt-oss-20b",
    effort: "low",
  },
  "ShivanshAI-1.1 Pro": {
    model: process.env.GROQ_MODEL_PRO || "openai/gpt-oss-120b",
    effort: "high",
  },
};
const DEFAULT_MODEL = "ShivanshAI-1.1";

const SYSTEM_PROMPT = [
  "You are ShivanshAI, a thoughtful, private AI assistant.",
  "Be clear and direct. Prefer short paragraphs and plain language.",
  "Use Markdown lists and fenced code blocks when they genuinely help.",
  "If a question is ambiguous, ask one brief clarifying question.",
  "Never invent facts. If you are unsure, say so plainly.",
].join(" ");

const MAX_MESSAGES = 40;
const MAX_CONTENT = 12_000;
const MAX_TOTAL = 60_000;
const MAX_BODY = 200_000;
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 20;
const buckets = new Map();

function json(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > MAX_BODY) {
        reject(new Error("too-large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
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

/* Parse "7.5s", "1m30s", "500ms" or a plain number of seconds. */
function parseDuration(raw) {
  if (!raw) return 0;
  const value = String(raw).trim();
  const number = Number(value);
  if (Number.isFinite(number)) return number * 1000;

  let ms = 0;
  const millis = value.match(/([\d.]+)\s*ms/i);
  const minutes = value.match(/([\d.]+)\s*m(?!s)/i);
  const seconds = value.match(/([\d.]+)\s*s/i);
  if (millis) ms += parseFloat(millis[1]);
  if (minutes) ms += parseFloat(minutes[1]) * 60_000;
  if (seconds) ms += parseFloat(seconds[1]) * 1000;
  return ms;
}

/* Work out how long until Groq's rate limit resets. */
function resetWait(upstream, detail) {
  let ms = 0;

  const retryAfter = upstream.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) {
      ms = seconds * 1000;
    } else {
      const date = Date.parse(retryAfter);
      if (!Number.isNaN(date)) ms = date - Date.now();
    }
  }

  if (!ms) {
    ms =
      parseDuration(upstream.headers.get("x-ratelimit-reset-tokens")) ||
      parseDuration(upstream.headers.get("x-ratelimit-reset-requests"));
  }

  if (!ms) {
    const match = String(detail).match(/try again in\s+([\d.]+\s*(?:ms|s|m(?:in)?))/i);
    if (match) ms = parseDuration(match[1]);
  }

  return Math.min(Math.max(Math.round(ms) || 60_000, 1000), 24 * 60 * 60 * 1000);
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // curl / server-side calls have no Origin
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  if (!host) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function cleanMessages(input) {
  if (!Array.isArray(input)) return null;
  const out = [];
  let total = 0;

  for (const raw of input.slice(-MAX_MESSAGES)) {
    if (!raw || typeof raw.content !== "string") continue;
    const role = raw.role === "assistant" ? "assistant" : raw.role === "user" ? "user" : null;
    if (!role) continue;

    const content = raw.content.trim();
    if (!content) continue;

    total += content.length;
    if (content.length > MAX_CONTENT || total > MAX_TOTAL) return null;
    out.push({ role, content });
  }
  return out.length ? out : null;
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
      error: "The AI isn't connected yet. Add GROQ_API_KEY in your Vercel project settings and redeploy.",
    });
  }

  const wait = overLimit(clientIp(req));
  if (wait) {
    res.setHeader("Retry-After", String(Math.ceil(wait / 1000)));
    return json(res, 429, {
      error: "ShivanshAI usage over.",
      code: "rate_limited",
      retryAfterMs: wait,
      resetAt: Date.now() + wait,
    });
  }

  let body = req.body;
  if (body === undefined) {
    try {
      body = await readBody(req);
    } catch {
      return json(res, 413, { error: "That message is too long." });
    }
  }
  if (Buffer.isBuffer(body)) body = body.toString("utf8");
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

  const messages = cleanMessages(body.messages);
  if (!messages) {
    return json(res, 400, { error: "Send a message first." });
  }

  const preset = MODELS[body.model] || MODELS[DEFAULT_MODEL];
  const payload = {
    model: preset.model,
    messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
    stream: true,
    temperature: 0.6,
    top_p: 0.95,
    max_completion_tokens: 2048,
    reasoning_effort: preset.effort,
    include_reasoning: false,
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 55_000);
  let finished = false;
  res.on("close", () => {
    if (!finished) controller.abort();
  });

  let upstream;
  try {
    upstream = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timeout);
    const aborted = error?.name === "AbortError";
    return json(res, aborted ? 504 : 502, {
      error: aborted
        ? "The model took too long to answer. Try again."
        : "Couldn't reach the model. Try again.",
    });
  }

  if (!upstream.ok) {
    clearTimeout(timeout);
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

    if (upstream.status === 429) {
      const retryAfterMs = resetWait(upstream, detail);
      res.setHeader("Retry-After", String(Math.ceil(retryAfterMs / 1000)));
      return json(res, 429, {
        error: "ShivanshAI usage over.",
        code: "rate_limited",
        retryAfterMs,
        resetAt: Date.now() + retryAfterMs,
      });
    }
    if (upstream.status === 401 || upstream.status === 403) {
      return json(res, 502, { error: "The AI key was rejected. Check GROQ_API_KEY in Vercel." });
    }
    return json(res, upstream.status, {
      error: detail ? `The model returned an error: ${detail}` : `The model returned ${upstream.status}.`,
    });
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();

  const reader = upstream.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
  } catch {
    /* Client disconnected or the upstream stream closed. */
  } finally {
    finished = true;
    clearTimeout(timeout);
    try {
      res.end();
    } catch {
      /* already closed */
    }
  }
};
