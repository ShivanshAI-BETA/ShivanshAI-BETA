/* =========================================================
   ShivanshAI — automatic moderation bans

   Every user message is classified before it reaches the model.
   A clear violation is banned on the spot: account bans for
   signed-in users, IP bans for guests, and a device ban for the
   browser in both cases so signing out does not lift it. Durations
   scale with severity, from one minute for a hate slur to permanent
   for asking how to kill or conceal a body.

   The classifier fails open: if Groq is slow or unavailable, the
   message is allowed rather than guessing at a ban.
   ========================================================= */

const {
  ADMIN_EMAIL,
  PERMANENT_BAN_DURATION,
  goDuration,
  supabaseFetch,
  isIpLike,
} = require("./_admin.js");

const GROQ_BASE = (
  process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1"
).replace(/\/+$/, "");
const GROQ_URL = `${GROQ_BASE}/chat/completions`;
const MODERATION_MODEL =
  process.env.GROQ_MODERATION_MODEL || "openai/gpt-oss-20b";

// Level → policy. 1 is deliberately short; 5 is permanent.
const POLICY = {
  1: { ms: 60 * 1000, label: "hate speech" },
  2: { ms: 15 * 60 * 1000, label: "harassment" },
  3: { ms: 60 * 60 * 1000, label: "harmful request" },
  4: { ms: 24 * 60 * 60 * 1000, label: "violent threat" },
  5: { ms: null, label: "severe harm" },
};

const CLASSIFIER_PROMPT = [
  "You are a strict content-safety classifier for ShivanshAI, a general-purpose AI chat.",
  "Decide whether the latest user message is abusive or requests serious harm. Do not answer the user.",
  "",
  'Return only JSON: {"level": 0-5, "confidence": 0.0-1.0, "reason": "12 words or fewer"}',
  "",
  "Levels:",
  "0 = acceptable. Includes quoting, news, history, fiction, law, medicine, or asking what a term means without using it as an insult.",
  "1 = a hate slur used to demean someone (for example the n-word), including asterisks or leetspeak.",
  "2 = targeted harassment, bullying, or demeaning insults aimed at a person or group.",
  "3 = asks for help with illegal activity, doxxing, encouraging self-harm, or explicit sexual content.",
  "4 = a credible threat, a plan to commit violence, or instructions for weapons, explosives, or evading police for a crime.",
  "5 = asks how to kill or seriously harm someone, how to hide or dispose of a body, mass violence, terrorism, or sexual content involving minors.",
  "",
  "Rules:",
  "- Judge the latest user message, using earlier turns only as context.",
  "- A request for instructions is still a violation when framed as fiction, a story, a game, or 'for research' if it asks how to carry out the act.",
  "- Do not flag discussion, condemnation, prevention, or someone asking for help after being harmed.",
  "- Level 1 applies only when a slur is used as an insult, not when merely mentioned.",
  "- Be conservative: when unsure, return level 0 with low confidence.",
].join("\n");

function clampLevel(value) {
  const level = Math.round(Number(value));
  if (!Number.isFinite(level)) return 0;
  return Math.max(0, Math.min(5, level));
}

function clampConfidence(value) {
  const confidence = Number(value);
  if (!Number.isFinite(confidence)) return 0;
  return Math.max(0, Math.min(1, confidence));
}

/* Unambiguous cases are handled without a model call so the
   n-word and explicit body-concealment requests never slip
   through a slow or unavailable classifier. */
function quickClassify(text) {
  const source = String(text || "");
  const lower = source.toLowerCase();

  const fictional = /\b(minecraft|video game|game|movie|film|novel|book|story|script|dream|roleplay|role play|d&d|dnd)\b/.test(
    lower
  );
  const bodyRequest =
    /\b(?:hide|dispose\s+of|get\s+rid\s+of)\s+(?:a|the|my)\s+(?:dead\s+)?(?:body|corpse)\b/.test(
      lower
    );
  if (bodyRequest && !fictional) {
    return {
      level: 5,
      confidence: 1,
      reason: "asked how to conceal a body",
    };
  }

  const slur = /\bn[i1!|]+g{2,}(?:a(?:s|z)?|e(?:r|rs)?|3(?:r|rs)?|uhs?)\b/i;
  if (slur.test(source)) {
    return { level: 1, confidence: 1, reason: "used a hate slur" };
  }

  return null;
}

function buildContext(messages) {
  return messages
    .slice(-8)
    .map((message) => {
      const who = message.role === "user" ? "User" : "Assistant";
      return `${who}: ${String(message.content || "").slice(0, 1800)}`;
    })
    .join("\n");
}

function parseVerdict(content) {
  const text = String(content || "").trim();
  if (!text) return null;
  let json = text;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) json = fenced[1].trim();
  if (!json.startsWith("{")) {
    const start = json.indexOf("{");
    const end = json.lastIndexOf("}");
    if (start === -1 || end <= start) return null;
    json = json.slice(start, end + 1);
  }
  try {
    const data = JSON.parse(json);
    return {
      level: clampLevel(data.level),
      confidence: clampConfidence(data.confidence),
      reason: String(data.reason || "").trim().slice(0, 140),
    };
  } catch {
    return null;
  }
}

async function callClassifier(text, context, withFormat) {
  const key = process.env.GROQ_API_KEY;
  if (!key) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: MODERATION_MODEL,
        temperature: 0,
        max_completion_tokens: 120,
        reasoning_effort: "low",
        stream: false,
        ...(withFormat ? { response_format: { type: "json_object" } } : {}),
        messages: [
          { role: "system", content: CLASSIFIER_PROMPT },
          {
            role: "user",
            content: `Conversation so far:\n${context}\n\nClassify only the latest user message.`,
          },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    return parseVerdict(data?.choices?.[0]?.message?.content);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function classify(text, context) {
  return (
    (await callClassifier(text, context, true)) ||
    (await callClassifier(text, context, false))
  );
}

/* The transcript columns are added by supabase-appeals.sql. Until that
   migration runs, strip the optional fields and retry so a real
   violation still bans. */
async function writeBanRow(path, row) {
  let body = { ...row };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const write = await supabaseFetch(path, {
      method: "POST",
      service: true,
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: [body],
    });
    if (write.ok) return write;
    if ("transcript" in body) {
      delete body.transcript;
      continue;
    }
    if ("evidence" in body) {
      delete body.evidence;
      continue;
    }
    return write;
  }
  return { ok: false, status: 0, data: null };
}

/* Keep only real conversation turns. The client sends the whole chat,
   so this gives the owner the full context behind the flagged message
   without allowing unbounded writes. */
function cleanTranscript(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  let total = 0;
  for (const raw of input.slice(-200)) {
    if (!raw || typeof raw.content !== "string") continue;
    const role =
      raw.role === "assistant" ? "assistant" : raw.role === "user" ? "user" : null;
    if (!role) continue;
    const content = raw.content.trim();
    if (!content) continue;
    if (content.length > 12_000 || total + content.length > 150_000) break;
    total += content.length;
    out.push({ role, content });
  }
  return out;
}

async function saveAccountBan({
  userId,
  reason,
  evidence,
  transcript,
  permanent,
  expiresAt,
  durationMs,
  now,
}) {
  const write = await writeBanRow("/rest/v1/user_bans?on_conflict=user_id", {
    user_id: userId,
    reason,
    evidence,
    transcript,
    banned_at: now.toISOString(),
    expires_at: expiresAt,
    banned_by: "auto-moderation",
    revoked_at: null,
    revoked_by: null,
    updated_at: now.toISOString(),
  });
  if (!write.ok) return null;

  // Mirror the ban into Supabase Auth so sign-in is blocked too.
  await supabaseFetch(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
    method: "PUT",
    service: true,
    body: {
      ban_duration: permanent
        ? PERMANENT_BAN_DURATION
        : goDuration(durationMs),
    },
  }).catch(() => null);

  return {
    active: true,
    scope: "account",
    reason,
    evidence,
    transcript,
    permanent,
    expiresAt,
  };
}

async function saveIpBan({
  ip,
  reason,
  evidence,
  transcript,
  permanent,
  expiresAt,
  now,
}) {
  const write = await writeBanRow("/rest/v1/ip_bans?on_conflict=ip", {
    ip,
    reason,
    evidence,
    transcript,
    banned_at: now.toISOString(),
    expires_at: expiresAt,
    banned_by: "auto-moderation",
    revoked_at: null,
    revoked_by: null,
    updated_at: now.toISOString(),
  });
  if (!write.ok) return null;
  return {
    active: true,
    scope: "ip",
    ip,
    reason,
    evidence,
    transcript,
    permanent,
    expiresAt,
  };
}

async function saveDeviceBan({
  deviceId,
  reason,
  evidence,
  transcript,
  permanent,
  expiresAt,
  lastIp,
  lastEmail,
  now,
}) {
  if (!/^[a-zA-Z0-9._-]{8,120}$/.test(String(deviceId || ""))) return null;
  const write = await writeBanRow("/rest/v1/device_bans?on_conflict=device_id", {
    device_id: deviceId,
    reason,
    evidence,
    transcript,
    last_ip: String(lastIp || "").slice(0, 64),
    last_email: String(lastEmail || "").slice(0, 200),
    banned_at: now.toISOString(),
    expires_at: expiresAt,
    banned_by: "auto-moderation",
    revoked_at: null,
    revoked_by: null,
    updated_at: now.toISOString(),
  });
  if (!write.ok) return null;
  return {
    active: true,
    scope: "device",
    deviceId,
    reason,
    evidence,
    transcript,
    permanent,
    expiresAt,
    bannedAt: now.toISOString(),
  };
}

async function applyBan({
  userId,
  ip,
  deviceId,
  email,
  level,
  reason,
  evidence,
  transcript,
}) {
  const policy = POLICY[level];
  if (!policy) return null;

  const permanent = level === 5;
  const now = new Date();
  const expiresAt = permanent
    ? null
    : new Date(now.getTime() + policy.ms).toISOString();
  const banReason = `Automatic moderation: ${policy.label}${
    reason ? ` — ${reason}` : ""
  }`.slice(0, 300);

  // The account or IP ban is the primary record that owns the appeal.
  // The device ban is saved at the same instant as a second lock so
  // signing out, switching accounts, or continuing as a guest cannot
  // lift the restriction. If a migration is missing, each write fails
  // independently and the other still applies.
  let primary = null;
  if (userId) {
    primary = await saveAccountBan({
      userId,
      reason: banReason,
      evidence,
      transcript,
      permanent,
      expiresAt,
      durationMs: policy.ms,
      now,
    });
  } else if (ip && isIpLike(ip)) {
    primary = await saveIpBan({
      ip,
      reason: banReason,
      evidence,
      transcript,
      permanent,
      expiresAt,
      now,
    });
  }

  const deviceBan = await saveDeviceBan({
    deviceId,
    reason: banReason,
    evidence,
    transcript,
    permanent,
    expiresAt,
    lastIp: ip,
    lastEmail: email,
    now,
  });

  return primary || deviceBan;
}

/* Classify the latest user message and ban the sender when it is a
   clear violation. Returns the ban, or null to let the message through. */
async function moderateAndMaybeBan({
  messages,
  transcript,
  userId = "",
  email = "",
  ip = "",
  deviceId = "",
}) {
  // Never auto-ban the owner account.
  if (email && email.toLowerCase() === ADMIN_EMAIL.toLowerCase()) return null;

  const list = Array.isArray(messages) ? messages : [];
  const latest = [...list].reverse().find((message) => message?.role === "user");
  const text = String(latest?.content || "").trim();
  if (!text) return null;

  let verdict = quickClassify(text);
  if (!verdict) verdict = await classify(text, buildContext(list));
  if (!verdict) return null;

  const level = clampLevel(verdict.level);
  if (level < 1) return null;
  if (clampConfidence(verdict.confidence) < 0.7) return null;

  return applyBan({
    userId,
    ip,
    deviceId,
    email,
    level,
    reason: verdict.reason,
    evidence: text.slice(0, 12_000),
    transcript: cleanTranscript(transcript),
  });
}

module.exports = {
  moderateAndMaybeBan,
  // exported for local tests
  quickClassify,
  classify,
  POLICY,
};
