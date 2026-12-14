/* =========================================================
   ShivanshAI — model usage / cost logging (server-side)

   Writes to Supabase when a service role key is configured.
   Fails open (returns null) when the table is missing or the
   key is not configured, so chat keeps working; logs are still
   printed to server console.
   ========================================================= */

const { supabaseFetch } = require("./_admin.js");

async function logModelUsage(entry) {
  const row = {
    user_id: entry.userId || null,
    email: entry.email || null,
    ip: entry.ip || null,
    device_id: entry.deviceId || null,
    display_model: entry.displayModel,
    provider: entry.provider,
    provider_model: entry.providerModel,
    tier: entry.tier || null,
    input_tokens: Number(entry.inputTokens || 0),
    output_tokens: Number(entry.outputTokens || 0),
    cached_tokens: Number(entry.cachedTokens || 0),
    cost_usd: Number(entry.costUsd || 0),
    latency_ms: Number(entry.latencyMs || 0),
    status: entry.status || "ok",
    error: entry.error ? String(entry.error).slice(0, 1000) : null,
    created_at: new Date().toISOString(),
  };

  // Always keep a server-side record in logs.
  console.log("[model-usage]", JSON.stringify({
    displayModel: row.display_model,
    provider: row.provider,
    providerModel: row.provider_model,
    status: row.status,
    latencyMs: row.latency_ms,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cachedTokens: row.cached_tokens,
    costUsd: row.cost_usd,
    error: row.error,
  }));

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return { stored: false, reason: "no_service_role" };
  try {
    const res = await supabaseFetch("/rest/v1/model_usage", {
      method: "POST",
      service: true,
      prefer: "return=minimal",
      body: row,
    });
    if (!res.ok) {
      console.warn("[model-usage] db insert failed", res.status, JSON.stringify(res.data).slice(0, 300));
      return { stored: false, reason: "db_error", status: res.status };
    }
    return { stored: true };
  } catch (err) {
    console.warn("[model-usage] db insert error", err?.message || err);
    return { stored: false, reason: "exception" };
  }
}

async function getModelUsageSummary(limit = 200) {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return { ready: false, rows: [] };
  const res = await supabaseFetch(
    `/rest/v1/model_usage?select=*&order=created_at.desc&limit=${Math.max(1, Math.min(limit, 500))}`,
    { service: true }
  ).catch(() => ({ ok: false, data: [] }));
  if (!res.ok) return { ready: false, rows: [] };
  const rows = Array.isArray(res.data) ? res.data : [];
  const byModel = {};
  let totalCost = 0;
  for (const r of rows) {
    const k = r.display_model || "unknown";
    byModel[k] = byModel[k] || { model: k, requests: 0, errors: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0, avgLatencyMs: 0, _lat: 0 };
    const m = byModel[k];
    m.requests += 1;
    if (r.status !== "ok") m.errors += 1;
    m.inputTokens += Number(r.input_tokens || 0);
    m.outputTokens += Number(r.output_tokens || 0);
    m.cachedTokens += Number(r.cached_tokens || 0);
    m.costUsd = Number((m.costUsd + Number(r.cost_usd || 0)).toFixed(8));
    m._lat += Number(r.latency_ms || 0);
    totalCost += Number(r.cost_usd || 0);
  }
  for (const m of Object.values(byModel)) {
    m.avgLatencyMs = m.requests ? Math.round(m._lat / m.requests) : 0;
    delete m._lat;
  }
  return {
    ready: true,
    rows,
    summary: {
      totalCostUsd: Number(totalCost.toFixed(8)),
      byModel: Object.values(byModel).sort((a, b) => b.requests - a.requests),
    },
  };
}

module.exports = { logModelUsage, getModelUsageSummary };
