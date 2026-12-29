/* Bridge between ShivanshAI website and the extension. */
(function () {
  // Chrome match patterns do not restrict localhost ports.
  if (!['https://shivanshai-beta.vercel.app', 'http://localhost:3000', 'http://127.0.0.1:3000',
        'http://localhost:8000', 'http://127.0.0.1:8000'].includes(location.origin)) return;
  const SOURCE = 'shivanshai-web';
  const SOURCE_EXT = 'shivanshai-extension';
  const SUPABASE_KEY = 'sb-swzmttwzohfoglnpkfxh-auth-token';

  function readSession() {
    try {
      const raw = localStorage.getItem(SUPABASE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      const access_token = data?.access_token || data?.currentSession?.access_token;
      const refresh_token = data?.refresh_token || data?.currentSession?.refresh_token;
      if (!access_token || !refresh_token) return null;
      return { access_token, refresh_token };
    } catch {
      return null;
    }
  }

  async function sendSession() {
    const session = readSession();
    if (!session) {
      window.postMessage({ source: SOURCE_EXT, type: 'extension-connect-result', ok: false, error: 'no-session' }, window.location.origin);
      return { ok: false, error: 'no-session' };
    }
    try {
      const res = await chrome.runtime.sendMessage({ type: 'shivanshai:connect-session', session });
      const payload = { ok: Boolean(res?.ok), error: res?.error || '' };
      window.postMessage({ source: SOURCE_EXT, type: 'extension-connect-result', ...payload }, window.location.origin);
      return payload;
    } catch {
      const payload = { ok: false, error: 'extension-unavailable' };
      window.postMessage({ source: SOURCE_EXT, type: 'extension-connect-result', ...payload }, window.location.origin);
      return payload;
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== SOURCE) return;
    if (data.type === 'connect-extension') void sendSession();
    if (data.type === 'ping-extension') {
      window.postMessage({ source: SOURCE_EXT, type: 'extension-present' }, window.location.origin);
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'shivanshai:request-connect') {
      sendSession().then(sendResponse).catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }
  });

  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('connectExtension') === '1') {
      setTimeout(() => { void sendSession(); }, 800);
      setTimeout(() => { void sendSession(); }, 2500);
    }
  } catch { /* ignore */ }

  window.postMessage({ source: SOURCE_EXT, type: 'extension-present' }, window.location.origin);
})();
