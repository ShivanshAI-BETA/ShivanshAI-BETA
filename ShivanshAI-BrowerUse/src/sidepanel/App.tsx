import React, { useEffect, useMemo, useRef, useState } from 'react';
import manifest from '../../public/manifest.json';
import type { ChatMessage } from '@shared/types';
import { formatText, formatInlineText, sanitizeIdentity } from './render';
import { DEFAULT_SETTINGS } from '@shared/types';
import {
  type AccountProfile,
  type ChatRecord,
  deleteChat as dbDeleteChat,
  ensureProfile,
  getAccessToken,
  getProfile,
  loadChats as dbLoadChats,
  saveChat as dbSaveChat,
  signOut,
} from '@shared/db';
import { supabase } from '@shared/supabase';

const STORAGE_KEY = 'sba_chat_state_v2';
const DEVICE_ID_KEY = 'sba_device_id';

function uid(): string {
  return globalThis.crypto?.randomUUID?.() || `id_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function newChat(model = DEFAULT_SETTINGS.model): ChatRecord {
  return { id: uid(), title: 'New conversation', model, updatedAt: Date.now(), messages: [] };
}

async function getDeviceId(): Promise<string> {
  const stored = await chrome.storage.local.get(DEVICE_ID_KEY);
  const existing = stored[DEVICE_ID_KEY];
  if (typeof existing === 'string' && existing) return existing;
  const id = globalThis.crypto?.randomUUID?.() || `dev_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  await chrome.storage.local.set({ [DEVICE_ID_KEY]: id });
  return id;
}

function titleFor(messages: ChatMessage[]): string {
  const first = messages.find((m) => m.role === 'user')?.text?.trim() || 'New conversation';
  return first.length > 48 ? `${first.slice(0, 48)}…` : first;
}

const IMAGE_REQUEST = new RegExp(
  "^(?:hey\\s+shivanshai[,!]?\\s*)?(?:please\\s+)?" +
    "(?:can\\s+you\\s+|could\\s+you\\s+|would\\s+you\\s+)?" +
    "(?:" +
      "(?:make|create|generate|render|produce|design)\\b[^\\n]{0,80}\\b" +
        "(?:image|picture|pic|photo|photograph|illustration|drawing|painting|" +
        "art|artwork|poster|wallpaper|logo|icon|avatar|sticker|portrait|landscape|scene)\\b" +
      "|(?:draw|paint|sketch)\\s+(?:me\\s+)?(?:a|an|the|this|that)\\b" +
      "|(?:give|show)\\s+me\\s+(?:a\\s+|an\\s+|the\\s+)?(?:image|picture|pic|photo|" +
        "illustration|drawing|poster|logo|wallpaper)\\b" +
      "|(?:an?\\s+)?(?:image|picture|photo|illustration|drawing|painting|" +
        "poster|logo|wallpaper|portrait|landscape)\\s+of\\b" +
      "|(?:i\\s+(?:want|need)|i'd\\s+like)\\s+(?:an?\\s+)?(?:image|picture|" +
        "photo|illustration|drawing|poster|logo|wallpaper|portrait|landscape)\\b" +
    ")",
  "i"
);
const IMAGE_TALK = /\b(?:image|picture)\s+(?:generation|model|models|api|prompt|prompts|pipeline|code|script|editor|gallery|button|format|file|quality|size)\b/i;
const NOT_AN_IMAGE = /^draw\s+a\s+conclusion\b/i;

function looksLikeImageRequest(text: string): boolean {
  const value = String(text || '').trim();
  if (!value || value.length > 400) return false;
  if (/^(?:how|what|why|when|where|who|which|explain|describe|tell\s+me\s+about)\b/i.test(value)) return false;
  if (IMAGE_TALK.test(value) || NOT_AN_IMAGE.test(value)) return false;
  return IMAGE_REQUEST.test(value);
}

function imageSizeFor(text: string): 'wide' | 'tall' | 'square' {
  const value = String(text || '');
  if (/\b(?:wide|landscape|widescreen|panorama|panoramic|banner|16\s*:\s*9)\b/i.test(value)) return 'wide';
  if (/\b(?:tall|portrait|vertical|9\s*:\s*16)\b/i.test(value)) return 'tall';
  return 'square';
}

async function generateImage(prompt: string, size: 'wide' | 'tall' | 'square', signal?: AbortSignal): Promise<{ url: string; prompt: string }> {
  const base = DEFAULT_SETTINGS.apiBase.replace(/\/+$/, '');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = await getAccessToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${base}/api/image`, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({ prompt, size, deviceId: await getDeviceId() })
  });
  const data = await res.json().catch(() => ({} as any));
  if (!res.ok) throw new Error((data as any)?.error || `Image error ${res.status}`);
  if (!(data as any)?.url) throw new Error('The image service did not return an image.');
  return data as { url: string; prompt: string };
}

function preloadImage(url: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let done = false;
    const cleanup = () => { img.onload = null; img.onerror = null; signal?.removeEventListener('abort', onAbort); };
    const finish = (err?: Error) => { if (done) return; done = true; cleanup(); err ? reject(err) : resolve(); };
    const onAbort = () => { img.src = ''; const e = new Error('Stopped.'); e.name = 'AbortError'; finish(e); };
    img.onload = () => finish();
    img.onerror = () => finish(new Error("The image couldn't be loaded. Try again."));
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    img.src = url.startsWith('/') ? `${DEFAULT_SETTINGS.apiBase.replace(/\/+$/, '')}${url}` : url;
  });
}

async function loadLocalState(): Promise<{ chats: ChatRecord[]; currentId: string | null }> {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  const raw = stored[STORAGE_KEY] as any;
  if (raw && Array.isArray(raw.chats) && raw.chats.length) {
    return { chats: raw.chats, currentId: raw.currentId || raw.chats[0].id };
  }
  const old = await chrome.storage.local.get('sba_chat_messages');
  const msgs = old['sba_chat_messages'];
  if (Array.isArray(msgs) && msgs.length) {
    const chat: ChatRecord = { id: uid(), title: titleFor(msgs), model: DEFAULT_SETTINGS.model, updatedAt: Date.now(), messages: msgs };
    return { chats: [chat], currentId: chat.id };
  }
  const chat = newChat();
  return { chats: [chat], currentId: chat.id };
}

async function saveLocalState(chats: ChatRecord[], currentId: string | null) {
  await chrome.storage.local.set({ [STORAGE_KEY]: { chats: chats.slice(0, 100), currentId } });
}

async function callChat(
  messages: ChatMessage[],
  model: string,
  onDelta: (delta: string) => void,
  signal?: AbortSignal
): Promise<string> {
  const base = DEFAULT_SETTINGS.apiBase.replace(/\/+$/, '');
  const url = `${base}/api/chat`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = await getAccessToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(url, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model,
      deviceId: await getDeviceId(),
      messages: messages.slice(-30).map((m) => ({ role: m.role, content: m.text }))
    })
  });

  if (!res.ok) {
    let err = `API error ${res.status}`;
    try {
      const data = await res.json();
      if (data?.error) err = data.error;
    } catch {
      const errText = await res.text().catch(() => '');
      if (errText) err = `${err}: ${errText.slice(0, 200)}`;
    }
    throw new Error(err);
  }

  const reader = res.body?.getReader();
  if (!reader) {
    const data = await res.json().catch(() => null);
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === 'string') {
      onDelta(content);
      return content.trim();
    }
    throw new Error('No response from model.');
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  const consume = (block: string) => {
    for (const line of block.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      try {
        const event = JSON.parse(raw);
        const delta = event?.choices?.[0]?.delta?.content;
        if (typeof delta === 'string') { text += delta; onDelta(delta); }
      } catch { /* ignore */ }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() || '';
    for (const part of parts) consume(part);
    if (done) break;
  }
  if (buffer) consume(buffer);
  return text.trim();
}

function Avatar({ role, name, picture }: { role: 'user' | 'assistant'; name?: string; picture?: string }) {
  if (role === 'assistant') return <div className="msg-avatar assistant"><span className="mark" /></div>;
  const initial = (name || 'Y').trim().charAt(0).toUpperCase() || 'Y';
  return (
    <div className="msg-avatar user" style={picture ? { backgroundImage: `url("${picture}")`, backgroundSize: 'cover', backgroundPosition: 'center', color: 'transparent' } : undefined}>
      {initial}
    </div>
  );
}

export function App() {
  const [chats, setChats] = useState<ChatRecord[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingChatId, setStreamingChatId] = useState<string | null>(null);
  const [busyLabel, setBusyLabel] = useState('Thinking…');
  const [error, setError] = useState<string | null>(null);
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState<string>('Local only');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState<string | null>(null);
  const extVersion = String((manifest as any).version || '0.0.0');

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const saveTimer = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const current = useMemo(() => chats.find((c) => c.id === currentId) || chats[0] || null, [chats, currentId]);
  const messages = current?.messages || [];

  useEffect(() => {
    loadLocalState().then(({ chats: c, currentId: id }) => { setChats(c); setCurrentId(id); }).catch(() => {
      const c = newChat(); setChats([c]); setCurrentId(c.id);
    });
    getProfile().then((p) => { setProfile(p); if (p) setSyncStatus('Signed in'); }).catch(() => {});
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      const p = session?.user ? {
        userId: session.user.id,
        name: (session.user.user_metadata?.full_name as string) || (session.user.user_metadata?.name as string) || session.user.email?.split('@')[0] || 'ShivanshAI user',
        email: session.user.email || '',
        picture: (session.user.user_metadata?.avatar_url as string) || (session.user.user_metadata?.picture as string) || ''
      } : null;
      setProfile(p);
      if (p) {
        setSyncStatus('Signed in');
        ensureProfile().catch(() => {});
        dbLoadChats().then((remote) => {
          if (remote.length) {
            setChats(remote);
            setCurrentId(remote[0].id);
            saveLocalState(remote, remote[0].id).catch(() => {});
            setSyncStatus('Synced');
          } else {
            setChats((prev) => { prev.forEach((c) => { dbSaveChat(c).catch(() => {}); }); return prev; });
            setSyncStatus('Synced');
          }
        }).catch(() => setSyncStatus('Sync failed'));
      } else {
        setSyncStatus('Local only');
      }
    });
    return () => { data.subscription.unsubscribe(); };
  }, []);

  useEffect(() => { saveLocalState(chats, currentId).catch(() => {}); }, [chats, currentId]);
  useEffect(() => { const el = scrollerRef.current; if (el) el.scrollTop = el.scrollHeight; }, [messages.length, busy, currentId, streamingText]);

  useEffect(() => {
    const currentVersion = String((manifest as any).version || '0.0.0');
    const check = async () => {
      try {
        const res = await fetch('https://shivanshai-beta.vercel.app/extension-version.json?ts=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        const latest = String(data?.version || '');
        if (latest && latest !== currentVersion) setUpdateAvailable(latest);
      } catch { /* ignore */ }
    };
    void check();
    const id = window.setInterval(check, 60 * 60 * 1000);
    return () => window.clearInterval(id);
  }, []);

  const chatSig = (list: ChatRecord[]) => list.map((c) => `${c.id}:${c.updatedAt || 0}:${(c.messages || []).length}:${(c.title || '').length}`).join('|');
  const lastRemoteSig = useRef('');

  const refreshFromRemote = async (force = false) => {
    if (!profile) return;
    try {
      const remote = await dbLoadChats();
      const remoteSig = chatSig(remote);
      if (!remote.length) {
        if (force) setSyncStatus('Synced');
        return;
      }
      if (!force && remoteSig === lastRemoteSig.current) return;
      // Don't clobber active local send.
      if (!force && busy) return;
      lastRemoteSig.current = remoteSig;
      setChats((prev) => {
        const localSig = chatSig(prev);
        if (!force && remoteSig === localSig) return prev;
        return remote;
      });
      setCurrentId((prev) => remote.find((c) => c.id === prev)?.id || remote[0].id);
      await saveLocalState(remote, remote.find((c) => c.id === currentId)?.id || remote[0].id);
      setSyncStatus('Synced');
    } catch {
      // keep local state
    }
  };

  // When background bridge sets the Supabase session, refresh profile/chats.
  useEffect(() => {
    const onChanged = (changes: { [key: string]: chrome.storage.StorageChange }, area: string) => {
      if (area !== 'local') return;
      if (!changes['sba_supabase_session']) return;
      getProfile().then((p) => {
        setProfile(p);
        if (p) {
          setSyncStatus('Signed in');
          ensureProfile().catch(() => {});
          dbLoadChats().then((remote) => {
            if (remote.length) {
              lastRemoteSig.current = chatSig(remote);
              setChats(remote);
              setCurrentId(remote[0].id);
              saveLocalState(remote, remote[0].id).catch(() => {});
            }
            setSyncStatus('Synced');
          }).catch(() => setSyncStatus('Sync failed'));
        } else {
          setSyncStatus('Local only');
        }
      }).catch(() => {});
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  // Two-way sync: poll remote chats so website edits appear in extension.
  useEffect(() => {
    if (!profile) return;
    void refreshFromRemote(true);
    const id = window.setInterval(() => { void refreshFromRemote(false); }, 5000);
    const onVis = () => { if (document.visibilityState === 'visible') void refreshFromRemote(false); };
    const onFocus = () => { void refreshFromRemote(false); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onFocus);
    };
  }, [profile?.userId, busy]);

  const persistChat = (chat: ChatRecord) => {
    if (!profile) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      dbSaveChat(chat).then(() => setSyncStatus('Synced')).catch(() => setSyncStatus('Sync failed'));
    }, 500);
  };

  const startNewChat = () => {
    const chat = newChat(current?.model || DEFAULT_SETTINGS.model);
    setChats((prev) => [chat, ...prev]);
    setCurrentId(chat.id);
    setError(null);
    setInput('');
    setSidebarOpen(false);
    if (profile) dbSaveChat(chat).catch(() => {});
    inputRef.current?.focus();
  };

  const openChat = (id: string) => { setCurrentId(id); setError(null); setSidebarOpen(false); };

  const removeChat = async (id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const next = chats.filter((c) => c.id !== id);
    const fallback = next[0] || newChat();
    const final = next.length ? next : [fallback];
    setChats(final);
    if (currentId === id) setCurrentId(final[0].id);
    if (profile) dbDeleteChat(id).catch(() => {});
  };

  const canSend = useMemo(() => input.trim().length > 0 && !busy && !!current, [input, busy, current]);

  const stopGenerating = () => {
    try { abortRef.current?.abort(); } catch {}
  };

  const finalizeAssistant = (chatId: string, baseMessages: ChatMessage[], text: string) => {
    const finalText = sanitizeIdentity(text).trim() || '(empty response)';
    const assistantMsg: ChatMessage = { id: uid(), role: 'assistant', text: finalText, ts: Date.now() };
    setChats((prev) => {
      const next = prev.map((c) => c.id === chatId ? { ...c, messages: [...baseMessages, assistantMsg], updatedAt: Date.now() } : c).sort((a, b) => b.updatedAt - a.updatedAt);
      const changed = next.find((c) => c.id === chatId);
      if (changed) persistChat(changed);
      return next;
    });
    setStreamingText('');
  };

  const send = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || busy || !current) return;
    setError(null);
    setNotice(null);
    setInput('');

    const userMsg: ChatMessage = { id: uid(), role: 'user', text, ts: Date.now() };
    const nextMessages = [...current.messages, userMsg];
    const updated: ChatRecord = { ...current, title: current.messages.length ? current.title : titleFor([userMsg]), updatedAt: Date.now(), messages: nextMessages };
    setChats((prev) => prev.map((c) => (c.id === current.id ? updated : c)).sort((a, b) => b.updatedAt - a.updatedAt));
    if (profile) dbSaveChat(updated).catch(() => {});

    const controller = new AbortController();
    abortRef.current = controller;
    setStreamingChatId(current.id);
    setBusy(true);
    setStreamingText('');

    if (looksLikeImageRequest(text)) {
      setBusyLabel('Creating image…');
      try {
        const result = await generateImage(text, imageSizeFor(text), controller.signal);
        const fullUrl = result.url.startsWith('/') ? `${DEFAULT_SETTINGS.apiBase.replace(/\/+$/, '')}${result.url}` : result.url;
        await preloadImage(fullUrl, controller.signal);
        const alt = text.replace(/[\[\]\n\r]/g, ' ').slice(0, 200).trim() || 'Generated image';
        finalizeAssistant(current.id, nextMessages, `![${alt}](${result.url})`);
      } catch (err) {
        if (controller.signal.aborted) {
          finalizeAssistant(current.id, nextMessages, 'Stopped.');
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          setError(msg);
          finalizeAssistant(current.id, nextMessages, `Sorry, I couldn't generate that image: ${msg}`);
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setStreamingChatId(null);
        setBusy(false);
        setBusyLabel('Thinking…');
        inputRef.current?.focus();
      }
      return;
    }

    setBusyLabel('Thinking…');
    let streamed = '';
    try {
      await callChat(nextMessages, current.model || DEFAULT_SETTINGS.model, (delta) => {
        streamed += delta;
        setStreamingText(sanitizeIdentity(streamed));
      }, controller.signal);
      finalizeAssistant(current.id, nextMessages, streamed);
    } catch (err) {
      if (controller.signal.aborted) {
        finalizeAssistant(current.id, nextMessages, streamed || 'Stopped.');
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        finalizeAssistant(current.id, nextMessages, streamed || `Sorry, something went wrong: ${msg}`);
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setStreamingChatId(null);
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); }
  };

  const copyText = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setNotice('Copied.'); window.setTimeout(() => setNotice(null), 1200); }
    catch { setNotice('Could not copy.'); }
  };

  const regenerate = async () => {
    if (busy || !current) return;
    const msgs = [...current.messages];
    // remove trailing assistant message if present
    while (msgs.length && msgs[msgs.length - 1].role === 'assistant') msgs.pop();
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;
    setError(null); setNotice(null);
    setChats((prev) => prev.map((c) => c.id === current.id ? { ...c, messages: msgs, updatedAt: Date.now() } : c));
    if (profile) {
      const updated = { ...current, messages: msgs, updatedAt: Date.now() };
      dbSaveChat(updated).catch(() => {});
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setStreamingChatId(current.id);
    setBusy(true);
    setStreamingText('');

    if (looksLikeImageRequest(lastUser.text)) {
      setBusyLabel('Creating image…');
      try {
        const result = await generateImage(lastUser.text, imageSizeFor(lastUser.text), controller.signal);
        const fullUrl = result.url.startsWith('/') ? `${DEFAULT_SETTINGS.apiBase.replace(/\/+$/, '')}${result.url}` : result.url;
        await preloadImage(fullUrl, controller.signal);
        const alt = lastUser.text.replace(/[\[\]\n\r]/g, ' ').slice(0, 200).trim() || 'Generated image';
        finalizeAssistant(current.id, msgs, `![${alt}](${result.url})`);
      } catch (err) {
        if (controller.signal.aborted) finalizeAssistant(current.id, msgs, 'Stopped.');
        else {
          const msg = err instanceof Error ? err.message : String(err);
          setError(msg);
          finalizeAssistant(current.id, msgs, `Sorry, I couldn't generate that image: ${msg}`);
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setStreamingChatId(null);
        setBusy(false);
        setBusyLabel('Thinking…');
        inputRef.current?.focus();
      }
      return;
    }

    setBusyLabel('Thinking…');
    let streamed = '';
    try {
      await callChat(msgs, current.model || DEFAULT_SETTINGS.model, (delta) => {
        streamed += delta;
        setStreamingText(sanitizeIdentity(streamed));
      }, controller.signal);
      finalizeAssistant(current.id, msgs, streamed);
    } catch (err) {
      if (controller.signal.aborted) finalizeAssistant(current.id, msgs, streamed || 'Stopped.');
      else {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        finalizeAssistant(current.id, msgs, streamed || `Sorry, something went wrong: ${msg}`);
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setStreamingChatId(null);
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  const onMessagesClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const copyBtn = target.closest('[data-copy-code]') as HTMLElement | null;
    if (copyBtn) {
      const code = copyBtn.getAttribute('data-copy-code') || '';
      await copyText(code);
      copyBtn.textContent = 'Copied';
      window.setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = 'Copy'; }, 1200);
      return;
    }
    const action = target.closest('[data-action]') as HTMLElement | null;
    if (!action) return;
    const kind = action.getAttribute('data-action');
    const msgId = action.getAttribute('data-msg-id');
    const msg = messages.find((m) => m.id === msgId);
    if (!msg) return;
    if (kind === 'copy') await copyText(msg.text);
    if (kind === 'regenerate') await regenerate();
  };


  const handleSignOut = async () => {
    await signOut().catch(() => {});
    setProfile(null);
    setSyncStatus('Local only');
    setAuthOpen(false);
  };

  const handleSyncAccount = async () => {
    if (!profile) {
      // Open website connect page; the content script will pass the website session to the extension.
      const url = 'https://shivanshai-beta.vercel.app/app.html?connectExtension=1';
      try { await chrome.tabs.create({ url }); } catch { window.open(url, '_blank'); }
      setNotice('Opened ShivanshAI website. Sign in there to connect the extension.');
      setSidebarOpen(false);
      return;
    }
    setNotice(null);
    setSyncStatus('Syncing...');
    try {
      await ensureProfile();
      const remote = await dbLoadChats();
      const remoteSig = chatSig(remote);
      const localSig = chatSig(chats);
      if (remote.length) {
        // If remote is newer/different, prefer remote; if local has chats not yet saved, push them.
        const localOnly = chats.filter((c) => !remote.some((r) => r.id === c.id));
        if (localOnly.length) {
          for (const c of localOnly) await dbSaveChat(c);
        }
        const merged = remote.length ? remote : chats;
        lastRemoteSig.current = chatSig(merged);
        setChats(merged);
        setCurrentId((prev) => merged.find((c) => c.id === prev)?.id || merged[0].id);
        await saveLocalState(merged, merged.find((c) => c.id === currentId)?.id || merged[0].id);
      } else {
        for (const c of chats) await dbSaveChat(c);
        lastRemoteSig.current = localSig;
      }
      setSyncStatus('Synced');
    } catch {
      setSyncStatus('Sync failed');
    }
  };

  return (
    <div className="app">
      <div className={`sidebar-backdrop ${sidebarOpen ? 'show' : ''}`} onClick={() => setSidebarOpen(false)} />
      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`} aria-label="Chat navigation">
        <div className="sidebar-top">
          <div className="sidebar-head">
            <div className="brand">
              <span className="brand-mark" aria-hidden="true" />
              <span className="brand-name">Shivansh<span>AI</span></span>
            </div>
            <button className="top-btn" onClick={() => setSidebarOpen(false)} aria-label="Close sidebar" title="Close sidebar">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>
            </button>
          </div>
          <button className="new-chat-btn" onClick={startNewChat}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M12 5v14M5 12h14"/></svg>
            <span>New chat</span>
          </button>
        </div>

        <nav className="chat-list" aria-label="Chat history">
          {chats.map((c) => (
            <button key={c.id} className={`chat-list-item ${c.id === current?.id ? 'active' : ''}`} onClick={() => openChat(c.id)}>
              <span className="chat-list-title">{c.title || 'New conversation'}</span>
              <span className="chat-delete" role="button" tabIndex={0} aria-label="Delete chat" title="Delete chat"
                onClick={(e) => void removeChat(c.id, e)}
                onKeyDown={(e) => { if (e.key === 'Enter') void removeChat(c.id); }}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M6 7h12l-1 13H7L6 7Zm3-3h6l1 3H8l1-3Z"/></svg>
              </span>
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <button className="sidebar-link" onClick={() => { setNotice('Browser Use is coming soon.'); setSidebarOpen(false); }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18Z"/></svg>
            <span>Browser Use</span>
            <span className="sidebar-badge">New</span>
          </button>

          <button className="user-profile" onClick={() => setAuthOpen((v) => !v)}>
            <span className="avatar" style={profile?.picture ? { backgroundImage: `url("${profile.picture}")`, backgroundSize: 'cover', backgroundPosition: 'center', color: 'transparent' } : undefined}>
              {(profile?.name || profile?.email || 'S').trim().charAt(0).toUpperCase()}
            </span>
            <span className="user-meta">
              <strong>{profile?.name || 'Connect account'}</strong>
              <small>{profile ? syncStatus : 'Sync chats with website'}</small>
            </span>
          </button>

          {authOpen && (
            profile ? (
              <div className="auth-card">
                <div className="auth-sub">{profile.email}</div>
                <div className="auth-sub muted">This extension is synced with your website account.</div>
                <div className="auth-actions">
                  <button className="auth-btn secondary" onClick={() => void handleSyncAccount()}>Sync now</button>
                  <button className="auth-btn" onClick={() => void handleSignOut()}>Sign out</button>
                </div>
              </div>
            ) : (
              <div className="auth-card">
                <div className="auth-title">Connect your account</div>
                <div className="auth-sub">Open the ShivanshAI website and sign in there. The website will connect this extension automatically.</div>
                <a className="auth-btn auth-link" href="https://shivanshai-beta.vercel.app/app.html?connectExtension=1" target="_blank" rel="noreferrer">Open website to connect</a>
                <div className="auth-sub muted">After installing the extension, reload the ShivanshAI website tab once.</div>
                <button className="auth-btn secondary" onClick={() => setAuthOpen(false)}>Close</button>
              </div>
            )
          )}
        </div>
      </aside>

      <header className="topbar">
        <div className="topbar-left">
          <button className="top-btn" onClick={() => setSidebarOpen(true)} aria-label="Open sidebar" title="Open sidebar">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
          </button>
          <div className="brand" aria-label="ShivanshAI">
            <span className="brand-mark" aria-hidden="true" />
            <span className="brand-name">Shivansh<span>AI</span></span>
          </div>
        </div>
        <div className="topbar-right">
          <button className="top-btn" onClick={startNewChat} title="New chat" aria-label="New chat">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14M5 12h14"/></svg>
          </button>
        </div>
      </header>

      {updateAvailable && (
        <div className="update-banner" role="status">
          <div className="update-banner-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M5 19h14"/></svg>
          </div>
          <div className="update-banner-copy">
            <strong>Update available</strong>
            <span>v{updateAvailable} is ready. Download, replace files in the same unpacked folder, then click Reload in chrome://extensions.</span>
          </div>
          <a className="update-banner-btn" href="https://shivanshai-beta.vercel.app/ShivanshAI-extension.zip" target="_blank" rel="noreferrer">Download</a>
        </div>
      )}

      <main className="chat" ref={scrollerRef}>
        {messages.length === 0 ? (
          <div className="empty">
            <div className="empty-mark" aria-hidden="true" />
            <h2>How can I help?</h2>
            <p>{profile ? 'Your chats sync with ShivanshAI.' : 'Sign in from the sidebar to sync chats.'}</p>
            <div className="suggestions">
              {['Explain quantum computing simply', 'Help me write a message', 'Give me ideas for a project', 'Summarize something for me'].map((s) => (
                <button key={s} className="suggestion" onClick={() => { setInput(s); inputRef.current?.focus(); }}>{s}</button>
              ))}
            </div>
          </div>
        ) : (
          <div className="messages" onClick={(e) => void onMessagesClick(e)}>
            {messages.map((m, idx) => {
              const isLastAssistant = m.role === 'assistant' && idx === messages.length - 1;
              return (
              <div key={m.id} className={`message ${m.role}`}>
                <Avatar role={m.role} name={profile?.name} picture={m.role === 'user' ? profile?.picture : undefined} />
                <div className="msg-body">
                  <div className="msg-name">{m.role === 'user' ? (profile?.name?.split(' ')[0] || 'You') : 'ShivanshAI'}</div>
                  <div className="msg-text" dangerouslySetInnerHTML={{ __html: m.role === 'user' ? formatInlineText(m.text) : formatText(m.text) }} />
                  {m.role === 'assistant' && !busy && (
                    <div className="msg-actions">
                      <button type="button" className="msg-action" data-action="copy" data-msg-id={m.id}>Copy</button>
                      {isLastAssistant && <button type="button" className="msg-action" data-action="regenerate" data-msg-id={m.id}>Regenerate</button>}
                    </div>
                  )}
                </div>
              </div>
            );})}
            {busy && streamingChatId === current?.id && (
              <div className="message assistant">
                <Avatar role="assistant" />
                <div className="msg-body">
                  <div className="msg-name">ShivanshAI</div>
                  <div className="msg-text">
                    {streamingText
                      ? <div dangerouslySetInnerHTML={{ __html: formatText(streamingText, true) }} />
                      : <div className="busy-label">{busyLabel}</div>}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {notice && <div className="notice-bar">{notice}</div>}
      {error && <div className="error-bar">{error}</div>}

      <footer className="composer-wrap">
        <div className="composer">
          <textarea ref={inputRef} className="composer-input" placeholder="Message ShivanshAI..." value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKeyDown} rows={1} />
          {busy ? (
            <button className="send-btn stop" onClick={stopGenerating} aria-label="Stop generating" title="Stop generating">
              <svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="7" y="7" width="10" height="10" rx="2" /></svg>
            </button>
          ) : (
            <button className="send-btn" onClick={() => void send()} disabled={!canSend} aria-label="Send">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5m0 0-6 6m6-6 6 6" /></svg>
            </button>
          )}
        </div>
        <div className="composer-note">ShivanshAI can make mistakes. Check important info. • v{extVersion}</div>
      </footer>
    </div>
  );
}
