import { createClient, type Session, type User } from '@supabase/supabase-js';

export const SUPABASE_URL = 'https://swzmttwzohfoglnpkfxh.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_91jCSQa_s-B_kuU_1g5HKg_9x0Pt1GD';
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

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    storage,
    storageKey: SESSION_KEY
  }
});

export type { Session, User };
