#!/usr/bin/env node
import http from 'node:http';
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';

const HOST = '127.0.0.1';
const PORT = Number(process.env.SHIVANSHAI_CHATGPT_PORT || 1455);
const EXTENSION_ORIGIN = 'chrome-extension://ecncbclapbopmaielaeiinoodabljfem';
const AUTH_BASE = 'https://auth.openai.com';
const API_BASE = 'https://api.openai.com/v1';
const RESOURCE = `${API_BASE}`;
const CALLBACK_PATH = '/auth/callback';
const REQUIRED_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPE = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const DATA_DIR = join(homedir(), '.config', 'shivanshai-chatgpt');
const DATA_FILE = join(DATA_DIR, 'credentials.json');
const pendingAuth = new Map();
let refreshPromise = null;
let jwksCache = null;
const modelCache = new Map();
let activeResponseController = null;
let lastAuthResult = null;

function b64url(value) {
  return Buffer.from(value).toString('base64url');
}

function json(res, status, value, extra = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...extra,
  });
  res.end(body);
}

function allowedOrigin(req) {
  return req.headers.origin === EXTENSION_ORIGIN;
}

function corsHeaders(req) {
  return allowedOrigin(req) ? {
    'access-control-allow-origin': EXTENSION_ORIGIN,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'vary': 'Origin',
  } : {};
}

function isExtensionRequest(req) {
  return allowedOrigin(req) &&
    (req.headers.host === `${HOST}:${PORT}` || req.headers.host === `${HOST}`);
}

function blankStore() {
  return { activeAccountId: null, accounts: [] };
}

async function loadStore() {
  try {
    const parsed = JSON.parse(await readFile(DATA_FILE, 'utf8'));
    return {
      activeAccountId: typeof parsed.activeAccountId === 'string' ? parsed.activeAccountId : null,
      accounts: Array.isArray(parsed.accounts) ? parsed.accounts.filter(a =>
        a && typeof a.accountId === 'string' && typeof a.clientId === 'string'
      ) : [],
    };
  } catch {
    return blankStore();
  }
}

async function saveStore(store) {
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  await chmod(DATA_DIR, 0o700).catch(() => {});
  const temporary = `${DATA_FILE}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(store, null, 2), { mode: 0o600 });
  await chmod(temporary, 0o600).catch(() => {});
  await rename(temporary, DATA_FILE);
  await chmod(DATA_FILE, 0o600).catch(() => {});
}

function accountSummary(account) {
  return {
    accountId: account.accountId,
    email: account.email || '',
    name: account.name || '',
    connected: Boolean(account.accessToken && account.refreshToken && account.scopes?.includes(REQUIRED_SCOPE)),
    planUsageEnabled: Boolean(account.scopes?.includes(REQUIRED_SCOPE)),
    expiresAt: Number(account.expiresAt) || 0,
  };
}

async function selectedAccount(store = null) {
  const data = store || await loadStore();
  return data.accounts.find(account => account.accountId === data.activeAccountId) || null;
}

function pkcePair() {
  const verifier = b64url(randomBytes(48));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

async function startAuthorization(accountId) {
  const store = await loadStore();
  const saved = accountId ? store.accounts.find(item => item.accountId === accountId) : null;
  if (accountId && !saved) throw new Error('That ChatGPT account is no longer available on this computer.');
  const state = b64url(randomBytes(32));
  const nonce = b64url(randomBytes(32));
  const { verifier, challenge } = pkcePair();
  const redirectUri = `http://${HOST}:${PORT}${CALLBACK_PATH}`;
  const clientId = saved?.clientId || 'dynamic_agent_client';
  const url = new URL('/api/accounts/authorize', AUTH_BASE);
  const params = {
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: SCOPE,
    resource: RESOURCE,
    state,
    nonce,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    ext_agent_host_id: `urn:uuid:${await hostId()}`,
  };
  if (saved) {
    if (saved.email) params.login_hint = saved.email;
    if (saved.idToken) params.id_token_hint = saved.idToken;
  } else {
    params.agent_name_hint = 'ShivanshAI';
  }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  pendingAuth.set(state, {
    state, nonce, verifier, redirectUri, clientId,
    existingAccountId: saved?.accountId || null,
    createdAt: Date.now(),
  });
  for (const [key, flow] of pendingAuth) {
    if (Date.now() - flow.createdAt > 10 * 60 * 1000) pendingAuth.delete(key);
  }
  return { authorizationUrl: url.href, state };
}

let persistedHostId;
async function hostId() {
  if (persistedHostId) return persistedHostId;
  const path = join(DATA_DIR, 'host-id');
  try {
    const value = (await readFile(path, 'utf8')).trim();
    if (/^[0-9a-f-]{36}$/i.test(value)) return (persistedHostId = value);
  } catch {}
  const value = randomUUID();
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  await chmod(DATA_DIR, 0o700).catch(() => {});
  await writeFile(path, value, { mode: 0o600 });
  await chmod(path, 0o600).catch(() => {});
  persistedHostId = value;
  return value;
}

function parseJwt(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('OpenAI returned an invalid ID token.');
  return {
    header: JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')),
    claims: JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')),
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: Buffer.from(parts[2], 'base64url'),
  };
}

async function getJwks() {
  if (jwksCache && jwksCache.expiresAt > Date.now()) return jwksCache.keys;
  const discoveryResponse = await fetch(`${AUTH_BASE}/.well-known/openid-configuration`, { cache: 'no-store' });
  if (!discoveryResponse.ok) throw new Error('Could not load OpenAI sign-in configuration.');
  const discovery = await discoveryResponse.json();
  if (typeof discovery.jwks_uri !== 'string' || !discovery.jwks_uri.startsWith(`${AUTH_BASE}/`)) {
    throw new Error('OpenAI sign-in configuration had an unexpected signing-key URL.');
  }
  const response = await fetch(discovery.jwks_uri, { cache: 'no-store' });
  if (!response.ok) throw new Error('Could not load OpenAI sign-in verification keys.');
  const body = await response.json();
  if (!Array.isArray(body.keys)) throw new Error('OpenAI sign-in keys were not available.');
  jwksCache = { keys: body.keys, expiresAt: Date.now() + 60 * 60 * 1000 };
  return body.keys;
}

async function validateIdToken(token, expectedNonce, clientId) {
  const parsed = parseJwt(token);
  if (parsed.header.alg !== 'RS256' || typeof parsed.header.kid !== 'string') {
    throw new Error('OpenAI returned an unsupported ID-token signature.');
  }
  const jwk = (await getJwks()).find(key => key.kid === parsed.header.kid && key.use === 'sig' && key.alg === 'RS256');
  if (!jwk) throw new Error('OpenAI ID-token signing key was not found.');
  const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
  if (!verify('RSA-SHA256', Buffer.from(parsed.signingInput), publicKey, parsed.signature)) {
    throw new Error('OpenAI ID-token signature validation failed.');
  }
  const claims = parsed.claims;
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== AUTH_BASE || !audience.includes(clientId) ||
      !Number.isFinite(claims.exp) || claims.exp <= Math.floor(Date.now() / 1000) ||
      claims.nonce !== expectedNonce || typeof claims.sub !== 'string') {
    throw new Error('OpenAI ID-token claims did not match this sign-in attempt.');
  }
  return claims;
}

async function exchangeCode(flow, code) {
  const response = await fetch(`${AUTH_BASE}/api/accounts/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: flow.clientId,
      code,
      code_verifier: flow.verifier,
      redirect_uri: flow.redirectUri,
      resource: RESOURCE,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error_description || data.error || `OpenAI sign-in failed (${response.status}).`);
  if (!data.access_token || !data.refresh_token || !data.id_token) {
    throw new Error('OpenAI did not return the credentials required for ChatGPT plan usage.');
  }
  const claims = await validateIdToken(data.id_token, flow.nonce, flow.clientId);
  const scopes = String(data.scope || '').split(/\s+/).filter(Boolean);
  if (!scopes.includes(REQUIRED_SCOPE)) {
    throw new Error('Sign-in completed, but ChatGPT plan usage was not authorized. Reconnect and approve plan usage.');
  }
  return { data, claims, scopes };
}

async function finishAuthorization(url) {
  const state = url.searchParams.get('state');
  const flow = state && pendingAuth.get(state);
  if (!flow) throw new Error('This sign-in expired or its state did not match. Start again from ShivanshAI.');
  pendingAuth.delete(state);
  if (url.searchParams.get('error')) {
    throw new Error(url.searchParams.get('error_description') || 'ChatGPT sign-in was cancelled.');
  }
  const code = url.searchParams.get('code');
  const returnedClientId = url.searchParams.get('client_id');
  if (!code || (flow.clientId === 'dynamic_agent_client' && !returnedClientId) ||
      (returnedClientId && flow.clientId !== 'dynamic_agent_client' && returnedClientId !== flow.clientId)) {
    throw new Error('OpenAI returned an incomplete or mismatched sign-in response.');
  }
  const issuedClientId = returnedClientId || flow.clientId;
  if (flow.clientId === 'dynamic_agent_client') flow.clientId = issuedClientId;
  const { data, claims, scopes } = await exchangeCode(flow, code);
  const accountId = createHash('sha256').update(`${claims.iss}\n${claims.sub}\n${issuedClientId}`).digest('hex').slice(0, 32);
  const store = await loadStore();
  const record = {
    accountId,
    clientId: issuedClientId,
    subject: claims.sub,
    email: typeof claims.email === 'string' ? claims.email : '',
    name: typeof claims.name === 'string' ? claims.name : '',
    idToken: data.id_token,
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    scopes,
    expiresAt: Date.now() + Math.max(60, Number(data.expires_in) || 3600) * 1000,
  };
  const index = store.accounts.findIndex(item => item.accountId === accountId);
  if (index >= 0) store.accounts[index] = record;
  else store.accounts.push(record);
  store.activeAccountId = accountId;
  await saveStore(store);
  return record;
}

async function refreshAccount(account) {
  if (!account?.refreshToken || !account?.clientId) throw new Error('Reconnect this ChatGPT account to continue.');
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    const response = await fetch(`${AUTH_BASE}/api/accounts/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: account.clientId,
        refresh_token: account.refreshToken,
        resource: RESOURCE,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token || !data.refresh_token) {
      throw new Error(data.error_description || data.error || 'Could not refresh ChatGPT sign-in. Reconnect your account.');
    }
    const store = await loadStore();
    const index = store.accounts.findIndex(item => item.accountId === account.accountId);
    if (index < 0) throw new Error('ChatGPT account was disconnected. Connect it again.');
    store.accounts[index] = {
      ...store.accounts[index],
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Date.now() + Math.max(60, Number(data.expires_in) || 3600) * 1000,
      scopes: String(data.scope || store.accounts[index].scopes.join(' ')).split(/\s+/).filter(Boolean),
    };
    await saveStore(store);
    return store.accounts[index];
  })();
  try { return await refreshPromise; }
  finally { refreshPromise = null; }
}

async function validAccessToken(account) {
  if (!account) throw new Error('Connect ChatGPT before using its plan.');
  if (account.expiresAt > Date.now() + 60_000 && account.accessToken) return account.accessToken;
  const refreshed = await refreshAccount(account);
  return refreshed.accessToken;
}

async function listModels(account) {
  const cached = modelCache.get(account?.accountId);
  if (cached && cached.expiresAt > Date.now()) return cached.models;
  const token = await validAccessToken(account);
  const response = await fetch(`${API_BASE}/models`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message || `Could not load available ChatGPT models (${response.status}).`);
  const models = Array.isArray(body.models) ? body.models : [];
  const result = models
    .filter(model => model && model.visibility === 'list' && typeof model.slug === 'string')
    .map(model => ({ id: model.slug, name: typeof model.display_name === 'string' ? model.display_name : model.slug }));
  modelCache.set(account.accountId, { models: result, expiresAt: Date.now() + 5 * 60 * 1000 });
  return result;
}

async function readJson(req, maxBytes = 1_500_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Request is too large.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('Request body must be valid JSON.'); }
}

function callbackPage(message, ok) {
  const title = ok ? 'ChatGPT connected' : 'Could not connect ChatGPT';
  const safeMessage = String(message).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>body{margin:0;background:#09090b;color:#f4f4f5;font:16px/1.5 system-ui;display:grid;place-items:center;min-height:100vh}main{max-width:440px;padding:32px;border:1px solid #2b2b30;border-radius:18px;background:#141417}h1{font-size:22px}p{color:#b8b8c0}</style><main><h1>${title}</h1><p>${safeMessage}</p><p>You can close this tab and return to ShivanshAI.</p></main>`;
}

async function handle(req, res) {
  const requestUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  if (requestUrl.pathname === CALLBACK_PATH && req.method === 'GET') {
    try {
      const account = await finishAuthorization(requestUrl);
      lastAuthResult = {
        state: requestUrl.searchParams.get('state'),
        ok: true,
        email: account.email || '',
        updatedAt: Date.now(),
      };
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(callbackPage('Your connection is ready. Return to the ShivanshAI extension.', true));
    } catch (error) {
      lastAuthResult = {
        state: requestUrl.searchParams.get('state'),
        ok: false,
        message: error instanceof Error ? error.message : 'Sign-in failed.',
        updatedAt: Date.now(),
      };
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(callbackPage(error instanceof Error ? error.message : 'Sign-in failed.', false));
    }
    return;
  }

  if (!isExtensionRequest(req)) {
    json(res, 403, { error: 'Only the ShivanshAI browser extension can use this local helper.' });
    return;
  }
  const cors = corsHeaders(req);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    res.end();
    return;
  }
  if (req.method === 'GET' && requestUrl.pathname === '/status') {
    const store = await loadStore();
    json(res, 200, {
      activeAccountId: store.activeAccountId,
      accounts: store.accounts.map(accountSummary),
      port: PORT,
      authResult: lastAuthResult,
    }, cors);
    return;
  }
  if (req.method === 'POST' && requestUrl.pathname === '/auth/start') {
    try {
      const body = await readJson(req, 16_000);
      const result = await startAuthorization(typeof body.accountId === 'string' ? body.accountId : null);
      json(res, 200, result, cors);
    } catch (error) {
      json(res, 400, { error: error instanceof Error ? error.message : 'Could not start ChatGPT sign-in.' }, cors);
    }
    return;
  }
  if (req.method === 'POST' && requestUrl.pathname === '/account/select') {
    try {
      const body = await readJson(req, 16_000);
      const store = await loadStore();
      if (!store.accounts.some(account => account.accountId === body.accountId)) throw new Error('ChatGPT account was not found.');
      store.activeAccountId = body.accountId;
      await saveStore(store);
      json(res, 200, { ok: true, activeAccountId: body.accountId }, cors);
    } catch (error) {
      json(res, 400, { error: error instanceof Error ? error.message : 'Could not select ChatGPT account.' }, cors);
    }
    return;
  }
  if (req.method === 'POST' && requestUrl.pathname === '/account/disconnect') {
    try {
      const body = await readJson(req, 16_000);
      const store = await loadStore();
      const index = store.accounts.findIndex(account => account.accountId === body.accountId);
      if (index < 0) throw new Error('ChatGPT account was not found.');
      const account = store.accounts[index];
      if (account.refreshToken) {
        const discoveryResponse = await fetch(`${AUTH_BASE}/.well-known/openid-configuration`, { cache: 'no-store' });
        if (!discoveryResponse.ok) throw new Error('Could not confirm ChatGPT disconnection. Try again.');
        const discovery = await discoveryResponse.json();
        if (typeof discovery.revocation_endpoint === 'string' && discovery.revocation_endpoint.startsWith(`${AUTH_BASE}/`)) {
          const revoked = await fetch(discovery.revocation_endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              token: account.refreshToken,
              token_type_hint: 'refresh_token',
              client_id: account.clientId,
            }),
            signal: AbortSignal.timeout(15_000),
          }).catch(() => null);
          if (!revoked?.ok) throw new Error('ChatGPT sign-out could not be confirmed. Try again or disconnect ShivanshAI in ChatGPT settings.');
        }
      }
      store.accounts[index] = {
        accountId: account.accountId,
        clientId: account.clientId,
        subject: account.subject,
        email: account.email || '',
        name: account.name || '',
        idToken: '',
        accessToken: '',
        refreshToken: '',
        scopes: [],
        expiresAt: 0,
      };
      if (store.activeAccountId === body.accountId) {
        store.activeAccountId = store.accounts.find(item => item.accessToken)?.accountId || null;
      }
      await saveStore(store);
      json(res, 200, { ok: true, activeAccountId: store.activeAccountId }, cors);
    } catch (error) {
      json(res, 400, { error: error instanceof Error ? error.message : 'Could not disconnect ChatGPT.' }, cors);
    }
    return;
  }
  if (req.method === 'GET' && requestUrl.pathname === '/models') {
    try {
      const account = await selectedAccount();
      const models = await listModels(account);
      json(res, 200, { models }, cors);
    } catch (error) {
      json(res, 401, { error: error instanceof Error ? error.message : 'Could not load models.' }, cors);
    }
    return;
  }
  if (req.method === 'POST' && requestUrl.pathname === '/responses') {
    let input;
    try {
      input = await readJson(req);
      if (!input || typeof input.model !== 'string' || !Array.isArray(input.input) ||
          typeof input.instructions !== 'string') throw new Error('Model, instructions, and input are required.');
      if (input.instructions.length > 60_000 || Buffer.byteLength(JSON.stringify(input.input)) > 1_200_000) {
        throw new Error('The browser task is too large. Shorten the request or page context.');
      }
      const models = await listModels(await selectedAccount());
      if (!models.some(model => model.id === input.model)) throw new Error('That model is not available for this ChatGPT account. Reload the model list.');
    } catch (error) {
      json(res, 400, { error: error instanceof Error ? error.message : 'Invalid ChatGPT request.' }, cors);
      return;
    }
    const account = await selectedAccount();
    try {
      const token = await validAccessToken(account);
      const controller = new AbortController();
      activeResponseController = controller;
      res.on('close', () => {
        if (!res.writableEnded && activeResponseController === controller) controller.abort();
      });
      const upstream = await fetch(`${API_BASE}/responses`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: input.model,
          instructions: input.instructions,
          input: input.input,
          store: false,
          stream: true,
        }),
        signal: controller.signal,
      });
      if (!upstream.ok) {
        const body = await upstream.text();
        json(res, upstream.status, { error: body.slice(0, 4000) }, cors);
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        ...cors,
      });
      const reader = upstream.body?.getReader();
      if (!reader) {
        res.end();
        return;
      }
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done || controller.signal.aborted) break;
          if (!res.write(Buffer.from(value))) {
            await new Promise(resolve => res.once('drain', resolve));
          }
        }
      } finally {
        if (activeResponseController === controller) activeResponseController = null;
        if (!res.writableEnded) res.end();
      }
    } catch (error) {
      if (!res.headersSent) json(res, 502, { error: error instanceof Error ? error.message : 'ChatGPT request failed.' }, cors);
      else if (!res.writableEnded) res.end();
    }
    return;
  }
  json(res, 404, { error: 'Not found.' }, cors);
}

const server = http.createServer((req, res) => {
  Promise.resolve(handle(req, res)).catch(error => {
    if (!res.headersSent) json(res, 500, { error: error instanceof Error ? error.message : 'Local helper error.' }, corsHeaders(req));
    else res.end();
  });
});

server.on('error', error => {
  console.error(`Could not start local ChatGPT helper on ${HOST}:${PORT}: ${error.message}`);
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`ShivanshAI ChatGPT helper listening on http://${HOST}:${PORT}`);
  console.log('Keep this process running while using ChatGPT plan mode. Credentials stay in your local user folder.');
});

process.on('SIGINT', () => {
  activeResponseController?.abort();
  server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  activeResponseController?.abort();
  server.close(() => process.exit(0));
});
