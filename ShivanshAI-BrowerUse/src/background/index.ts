import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = 'https://swzmttwzohfoglnpkfxh.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_91jCSQa_s-B_kuU_1g5HKg_9x0Pt1GD';
const SESSION_KEY = 'sba_supabase_session';

const storage = {
  async getItem(key: string): Promise<string | null> {
    const stored = await chrome.storage.local.get(key);
    const value = stored[key];
    return typeof value === 'string' ? value : null;
  },
  async setItem(key: string, value: string): Promise<void> {
    await chrome.storage.local.set({ [key]: value });
  },
  async removeItem(key: string): Promise<void> {
    await chrome.storage.local.remove(key);
  }
};

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    storage,
    storageKey: SESSION_KEY
  }
});

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('sidePanel setup failed', err));

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'shivanshai:connect-session') {
    const session = message.session;
    if (!session?.access_token || !session?.refresh_token) {
      sendResponse({ ok: false, error: 'No website session found.' });
      return;
    }
    supabase.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token
    }).then(({ error }) => {
      if (error) sendResponse({ ok: false, error: error.message });
      else sendResponse({ ok: true });
    }).catch((err) => {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    });
    return true;
  }
  if (message?.type === 'shivanshai:get-status') {
    supabase.auth.getSession().then(({ data }) => {
      sendResponse({ ok: true, signedIn: Boolean(data.session?.user) });
    }).catch(() => sendResponse({ ok: true, signedIn: false }));
    return true;
  }
});
