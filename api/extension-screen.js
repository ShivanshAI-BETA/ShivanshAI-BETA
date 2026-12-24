/* Local extension inference with the same server-side message screening and bans. */
const {
  applyCors, sameOrigin, json, readBody, getBearer, accountFromToken,
  banForUser, ipBanForIp, deviceBanForId, normalizeDeviceId,
  clientIp, rateLimit, logAccountDevice,
} = require('./_admin.js');
const { moderateAndMaybeBan } = require('./_moderation.js');

const MAX_MESSAGES = 12;
const MAX_CONTENT = 12000;
const MAX_TOTAL = 50000;

function cleanMessages(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  let total = 0;
  for (const value of input.slice(-MAX_MESSAGES).reverse()) {
    if (!value || !['user', 'assistant'].includes(value.role) || typeof value.content !== 'string') continue;
    const content = value.content.trim().slice(0, MAX_CONTENT);
    if (!content || total + content.length > MAX_TOTAL) break;
    total += content.length;
    out.unshift({ role: value.role, content });
  }
  return out;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  applyCors(req, res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });
  if (!sameOrigin(req)) return json(res, 403, { error: 'Cross-origin requests are not allowed.' });

  let body;
  try { body = req.body === undefined ? await readBody(req) : req.body; }
  catch { return json(res, 400, { error: 'Invalid request.' }); }
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { return json(res, 400, { error: 'Invalid request.' }); }
  }
  if (!body || typeof body !== 'object') return json(res, 400, { error: 'Invalid request.' });

  const ip = clientIp(req);
  if (!rateLimit(`extension-screen:${ip}`, 60, 60_000)) {
    return json(res, 429, { error: 'Too many requests. Try again shortly.' });
  }
  const messages = cleanMessages(body.messages);
  if (!messages.some((message) => message.role === 'user')) return json(res, 400, { error: 'Send a message first.' });
  const deviceId = normalizeDeviceId(body.deviceId);
  const token = getBearer(req);
  let userId = '';
  let email = '';

  if (token) {
    const account = await accountFromToken(token);
    if (!account.ok) {
      if (account.banned) {
        const ban = account.userId ? await banForUser({ id: account.userId }) : null;
        return json(res, 403, { error: "You've been banned from ShivanshAI by its Moderation team.", code: 'banned', scope: 'account', reason: ban?.reason || '', permanent: Boolean(ban?.permanent), expiresAt: ban?.expiresAt || null });
      }
      return json(res, 401, { error: 'Your session is invalid. Sign in again.', code: 'session_invalid' });
    }
    userId = account.userId || '';
    email = account.email || '';
    if (userId && deviceId) await logAccountDevice({ userId, deviceId, ip, userAgent: String(req.headers['user-agent'] || '').slice(0, 300) }).catch(() => null);
    const accountBan = await banForUser(account.user);
    if (accountBan) return json(res, 403, { error: "You've been banned from ShivanshAI by its Moderation team.", code: 'banned', scope: 'account', reason: accountBan.reason || '', permanent: Boolean(accountBan.permanent), expiresAt: accountBan.expiresAt || null });
  } else {
    const ipBan = await ipBanForIp(ip);
    if (ipBan) return json(res, 403, { error: "You've been banned from ShivanshAI by its Moderation team.", code: 'banned', scope: 'ip', reason: ipBan.reason || '', permanent: Boolean(ipBan.permanent), expiresAt: ipBan.expiresAt || null });
  }
  const deviceBan = await deviceBanForId(deviceId);
  if (deviceBan) return json(res, 403, { error: "You've been banned from ShivanshAI by its Moderation team.", code: 'banned', scope: 'device', reason: deviceBan.reason || '', permanent: Boolean(deviceBan.permanent), expiresAt: deviceBan.expiresAt || null });

  const autoBan = await moderateAndMaybeBan({ messages, transcript: messages, userId, email, ip, deviceId });
  if (autoBan) return json(res, 403, { error: "You've been banned from ShivanshAI by its Moderation team.", code: 'banned', scope: 'device', reason: autoBan.reason || '', permanent: Boolean(autoBan.permanent), expiresAt: autoBan.expiresAt || null });
  return json(res, 200, { ok: true });
};
