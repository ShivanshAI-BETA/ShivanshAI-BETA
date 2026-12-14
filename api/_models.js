/* =========================================================
   ShivanshAI — centralized model registry / routing

   Server-side only. The browser sends a branded display name;
   this module resolves it to a provider + real model id and
   enforces access/enablement. Never expose provider model ids
   or keys to the client beyond the branded names.
   ========================================================= */

const DEFAULT_MODEL = "ShivanshAI-1.1 Flash";

/* Pricing per 1M tokens (USD). Configurable via env JSON later/admin DB.
   These are safe defaults; admins can override via MODEL_PRICING_JSON. */
const DEFAULT_PRICING = {
  "ShivanshAI-1.1 Flash": { input: 0.05, output: 0.08 },
  "ShivanshAI-1.1": { input: 0.59, output: 0.79 },
  "ShivanshAI-1.1 Pro": { input: 0.20, output: 0.60 },
  "ShivanshAI-1.1 MAX": { input: 0.50, output: 1.50 },
};

function parsePricing() {
  try {
    const raw = process.env.MODEL_PRICING_JSON;
    if (!raw) return { ...DEFAULT_PRICING };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_PRICING, ...(parsed && typeof parsed === "object" ? parsed : {}) };
  } catch {
    return { ...DEFAULT_PRICING };
  }
}

function disabledModels() {
  return new Set(
    String(process.env.DISABLED_MODELS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

function registry() {
  const off = disabledModels();
  return {
    "ShivanshAI-1.1 Flash": {
      display: "ShivanshAI-1.1 Flash",
      provider: "groq",
      // Requested: llama-3.1-8b-instant. If unavailable on the configured Groq key,
      // set GROQ_MODEL_FLASH to an available Groq model ID (no silent fallback).
      model: process.env.GROQ_MODEL_FLASH || "llama-3.1-8b-instant",
      tier: "flash",
      description: "Fast everyday responses.",
      enabled: !off.has("ShivanshAI-1.1 Flash"),
      supportsReasoningEffort: false,
      temperature: 0.6,
      maxTokens: 2048,
    },
    "ShivanshAI-1.1": {
      display: "ShivanshAI-1.1",
      provider: "groq",
      // Requested: llama-3.1-70b-versatile. If unavailable/decommissioned on the configured Groq key,
      // set GROQ_MODEL_BASE to an available Groq model ID (no silent fallback).
      model: process.env.GROQ_MODEL_BASE || "llama-3.1-70b-versatile",
      tier: "base",
      description: "Balanced intelligence.",
      enabled: !off.has("ShivanshAI-1.1"),
      supportsReasoningEffort: false,
      temperature: 0.6,
      maxTokens: 2048,
    },
    "ShivanshAI-1.1 Pro": {
      display: "ShivanshAI-1.1 Pro",
      provider: "bluesminds",
      model: process.env.BLUESMINDS_MODEL_PRO || "qwen3.8-flash",
      tier: "pro",
      description: "Advanced reasoning and coding.",
      enabled: !off.has("ShivanshAI-1.1 Pro"),
      supportsReasoningEffort: false,
      temperature: 0.7,
      maxTokens: 4096,
    },
    "ShivanshAI-1.1 MAX": {
      display: "ShivanshAI-1.1 MAX",
      provider: "bluesminds",
      model: process.env.BLUESMINDS_MODEL_MAX || "gpt-6-astra",
      tier: "max",
      description: "Highest-capability experience.",
      enabled: !off.has("ShivanshAI-1.1 MAX"),
      supportsReasoningEffort: false,
      temperature: 0.7,
      maxTokens: 4096,
    },
  };
}

function resolveModel(name) {
  const reg = registry();
  const model = reg[name] || reg[DEFAULT_MODEL];
  return { ...model, pricing: (parsePricing()[model.display]) || { input: 0, output: 0 } };
}

function publicModels() {
  const reg = registry();
  return Object.values(reg).map((m) => ({
    id: m.display,
    name: m.display,
    tier: m.tier,
    description: m.description,
    enabled: m.enabled,
    default: m.display === DEFAULT_MODEL,
  }));
}

function providerConfig(provider) {
  if (provider === "groq") {
    const base = (process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/+$/, "");
    return {
      provider: "groq",
      url: `${base}/chat/completions`,
      key: process.env.GROQ_API_KEY || "",
      keyName: "GROQ_API_KEY",
    };
  }
  if (provider === "bluesminds") {
    const base = (process.env.BLUESMINDS_BASE_URL || "https://api.bluesminds.com/v1").replace(/\/+$/, "");
    return {
      provider: "bluesminds",
      url: `${base}/chat/completions`,
      key: process.env.BLUESMINDS_API_KEY || "",
      keyName: "BLUESMINDS_API_KEY",
    };
  }
  return { provider, url: "", key: "", keyName: "UNKNOWN" };
}

function estimateCost(modelDisplay, usage) {
  const pricing = (parsePricing()[modelDisplay]) || { input: 0, output: 0 };
  const inTok = Number(usage?.prompt_tokens || 0);
  const outTok = Number(usage?.completion_tokens || 0);
  const cached = Number(usage?.prompt_tokens_details?.cached_tokens || 0);
  const billedIn = Math.max(0, inTok - cached);
  const cost = (billedIn / 1_000_000) * pricing.input + (outTok / 1_000_000) * pricing.output;
  return {
    inputTokens: inTok,
    outputTokens: outTok,
    cachedTokens: cached,
    costUsd: Number(cost.toFixed(8)),
  };
}

module.exports = {
  DEFAULT_MODEL,
  registry,
  resolveModel,
  publicModels,
  providerConfig,
  estimateCost,
};
