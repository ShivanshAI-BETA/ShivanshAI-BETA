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

type AgentAction =
  | { type: 'open_url' | 'open_tab'; url: string }
  | { type: 'click'; selector: string }
  | { type: 'type'; selector: string; text: string; submit?: boolean }
  | { type: 'scroll'; direction?: 'down' | 'up' | 'top' | 'bottom'; amount?: number }
  | { type: 'extract'; selector?: string; limit?: number }
  | { type: 'wait'; ms?: number };

function parseAgentActions(text: string): AgentAction[] {
  const m = String(text || '').match(/```agent-actions\s*([\s\S]*?)```/i);
  if (!m) return [];
  try {
    const parsed = JSON.parse(m[1]);
    const actions = Array.isArray(parsed) ? parsed : parsed?.actions;
    if (!Array.isArray(actions)) return [];
    return actions.filter((a) => a && typeof a.type === 'string').slice(0, 8) as AgentAction[];
  } catch {
    return [];
  }
}

async function agentPageAction(action: any): Promise<any> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const ensureCursor = () => {
    const id = '__shivanshai_agent_cursor__';
    let root = document.getElementById(id) as HTMLDivElement | null;
    if (root) return root;
    root = document.createElement('div');
    root.id = id;
    root.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transition:transform 420ms cubic-bezier(.22,1,.36,1),opacity 180ms ease;opacity:0;transform:translate(-40px,-40px);';
    root.innerHTML = `
      <div style="position:relative;width:34px;height:34px;filter:drop-shadow(0 4px 10px rgba(0,0,0,.35));">
        <svg width="34" height="34" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="display:block;">
          <path d="M5.2 2.8 19.3 10.8c.9.5.8 1.9-.2 2.2l-5.5 1.9-2.3 5.8c-.4.9-1.7.9-2.1 0L2.8 5.1c-.4-1 .6-2 1.6-1.6Z" fill="#0f172a" stroke="#ffffff" stroke-width="1.4" stroke-linejoin="round"/>
          <path d="M7 5.1 15.8 10.1 11.2 11.8 9.2 16.9Z" fill="#8fd3ff"/>
        </svg>
        <div id="__shivanshai_agent_cursor_dot__" style="position:absolute;left:2px;top:2px;width:10px;height:10px;border-radius:999px;background:rgba(143,211,255,.45);transform:scale(0);opacity:0;transition:transform 220ms ease,opacity 220ms ease;"></div>
        <div id="__shivanshai_agent_cursor_label__" style="position:absolute;left:18px;top:16px;padding:3px 7px;border-radius:999px;background:rgba(15,23,42,.92);color:#e5f6ff;border:1px solid rgba(143,211,255,.35);font:600 10px/1.2 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;white-space:nowrap;box-shadow:0 6px 16px rgba(0,0,0,.28);">ShivanshAI</div>
      </div>`;
    (document.documentElement || document.body).appendChild(root);
    return root;
  };

  const moveCursor = async (x: number, y: number) => {
    const root = ensureCursor();
    root.style.opacity = '1';
    root.style.transform = `translate(${Math.max(0, x)}px, ${Math.max(0, y)}px)`;
    await sleep(430);
  };

  const clickPulse = async () => {
    const dot = document.getElementById('__shivanshai_agent_cursor_dot__') as HTMLDivElement | null;
    if (!dot) return;
    dot.style.opacity = '1';
    dot.style.transform = 'scale(2.4)';
    await sleep(140);
    dot.style.transform = 'scale(0)';
    dot.style.opacity = '0';
    await sleep(120);
  };

  const showLabel = (text: string) => {
    const label = document.getElementById('__shivanshai_agent_cursor_label__') as HTMLDivElement | null;
    if (label) label.textContent = text;
  };

  const visible = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const style = window.getComputedStyle(el as HTMLElement);
    return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };

  const findElement = (selector: string): HTMLElement | null => {
    if (!selector) return null;
    let el = document.querySelector(selector) as HTMLElement | null;
    if (el && visible(el)) return el;
    // try common fallbacks
    const all = Array.from(document.querySelectorAll(selector)) as HTMLElement[];
    el = all.find(visible) || all[0] || null;
    if (el) return el;
    // text-ish fallback for buttons/links when selector is plain text
    if (!/[#.\[\]:>]/.test(selector) && selector.length < 80) {
      const needle = selector.toLowerCase().trim();
      const candidates = Array.from(document.querySelectorAll('button,a,[role="button"],input[type="submit"],input[type="button"]')) as HTMLElement[];
      return candidates.find((n) => visible(n) && ((n.innerText || n.getAttribute('aria-label') || (n as HTMLInputElement).value || '').toLowerCase().trim().includes(needle))) || null;
    }
    return null;
  };

  const pointFor = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return { x: Math.min(window.innerWidth - 20, Math.max(8, r.left + Math.min(r.width / 2, r.width - 6))), y: Math.min(window.innerHeight - 20, Math.max(8, r.top + Math.min(r.height / 2, r.height - 6))) };
  };

  const bringIntoView = async (el: HTMLElement) => {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
    await sleep(350);
  };

  try {
    if (action.type === 'scroll') {
      const dir = action.direction || 'down';
      const amount = Math.max(100, Math.min(4000, Number(action.amount) || 800));
      showLabel('Scrolling');
      const x = Math.round(window.innerWidth * 0.72);
      const y = Math.round(window.innerHeight * 0.55);
      await moveCursor(x, y);
      if (dir === 'top') window.scrollTo({ top: 0, behavior: 'smooth' });
      else if (dir === 'bottom') window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
      else window.scrollBy({ top: dir === 'up' ? -amount : amount, behavior: 'smooth' });
      await sleep(350);
      return { ok: true, text: `Scrolled ${dir}` };
    }

    if (action.type === 'extract') {
      const limit = Math.max(1, Math.min(50, Number(action.limit) || 10));
      const selector = action.selector;
      const pick = (s: string) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 300);
      const data = selector
        ? Array.from(document.querySelectorAll(selector)).slice(0, limit).map((el) => ({ text: pick((el as HTMLElement).innerText || ''), href: (el as HTMLAnchorElement).href || '' }))
        : Array.from(document.querySelectorAll('h1,h2,h3,p,li,a')).slice(0, limit).map((el) => ({ tag: el.tagName.toLowerCase(), text: pick((el as HTMLElement).innerText || ''), href: (el as HTMLAnchorElement).href || '' }));
      return { ok: true, data };
    }

    if (action.type === 'click') {
      const el = findElement(String(action.selector || ''));
      if (!el) return { ok: false, error: `Element not found: ${action.selector}` };
      await bringIntoView(el);
      const p = pointFor(el);
      showLabel('Clicking');
      await moveCursor(p.x, p.y);
      await clickPulse();
      el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: p.x, clientY: p.y }));
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: p.x, clientY: p.y, button: 0 }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: p.x, clientY: p.y, button: 0 }));
      el.click();
      await sleep(120);
      return { ok: true, text: ((el.innerText || el.getAttribute('aria-label') || el.tagName) || '').trim().slice(0, 120) };
    }

    if (action.type === 'type') {
      const el = findElement(String(action.selector || '')) as HTMLInputElement | HTMLTextAreaElement | null;
      if (!el) return { ok: false, error: `Element not found: ${action.selector}` };
      await bringIntoView(el);
      const p = pointFor(el);
      showLabel('Typing');
      await moveCursor(p.x, p.y);
      await clickPulse();
      el.focus();
      el.click();
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, String(action.text || ''));
      else (el as any).value = String(action.text || '');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(120);
      if (action.submit) {
        const form = el.closest('form');
        if (form && (form as any).requestSubmit) (form as any).requestSubmit();
        else if (form) form.submit();
        else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      }
      return { ok: true, text: `Typed into ${action.selector}` };
    }

    return { ok: false, error: `Unsupported action: ${String(action.type || '')}` };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
}

async function runAgentActions(actions: AgentAction[]): Promise<string> {
  const lines: string[] = [];
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = tab?.id;
  let usedCursor = false;
  for (const action of actions) {
    try {
      if (action.type === 'open_url') {
        if (!action.url) throw new Error('Missing URL');
        if (tabId) await chrome.tabs.update(tabId, { url: action.url });
        else await chrome.tabs.create({ url: action.url });
        lines.push(`✅ open_url: ${action.url}`);
      } else if (action.type === 'open_tab') {
        if (!action.url) throw new Error('Missing URL');
        await chrome.tabs.create({ url: action.url });
        lines.push(`✅ open_tab: ${action.url}`);
      } else if (action.type === 'wait') {
        const ms = Math.max(0, Math.min(10000, Number(action.ms) || 500));
        await new Promise((r) => setTimeout(r, ms));
        lines.push(`✅ wait: ${ms}ms`);
      } else if (!tabId) {
        throw new Error('No active tab');
      } else {
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId },
          func: agentPageAction,
          args: [action]
        });
        const r: any = result;
        if (!r?.ok) throw new Error(r?.error || 'Action failed');
        if (action.type === 'click' || action.type === 'type' || action.type === 'scroll') usedCursor = true;
        if (action.type === 'extract') lines.push(`✅ extract: ${JSON.stringify(r.data).slice(0, 4000)}`);
        else lines.push(`✅ ${action.type}${r.text ? `: ${r.text}` : ''}`);
      }
    } catch (err) {
      lines.push(`❌ ${(action as any).type}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // Fade out the visual cursor after the action batch.
  if (usedCursor && tabId) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const root = document.getElementById('__shivanshai_agent_cursor__') as HTMLDivElement | null;
          const label = document.getElementById('__shivanshai_agent_cursor_label__') as HTMLDivElement | null;
          if (label) label.textContent = 'Done';
          if (root) {
            root.style.transition = 'transform 420ms cubic-bezier(.22,1,.36,1),opacity 500ms ease';
            root.style.opacity = '0';
            setTimeout(() => root.remove(), 600);
          }
        }
      });
    } catch { /* ignore */ }
  }
  return lines.length ? lines.join('\n') : 'No actions executed.';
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

type AgentMode = 'chat' | 'agent';

async function getActiveTabContext(): Promise<string> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://')) {
      return tab?.url ? `Active tab URL: ${tab.url}\nTitle: ${tab.title || ''}\n(Page content not accessible from this tab.)` : 'No accessible active tab.';
    }
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const pick = (s: string, n: number) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);
        const selection = pick(window.getSelection()?.toString() || '', 4000);
        const title = pick(document.title || '', 300);
        const url = location.href;
        const meta = pick((document.querySelector('meta[name="description"]') as HTMLMetaElement)?.content || '', 500);
        // collect visible text
        const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
        let text = '';
        while (walker.nextNode()) {
          const node = walker.currentNode as Text;
          const parent = node.parentElement;
          if (!parent) continue;
          const tag = parent.tagName.toLowerCase();
          if (['script','style','noscript','svg'].includes(tag)) continue;
          const style = window.getComputedStyle(parent);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const t = (node.textContent || '').replace(/\s+/g, ' ').trim();
          if (!t) continue;
          text += t + ' ';
          if (text.length > 18000) break;
        }
        const links = Array.from(document.querySelectorAll('a[href]'))
          .map((a) => {
            const el = a as HTMLAnchorElement;
            const label = pick(el.innerText || el.getAttribute('aria-label') || '', 120);
            const href = el.href;
            return label && href ? { label, href } : null;
          })
          .filter(Boolean)
          .filter((v, i, arr) => arr.findIndex((x: any) => x.href === (v as any).href) === i)
          .slice(0, 60);
        return { url, title, meta, selection, text: pick(text, 18000), links };
      }
    });
    const r: any = result || {};
    const lines = [
      `PAGE CONTEXT`,
      `URL: ${r.url || tab.url || ''}`,
      `Title: ${r.title || tab.title || ''}`,
      r.meta ? `Meta: ${r.meta}` : '',
      r.selection ? `Selected text: ${r.selection}` : '',
      r.text ? `Visible text:\n${r.text}` : '',
      Array.isArray(r.links) && r.links.length ? `Links:\n${r.links.map((l: any) => `- ${l.label} -> ${l.href}`).slice(0, 60).join('\n')}` : '',
    ].filter(Boolean);
    return lines.join('\n').slice(0, 26000);
  } catch (e) {
    return `PAGE CONTEXT unavailable: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function callChat(
  messages: ChatMessage[],
  model: string,
  onDelta: (delta: string) => void,
  signal?: AbortSignal,
  mode: AgentMode = 'chat',
  pageContext?: string
): Promise<string> {
  const base = DEFAULT_SETTINGS.apiBase.replace(/\/+$/, '');
  const url = `${base}/api/chat`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = await getAccessToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const agent = mode === 'agent';
  const trimmed = (agent ? messages.slice(-80) : messages.slice(-30)).map((m) => ({ role: m.role, content: m.text }));

  const res = await fetch(url, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model: agent ? 'ShivanshAI-Agent' : model,
      mode: agent ? 'agent' : 'chat',
      deviceId: await getDeviceId(),
      pageContext: agent ? (pageContext || '') : '',
      messages: trimmed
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
  const [agentMode, setAgentMode] = useState(false);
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

    if (!agentMode && looksLikeImageRequest(text)) {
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

    setBusyLabel(agentMode ? 'Reading page & thinking…' : 'Thinking…');
    let streamed = '';
    try {
      const pageContext = agentMode ? await getActiveTabContext() : undefined;
      if (agentMode) setBusyLabel('Agent thinking…');
      await callChat(nextMessages, current.model || DEFAULT_SETTINGS.model, (delta) => {
        streamed += delta;
        setStreamingText(sanitizeIdentity(streamed));
      }, controller.signal, agentMode ? 'agent' : 'chat', pageContext);

      const actions = agentMode ? parseAgentActions(streamed) : [];
      if (actions.length) {
        setBusyLabel(`Running ${actions.length} action${actions.length === 1 ? '' : 's'}…`);
        const results = await runAgentActions(actions);
        const final = sanitizeIdentity(streamed).trim() + `\n\n---\n**Action results**\n\`\`\`text\n${results}\n\`\`\``;
        finalizeAssistant(current.id, nextMessages, final);
      } else {
        finalizeAssistant(current.id, nextMessages, streamed);
      }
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
      setBusyLabel('Thinking…');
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
      const pageContext = agentMode ? await getActiveTabContext() : undefined;
      await callChat(msgs, current.model || DEFAULT_SETTINGS.model, (delta) => {
        streamed += delta;
        setStreamingText(sanitizeIdentity(streamed));
      }, controller.signal, agentMode ? 'agent' : 'chat', pageContext);
      const actions = agentMode ? parseAgentActions(streamed) : [];
      if (actions.length) {
        setBusyLabel(`Running ${actions.length} action${actions.length === 1 ? '' : 's'}…`);
        const results = await runAgentActions(actions);
        const final = sanitizeIdentity(streamed).trim() + `\n\n---\n**Action results**\n\`\`\`text\n${results}\n\`\`\``;
        finalizeAssistant(current.id, msgs, final);
      } else {
        finalizeAssistant(current.id, msgs, streamed);
      }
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
        <div className="agent-row">
          <button
            type="button"
            className={`agent-toggle ${agentMode ? 'on' : ''}`}
            onClick={() => setAgentMode((v) => !v)}
            aria-pressed={agentMode}
            title="Agent mode uses gpt-oss-120b and can read the current tab"
          >
            <span className="agent-dot" aria-hidden="true" />
            <span>Agent mode</span>
            <span className="agent-pill">{agentMode ? 'ON' : 'OFF'}</span>
          </button>
          <span className="agent-meta">{agentMode ? '120B · page context · actions' : 'Chat mode'}</span>
        </div>
        <div className="composer">
          <textarea ref={inputRef} className="composer-input" placeholder={agentMode ? 'Ask the agent to use this page...' : 'Message ShivanshAI...'} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKeyDown} rows={1} />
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
        <div className="composer-note">ShivanshAI can make mistakes. Check important info. • v{extVersion}{agentMode ? ' • Agent uses gpt-oss-120b' : ''}</div>
      </footer>
    </div>
  );
}
