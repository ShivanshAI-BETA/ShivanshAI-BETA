import { getAccessToken } from '@shared/db';
import type { ChatMessage } from '@shared/types';
import { DEFAULT_SETTINGS } from '@shared/types';

const DEVICE_ID_KEY = 'sba_device_id';

async function getDeviceId(): Promise<string> {
  const stored = await chrome.storage.local.get(DEVICE_ID_KEY);
  const existing = stored[DEVICE_ID_KEY];
  if (typeof existing === 'string' && existing) return existing;
  const id = crypto.randomUUID();
  await chrome.storage.local.set({ [DEVICE_ID_KEY]: id });
  return id;
}

// Use the existing safety classifier/bans while online. It receives only chat
// turns. When the connection is unavailable, local inference remains usable.
export async function screenMessages(messages: ChatMessage[], signal: AbortSignal) {
  try {
    const token = await getAccessToken();
    signal.throwIfAborted();
    const response = await fetch(`${DEFAULT_SETTINGS.apiBase.replace(/\/+$/, '')}/api/extension-screen`, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({
        deviceId: await getDeviceId(),
        messages: messages.filter(({ role }) => role === 'user').slice(-12).map(({ role, text }) => ({ role, content: text.slice(0, 12000) })),
      }),
    });
    if (response.status === 403) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "You've been banned from ShivanshAI by its Moderation team.");
    }
    if (response.status === 429) throw new Error('Too many requests. Try again shortly.');
    if (response.status === 401) throw new Error('Your session is invalid. Sign in again.');
    // Network outages and an older deployed site use the same fail-open behavior
    // as the existing classifier, keeping the downloaded model usable offline.
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && /banned|Too many requests|session is invalid/i.test(error.message)) throw error;
  }
}
