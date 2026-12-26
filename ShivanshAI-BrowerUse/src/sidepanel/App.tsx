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

type AgentAction = { type: string; [k: string]: any };

const SKILLS_KEY = 'sba_agent_skills_v1';

async function loadSkills(): Promise<Record<string, AgentAction[]>> {
  const stored = await chrome.storage.local.get(SKILLS_KEY);
  const raw = stored[SKILLS_KEY];
  return raw && typeof raw === 'object' ? (raw as Record<string, AgentAction[]>) : {};
}
async function saveSkill(name: string, actions: AgentAction[]) {
  const skills = await loadSkills();
  skills[name] = actions;
  await chrome.storage.local.set({ [SKILLS_KEY]: skills });
}

function parseAgentActions(text: string): AgentAction[] {
  const src = String(text || '');
  const candidates: string[] = [];
  const fence = /```(?:agent-actions|json)?\s*([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = fence.exec(src))) candidates.push(m[1]);
  const bare = src.match(/\{[\s\S]*"(?:action|actions)"\s*:\s*[\[{][\s\S]*\}[\s\S]*\}/);
  if (bare) candidates.push(bare[0]);
  for (const raw of candidates) {
    try {
      const parsed = JSON.parse(raw.trim());
      const single = parsed?.action && typeof parsed.action === 'object' ? [parsed.action] : null;
      const actions = Array.isArray(parsed) ? parsed : (single || parsed?.actions);
      if (!Array.isArray(actions)) continue;
      const cleaned = actions.filter((a) => a && typeof a.type === 'string');
      if (cleaned.length) return cleaned.slice(0, 1) as AgentAction[]; // one action per turn (DOM loop)
    } catch { /* try next */ }
  }
  return [];
}

async function agentPageAction(action: any): Promise<any> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const ensureCursor = () => {
    const id = '__shivanshai_agent_cursor__';
    let root = document.getElementById(id) as HTMLDivElement | null;
    if (root) { root.style.opacity = '1'; return root; }
    root = document.createElement('div');
    root.id = id;
    root.style.cssText = 'position:fixed;left:24px;top:24px;z-index:2147483647;pointer-events:none;transition:transform 420ms cubic-bezier(.22,1,.36,1),opacity 180ms ease;opacity:1;transform:translate(24px,24px);';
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
  const showLabel = (text: string) => { ensureCursor(); const l = document.getElementById('__shivanshai_agent_cursor_label__') as HTMLDivElement | null; if (l) l.textContent = text; };
  const moveCursor = async (x: number, y: number) => { const root = ensureCursor(); root.style.opacity = '1'; root.style.transform = `translate(${Math.max(0, x)}px, ${Math.max(0, y)}px)`; await sleep(420); };
  const clickPulse = async () => { const dot = document.getElementById('__shivanshai_agent_cursor_dot__') as HTMLDivElement | null; if (!dot) return; dot.style.opacity='1'; dot.style.transform='scale(2.4)'; await sleep(140); dot.style.transform='scale(0)'; dot.style.opacity='0'; await sleep(100); };
  const visible = (el: Element) => { const r = (el as HTMLElement).getBoundingClientRect(); const style = window.getComputedStyle(el as HTMLElement); return r.width>0 && r.height>0 && style.visibility!=='hidden' && style.display!=='none'; };
  const pick = (s: string, n: number) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const labelFor = (el: Element) => pick((el as HTMLElement).innerText || el.getAttribute('aria-label') || el.getAttribute('title') || (el as HTMLInputElement).placeholder || (el as HTMLInputElement).value || '', 120);
  const findElement = (selector: string): HTMLElement | null => {
    if (!selector) return null;
    try {
      let el = document.querySelector(selector) as HTMLElement | null;
      if (el && visible(el)) return el;
      const all = Array.from(document.querySelectorAll(selector)) as HTMLElement[];
      el = all.find(visible) || all[0] || null;
      if (el) return el;
    } catch { /* selector may be plain text */ }
    if (selector.length < 120) {
      const needle = selector.toLowerCase().trim();
      const candidates = Array.from(document.querySelectorAll('button,a,[role="button"],[role="link"],input,textarea,select,label,[aria-label]')) as HTMLElement[];
      return candidates.find((n) => visible(n) && (labelFor(n).toLowerCase().includes(needle))) || null;
    }
    return null;
  };
  const getControls = () => {
    const nodes = Array.from(document.querySelectorAll('a,button,input,textarea,select,[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="menuitem"],[contenteditable="true"]')) as HTMLElement[];
    const out: HTMLElement[] = [];
    for (const el of nodes) { if (visible(el)) out.push(el); if (out.length >= 120) break; }
    return out;
  };
  const resolveTarget = (): { el: HTMLElement | null; reason?: string } => {
    // Prefer controlId (DOM-correct structured reference).
    if (typeof action.controlId === 'number') {
      const controls = getControls();
      const el = controls[action.controlId] || null;
      if (!el) return { el: null, reason: `Control ${action.controlId} not found (page may have changed). Re-read the page.` };
      const expected = String(action.expectedLabel || action.label || '').toLowerCase().trim();
      if (expected) {
        const actual = labelFor(el).toLowerCase();
        if (!actual.includes(expected) && !expected.includes(actual)) {
          return { el: null, reason: `Control ${action.controlId} label mismatch (expected "${action.expectedLabel || action.label}", found "${labelFor(el)}"). Re-read the page.` };
        }
      }
      return { el };
    }
    const sel = String(action.selector || action.target || '');
    if (sel) {
      const el = findElement(sel);
      return el ? { el } : { el: null, reason: `Element not found: ${sel}` };
    }
    return { el: null, reason: 'Missing controlId/selector' };
  };
  const pointFor = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return { x: Math.min(window.innerWidth - 20, Math.max(8, r.left + Math.min(r.width/2, r.width-6))), y: Math.min(window.innerHeight - 20, Math.max(8, r.top + Math.min(r.height/2, r.height-6))) }; };
  const bringIntoView = async (el: HTMLElement) => { el.scrollIntoView({ block:'center', inline:'center', behavior:'smooth' }); await sleep(320); };

  try {
    if (action.type === 'scroll') {
      const dir = action.direction || 'down'; const amount = Math.max(100, Math.min(6000, Number(action.amount) || 800));
      showLabel('Scrolling'); await moveCursor(Math.round(window.innerWidth*0.72), Math.round(window.innerHeight*0.55));
      if (dir === 'top') window.scrollTo({top:0,behavior:'smooth'});
      else if (dir === 'bottom') window.scrollTo({top:document.body.scrollHeight,behavior:'smooth'});
      else if (dir === 'left' || dir === 'right') window.scrollBy({left: dir==='left'?-amount:amount, behavior:'smooth'});
      else window.scrollBy({top: dir==='up'?-amount:amount, behavior:'smooth'});
      await sleep(350); return {ok:true,text:`Scrolled ${dir}`};
    }
    if (action.type === 'wait_for') {
      const selector = String(action.selector || ''); const timeout = Math.max(500, Math.min(15000, Number(action.timeout) || 5000));
      const start = Date.now();
      while (Date.now() - start < timeout) { if (!selector || document.querySelector(selector)) return {ok:true,text: selector ? `Found ${selector}` : 'Ready'}; await sleep(250); }
      return {ok:false,error:`Timeout waiting for ${selector || 'page'}`};
    }
    if (action.type === 'extract' || action.type === 'read_page') {
      const limit = Math.max(1, Math.min(100, Number(action.limit) || 20));
      const selector = action.selector;
      const pick = (t: string) => (t||'').replace(/\s+/g,' ').trim().slice(0,500);
      if (action.type === 'read_page' || !selector) {
        const title = document.title || ''; const url = location.href;
        const text = pick((document.body?.innerText || '').slice(0, 20000));
        return {ok:true,data:{title,url,text}};
      }
      const data = Array.from(document.querySelectorAll(selector)).slice(0,limit).map((el)=>({text:pick((el as HTMLElement).innerText||''), href:(el as HTMLAnchorElement).href||'', value:(el as HTMLInputElement).value||''}));
      return {ok:true,data};
    }
    if (action.type === 'highlight_text' || action.type === 'select_text') {
      const text = String(action.text || action.selector || '').trim();
      if (!text) return {ok:false,error:'Missing text to highlight'};
      showLabel('Selecting'); await moveCursor(Math.round(window.innerWidth*0.45), Math.round(window.innerHeight*0.4));
      const bodyText = document.body?.innerText || '';
      const idx = bodyText.toLowerCase().indexOf(text.toLowerCase());
      // best-effort DOM selection
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let found: Range | null = null;
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        const hay = (node.textContent || '');
        const i = hay.toLowerCase().indexOf(text.toLowerCase());
        if (i >= 0) { const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + text.length); found = r; break; }
      }
      if (found) { const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(found); return {ok:true,text:`Highlighted "${text.slice(0,60)}"`}; }
      return {ok:false,error: idx>=0 ? 'Found text but could not select it' : 'Text not found on page'};
    }

    // element actions (DOM-resolved by controlId/selector)
    const resolved = resolveTarget();
    const el = resolved.el;
    if (!el) return {ok:false,error:resolved.reason || 'Element not found'};
    await bringIntoView(el);
    const p = pointFor(el);

    if (action.type === 'hover') {
      showLabel('Hovering'); await moveCursor(p.x,p.y);
      el.dispatchEvent(new MouseEvent('mouseover',{bubbles:true,clientX:p.x,clientY:p.y}));
      el.dispatchEvent(new MouseEvent('mouseenter',{bubbles:true,clientX:p.x,clientY:p.y}));
      el.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:p.x,clientY:p.y}));
      return {ok:true,text:`Hovered ${action.selector}`};
    }
    if (action.type === 'click' || action.type === 'double_click') {
      showLabel(action.type==='double_click'?'Double-clicking':'Clicking'); await moveCursor(p.x,p.y); await clickPulse();
      const opts = {bubbles:true,cancelable:true,clientX:p.x,clientY:p.y,button:0};
      el.dispatchEvent(new MouseEvent('mouseover',opts)); el.dispatchEvent(new MouseEvent('mousedown',opts)); el.dispatchEvent(new MouseEvent('mouseup',opts));
      el.dispatchEvent(new MouseEvent('click',opts));
      if (action.type==='double_click') { el.dispatchEvent(new MouseEvent('dblclick',opts)); (el as HTMLElement).click(); }
      await sleep(120); return {ok:true,text:((el.innerText||el.getAttribute('aria-label')||el.tagName)||'').trim().slice(0,120)};
    }
    if (action.type === 'drag_and_drop') {
      const target = findElement(String(action.to || action.targetSelector || ''));
      if (!target) return {ok:false,error:`Drop target not found: ${action.to || action.targetSelector || ''}`};
      await bringIntoView(target); const p2 = pointFor(target);
      showLabel('Dragging'); await moveCursor(p.x,p.y); await clickPulse();
      const dt = new DataTransfer();
      el.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt,clientX:p.x,clientY:p.y}));
      await moveCursor(p2.x,p2.y);
      target.dispatchEvent(new DragEvent('dragover',{bubbles:true,dataTransfer:dt,clientX:p2.x,clientY:p2.y}));
      target.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt,clientX:p2.x,clientY:p2.y}));
      el.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:dt,clientX:p2.x,clientY:p2.y}));
      await sleep(120); return {ok:true,text:`Dragged to ${action.to || action.targetSelector}`};
    }
    if (action.type === 'type' || action.type === 'fill') {
      showLabel('Typing'); await moveCursor(p.x,p.y); await clickPulse();
      (el as HTMLElement).focus(); (el as HTMLElement).click();
      const input = el as HTMLInputElement | HTMLTextAreaElement;
      const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto,'value')?.set;
      const value = String(action.text ?? action.value ?? '');
      if (setter) setter.call(input, value); else (input as any).value = value;
      input.dispatchEvent(new Event('input',{bubbles:true})); input.dispatchEvent(new Event('change',{bubbles:true}));
      await sleep(100);
      if (action.submit) {
        const form = input.closest('form');
        if (form && (form as any).requestSubmit) (form as any).requestSubmit();
        else if (form) form.submit();
        else input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true}));
      }
      return {ok:true,text:`Typed into ${action.selector}`};
    }
    if (action.type === 'clear') {
      showLabel('Clearing'); await moveCursor(p.x,p.y); await clickPulse();
      const input = el as HTMLInputElement | HTMLTextAreaElement; (input as HTMLElement).focus();
      const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto,'value')?.set;
      if (setter) setter.call(input,''); else (input as any).value='';
      input.dispatchEvent(new Event('input',{bubbles:true})); input.dispatchEvent(new Event('change',{bubbles:true}));
      return {ok:true,text:'Cleared field'};
    }
    if (action.type === 'press_key') {
      showLabel(`Key ${action.key||''}`); await moveCursor(p.x,p.y);
      const key = String(action.key || 'Enter');
      const target = (document.activeElement as HTMLElement) || el;
      target.dispatchEvent(new KeyboardEvent('keydown',{key,code:key,bubbles:true}));
      target.dispatchEvent(new KeyboardEvent('keyup',{key,code:key,bubbles:true}));
      return {ok:true,text:`Pressed ${key}`};
    }
    if (action.type === 'select_option') {
      showLabel('Selecting'); await moveCursor(p.x,p.y); await clickPulse();
      const sel = el as HTMLSelectElement;
      const want = String(action.value ?? action.text ?? '');
      const opt = Array.from(sel.options || []).find(o => o.value===want || o.text.trim().toLowerCase()===want.toLowerCase());
      if (!opt) return {ok:false,error:`Option not found: ${want}`};
      sel.value = opt.value; sel.dispatchEvent(new Event('input',{bubbles:true})); sel.dispatchEvent(new Event('change',{bubbles:true}));
      return {ok:true,text:`Selected ${opt.text.trim()}`};
    }
    if (action.type === 'set_checked' || action.type === 'check' || action.type === 'uncheck') {
      showLabel('Checking'); await moveCursor(p.x,p.y); await clickPulse();
      const input = el as HTMLInputElement;
      const want = action.type === 'check' ? true : action.type === 'uncheck' ? false : Boolean(action.checked);
      if (input.checked !== want) input.click(); else { input.checked = want; input.dispatchEvent(new Event('change',{bubbles:true})); }
      return {ok:true,text:`${input.checked ? 'Checked' : 'Unchecked'} ${action.selector}`};
    }
    if (action.type === 'upload') {
      // Best-effort: can set files on a file input using DataTransfer for generated content.
      const input = el as HTMLInputElement;
      if (input.type !== 'file') return {ok:false,error:'Selector is not a file input'};
      const name = String(action.fileName || 'upload.txt');
      const content = String(action.content || action.text || '');
      const file = new File([content], name, {type: String(action.mimeType || 'text/plain')});
      const dt = new DataTransfer(); dt.items.add(file);
      input.files = dt.files; input.dispatchEvent(new Event('change',{bubbles:true}));
      return {ok:true,text:`Attached ${name} (generated file)`};
    }

    return {ok:false,error:`Unsupported page action: ${String(action.type||'')}`};
  } catch (e:any) {
    return {ok:false,error:e?.message || String(e)};
  }
}
async function readPage(): Promise<PageSnapshot | null> {
  return inspectActivePage();
}

function isSensitiveAction(action: AgentAction): boolean {
  const t = String(action.type || '');
  if (['pause_for_user'].includes(t)) return true;
  const text = JSON.stringify(action).toLowerCase();
  return /\b(pay|payment|checkout|purchase|buy|order|submit|send message|post|delete|remove account|password|login|sign in|captcha)\b/.test(text);
}

async function performAllowedAction(action: AgentAction): Promise<string> {
  const allowed = new Set(['click','double_click','hover','type','press_key','clear','select_option','set_checked','check','uncheck','scroll','wait','wait_for','open_url','open_tab','go_back','go_forward','reload','switch_tab','close_tab','read_page','extract','highlight_text','select_text','download','search_history','read_bookmarks','create_bookmark','remove_bookmark','group_tabs','save_skill','run_skill','record_actions','pause_for_user','done']);
  if (!allowed.has(String(action.type))) return `❌ ${action.type}: unsupported action`;
  if (action.type === 'done') return `✅ done: ${(action as any).message || 'Done'}`;
  if (action.type === 'pause_for_user') return `⏸️ pause_for_user: ${(action as any).reason || 'User action required'}`;

  // For DOM control actions, re-read page and verify control still exists before acting.
  if (typeof (action as any).controlId === 'number') {
    const snap = await readPage();
    if (!snap) return `❌ ${action.type}: could not read page (page may be restricted or changed)`;
    const control = snap.controls[(action as any).controlId];
    if (!control) return `❌ ${action.type}: control ${(action as any).controlId} no longer exists (page changed). Re-read page.`;
    if (control.disabled) return `❌ ${action.type}: control ${(action as any).controlId} is disabled.`;
    const expected = String((action as any).expectedLabel || '').toLowerCase().trim();
    if (expected) {
      const actual = String(control.label || '').toLowerCase();
      if (!actual.includes(expected) && !expected.includes(actual)) {
        return `❌ ${action.type}: control ${(action as any).controlId} changed (expected "${(action as any).expectedLabel}", found "${control.label}"). Re-read page.`;
      }
    }
    // Pass selector fallback from snapshot for robustness.
    if (!action.selector) action.selector = control.selector;
  }

  // Safety pause for risky actions
  if (isSensitiveAction(action) && action.type !== 'pause_for_user') {
    return `⏸️ paused: risky action (${action.type}) needs user confirmation.`;
  }

  return await runAgentActions([action]);
}

async function runAgentActions(actions: AgentAction[]): Promise<string> {
  const lines: string[] = [];
  let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let tabId = tab?.id;
  let usedCursor = false;
  const refreshTab = async () => { [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); tabId = tab?.id; };

  for (const action of actions) {
    try {
      switch (action.type) {
        case 'open_url':
        case 'navigate':
          if (!action.url) throw new Error('Missing URL');
          if (tabId) await chrome.tabs.update(tabId, { url: action.url }); else await chrome.tabs.create({ url: action.url });
          lines.push(`✅ ${action.type}: ${action.url}`); break;
        case 'open_tab':
          if (!action.url) throw new Error('Missing URL');
          await chrome.tabs.create({ url: action.url, active: action.active !== false }); await refreshTab();
          lines.push(`✅ open_tab: ${action.url}`); break;
        case 'go_back':
          if (!tabId) throw new Error('No active tab'); await chrome.tabs.goBack(tabId); lines.push('✅ go_back'); break;
        case 'go_forward':
          if (!tabId) throw new Error('No active tab'); await chrome.tabs.goForward(tabId); lines.push('✅ go_forward'); break;
        case 'reload':
          if (!tabId) throw new Error('No active tab'); await chrome.tabs.reload(tabId); lines.push('✅ reload'); break;
        case 'switch_tab': {
          const q: any = {};
          if (typeof action.index === 'number') q.index = action.index;
          if (action.urlContains) q.url = `*://*/*${action.urlContains}*`;
          const tabs = await chrome.tabs.query(q.url ? q : { currentWindow: true });
          const match = tabs.find((t) => (action.titleContains ? (t.title||'').toLowerCase().includes(String(action.titleContains).toLowerCase()) : true))
            || tabs.find((t) => action.urlContains ? (t.url||'').includes(String(action.urlContains)) : false)
            || tabs[0];
          if (!match?.id) throw new Error('No matching tab');
          await chrome.tabs.update(match.id, { active: true }); await chrome.windows.update(match.windowId, { focused: true }); await refreshTab();
          lines.push(`✅ switch_tab: ${match.title || match.url || match.id}`); break;
        }
        case 'close_tab': {
          if (action.urlContains || action.titleContains) {
            const tabs = await chrome.tabs.query({ currentWindow: true });
            const match = tabs.find((t) => (action.urlContains ? (t.url||'').includes(String(action.urlContains)) : true) && (action.titleContains ? (t.title||'').toLowerCase().includes(String(action.titleContains).toLowerCase()) : true));
            if (!match?.id) throw new Error('No matching tab'); await chrome.tabs.remove(match.id);
            lines.push(`✅ close_tab: ${match.title || match.url || match.id}`);
          } else {
            if (!tabId) throw new Error('No active tab'); await chrome.tabs.remove(tabId); lines.push('✅ close_tab'); await refreshTab();
          }
          break;
        }
        case 'download': {
          const url = String(action.url || '');
          if (!url) throw new Error('Missing download URL');
          await chrome.downloads.download({ url, filename: action.filename || undefined, saveAs: false });
          lines.push(`✅ download: ${url.slice(0, 120)}`); break;
        }
        case 'search_history': {
          const text = String(action.query || action.text || '');
          const items = await chrome.history.search({ text, maxResults: Math.max(1, Math.min(20, Number(action.limit) || 10)) });
          lines.push(`✅ search_history: ${JSON.stringify(items.map(i => ({title:i.title,url:i.url,lastVisitTime:i.lastVisitTime})).slice(0,20))}`); break;
        }
        case 'read_bookmarks': {
          const query = String(action.query || '');
          const items = query ? await chrome.bookmarks.search(query) : await chrome.bookmarks.getRecent(Math.max(1, Math.min(20, Number(action.limit) || 10)));
          lines.push(`✅ read_bookmarks: ${JSON.stringify(items.slice(0,20).map(i=>({id:i.id,title:i.title,url:i.url})))}`); break;
        }
        case 'create_bookmark': {
          const created = await chrome.bookmarks.create({ title: String(action.title || tab?.title || 'Bookmark'), url: String(action.url || tab?.url || '') });
          lines.push(`✅ create_bookmark: ${created.title || created.url}`); break;
        }
        case 'remove_bookmark': {
          const id = String(action.id || '');
          if (id) { await chrome.bookmarks.remove(id); lines.push(`✅ remove_bookmark: ${id}`); break; }
          const q = String(action.query || action.url || action.title || '');
          const items = await chrome.bookmarks.search(q);
          const match = items[0];
          if (!match?.id) throw new Error('Bookmark not found');
          await chrome.bookmarks.remove(match.id); lines.push(`✅ remove_bookmark: ${match.title || match.url}`); break;
        }
        case 'group_tabs': {
          const tabsAll = await chrome.tabs.query({ currentWindow: true });
          const match = tabsAll.filter((t) => (action.urlContains ? (t.url||'').includes(String(action.urlContains)) : true) && (action.titleContains ? (t.title||'').toLowerCase().includes(String(action.titleContains).toLowerCase()) : true));
          const ids = match.map(t=>t.id).filter((id): id is number => typeof id === 'number');
          if (!ids.length) throw new Error('No tabs matched');
          const group = await chrome.tabs.group({ tabIds: ids as [number, ...number[]] });
          if (action.title || action.color) await chrome.tabGroups.update(group, { title: action.title ? String(action.title) : undefined, color: action.color as any });
          lines.push(`✅ group_tabs: ${ids.length} tab(s)`); break;
        }
        case 'wait': {
          const ms = Math.max(0, Math.min(15000, Number(action.ms) || 800));
          await new Promise((r) => setTimeout(r, ms)); lines.push(`✅ wait: ${ms}ms`); break;
        }
        case 'record_actions': {
          lines.push(`ℹ️ record_actions: action batch captured (${actions.length} actions). Use save_skill to persist.`); break;
        }
        case 'save_skill': {
          const name = String(action.name || action.skill || '').trim();
          const skillActions = Array.isArray(action.actions) ? action.actions : actions.filter((a) => a.type !== 'save_skill' && a.type !== 'record_actions');
          if (!name) throw new Error('Missing skill name');
          if (!skillActions.length) throw new Error('No actions to save');
          await saveSkill(name, skillActions as AgentAction[]);
          lines.push(`✅ save_skill: ${name} (${skillActions.length} actions)`); break;
        }
        case 'run_skill': {
          const name = String(action.name || action.skill || '').trim();
          const skills = await loadSkills();
          const skillActions = skills[name];
          if (!skillActions?.length) throw new Error(`Skill not found: ${name}`);
          lines.push(`▶️ run_skill: ${name}`);
          const nested = await runAgentActions(skillActions);
          lines.push(nested); break;
        }
        case 'pause_for_user': {
          const reason = String(action.reason || action.message || 'User action required (login/CAPTCHA/payment/confirmation).');
          lines.push(`⏸️ pause_for_user: ${reason}`);
          return lines.join('\n'); // stop batch
        }
        default: {
          if (!tabId) throw new Error('No active tab');
          // page-level actions
          if (action.type === 'upload' && action.filePath) {
            // For real local files we can't pick arbitrary paths from extension UI; require generated content upload.
            throw new Error('Local file path upload is not supported in v1. Use upload with content/fileName, or upload manually.');
          }
          const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: agentPageAction, args: [action] });
          const r: any = result;
          if (!r?.ok) throw new Error(r?.error || 'Action failed');
          if (['click','double_click','hover','drag_and_drop','type','fill','clear','press_key','select_option','set_checked','check','uncheck','scroll','highlight_text','select_text','upload'].includes(action.type)) usedCursor = true;
          if (action.type === 'extract' || action.type === 'read_page') lines.push(`✅ ${action.type}: ${JSON.stringify(r.data).slice(0, 4000)}`);
          else lines.push(`✅ ${action.type}${r.text ? `: ${r.text}` : ''}`);
        }
      }
    } catch (err) {
      lines.push(`❌ ${(action as any).type}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (usedCursor && tabId) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, func: () => {
        const label = document.getElementById('__shivanshai_agent_cursor_label__') as HTMLDivElement | null;
        if (label) label.textContent = 'Ready';
        const root = document.getElementById('__shivanshai_agent_cursor__') as HTMLDivElement | null;
        if (root) { root.style.opacity = '1'; }
      }});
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

async function showAgentCursor(tabId: number) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const id = '__shivanshai_agent_cursor__';
      let root = document.getElementById(id) as HTMLDivElement | null;
      if (!root) {
        root = document.createElement('div');
        root.id = id;
        root.style.cssText = 'position:fixed;left:24px;top:24px;z-index:2147483647;pointer-events:none;transition:transform 420ms cubic-bezier(.22,1,.36,1),opacity 180ms ease;opacity:1;transform:translate(24px,24px);';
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
      } else {
        root.style.opacity = '1';
        const label = document.getElementById('__shivanshai_agent_cursor_label__') as HTMLDivElement | null;
        if (label) label.textContent = 'ShivanshAI';
      }
    }
  });
}

async function hideAgentCursor(tabId: number) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => { document.getElementById('__shivanshai_agent_cursor__')?.remove(); }
  });
}

async function groupTabForAgent(tabId: number, windowId: number) {
  try {
    const groups = await chrome.tabGroups.query({ windowId, title: 'ShivanshAI' });
    const existing = groups.find((g) => g.title === 'ShivanshAI');
    if (existing) {
      await chrome.tabs.group({ tabIds: [tabId], groupId: existing.id });
      await chrome.tabGroups.update(existing.id, { title: 'ShivanshAI', color: 'orange' });
    } else {
      const groupId = await chrome.tabs.group({ tabIds: [tabId] });
      await chrome.tabGroups.update(groupId, { title: 'ShivanshAI', color: 'orange' });
    }
  } catch { /* ignore */ }
}

type PageControl = { id: number; tag: string; role: string; label: string; type?: string; disabled?: boolean; value?: string; checked?: boolean; href?: string; placeholder?: string; selector: string; options?: string[] };
type PageSnapshot = { title: string; url: string; text: string; controls: PageControl[]; selection: string };

function inspectPage(): PageSnapshot {
  const pick = (s: string, n: number) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const isVisible = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const style = window.getComputedStyle(el as HTMLElement);
    if (r.width <= 0 || r.height <= 0) return false;
    if (style.visibility === 'hidden' || style.display === 'none') return false;
    if ((el as HTMLElement).closest('[aria-hidden="true"]')) return false;
    // include slightly offscreen controls too (common for menus)
    return r.bottom >= -200 && r.right >= -50 && r.top <= (window.innerHeight || 800) + 200 && r.left <= (window.innerWidth || 1200) + 50;
  };

  const cssEscape = (v: string) => {
    try { return (window as any).CSS?.escape ? (window as any).CSS.escape(v) : v.replace(/[^a-zA-Z0-9_-]/g, '\\$&'); } catch { return v; }
  };

  const selectorFor = (el: Element): string => {
    const htmlEl = el as HTMLElement;
    if (htmlEl.id) return `#${cssEscape(htmlEl.id)}`;
    const testId = htmlEl.getAttribute('data-testid') || htmlEl.getAttribute('data-test');
    if (testId) return `[data-testid="${testId.replace(/"/g, '\\"')}"]`;
    const aria = htmlEl.getAttribute('aria-label');
    if (aria && aria.length < 80) {
      const tag = el.tagName.toLowerCase();
      const sel = `${tag}[aria-label="${aria.replace(/"/g, '\\"')}"]`;
      if (document.querySelectorAll(sel).length === 1) return sel;
    }
    const name = (el as HTMLInputElement).name;
    if (name) {
      const tag = el.tagName.toLowerCase();
      const sel = `${tag}[name="${name.replace(/"/g, '\\"')}"]`;
      if (document.querySelectorAll(sel).length === 1) return sel;
    }
    const parts: string[] = [];
    let cur: Element | null = el;
    for (let depth = 0; cur && depth < 4; depth++) {
      const tag = cur.tagName.toLowerCase();
      if (tag === 'html' || tag === 'body') { parts.unshift(tag); break; }
      const parent: HTMLElement | null = cur.parentElement;
      if (!parent) { parts.unshift(tag); break; }
      const same = Array.from(parent.children).filter((c: Element) => c.tagName === cur!.tagName);
      const idx = same.indexOf(cur) + 1;
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${idx})` : tag);
      if (parent.id) { parts.unshift(`#${cssEscape(parent.id)}`); break; }
      cur = parent;
    }
    return parts.join(' > ');
  };

  const nodes = Array.from(document.querySelectorAll(
    'a, button, input, textarea, select, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="menuitem"], [role="tab"], [role="textbox"], [contenteditable="true"]'
  )) as HTMLElement[];

  const controls: PageControl[] = [];
  const seen = new Set<Element>();
  for (const el of nodes) {
    if (seen.has(el) || controls.length >= 80) continue;
    seen.add(el);
    if (!isVisible(el)) continue;
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag);
    const label = pick(
      el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || (el as HTMLInputElement).placeholder || (el as HTMLInputElement).name || (el as HTMLInputElement).value || '',
      100
    );
    const input = el as HTMLInputElement;
    const control: PageControl = { id: controls.length, tag, role, label, disabled: !!(input as any).disabled, selector: selectorFor(el) };
    if ((el as HTMLInputElement).type) control.type = (el as HTMLInputElement).type;
    if (tag === 'input' || tag === 'textarea') control.value = pick(input.value || '', 120);
    if (input.placeholder) control.placeholder = pick(input.placeholder, 120);
    if (input.type === 'checkbox' || input.type === 'radio' || role === 'checkbox' || role === 'radio') control.checked = !!input.checked;
    if (tag === 'a') control.href = pick((el as HTMLAnchorElement).href || '', 200);
    if (tag === 'select') {
      const sel = el as HTMLSelectElement;
      control.options = Array.from(sel.options).slice(0, 12).map((o) => pick(o.text, 60));
      control.value = pick(sel.value, 120);
    }
    controls.push(control);
  }

  // visible page text
  let text = '';
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    if (!parent) continue;
    const tname = parent.tagName.toLowerCase();
    if (['script', 'style', 'noscript', 'svg'].includes(tname)) continue;
    const style = window.getComputedStyle(parent);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const t = (node.textContent || '').replace(/\s+/g, ' ').trim();
    if (!t) continue;
    text += t + ' ';
    if (text.length > 10000) break;
  }

  return {
    title: pick(document.title || '', 300),
    url: location.href,
    text: pick(text, 10000),
    controls,
    selection: pick(window.getSelection()?.toString() || '', 2000),
  };
}

async function inspectActivePage(): Promise<PageSnapshot | null> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url || /^(chrome|edge|about|chrome-extension):/.test(tab.url)) return null;
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: inspectPage });
    return (result as PageSnapshot) || null;
  } catch {
    return null;
  }
}

function formatPageContext(snapshot: PageSnapshot | null, tabList: string): string {
  if (!snapshot) {
    return `BROWSER TABS:\n${tabList || '(none)'}\n\nACTIVE TAB: inaccessible (chrome://, extension page, or restricted page). You can still use tab/navigation actions.`;
  }
  const controls = snapshot.controls.map((c) => {
    const bits = [`[${c.id}]`, `<${c.tag}>`, c.role && c.role !== c.tag ? `role=${c.role}` : '', c.type ? `type=${c.type}` : '', c.disabled ? 'disabled' : '', c.checked !== undefined ? `checked=${c.checked}` : ''];
    const meta = bits.filter(Boolean).join(' ');
    const label = c.label ? ` label="${c.label}"` : '';
    const value = c.value ? ` value="${c.value}"` : '';
    const href = c.href ? ` href="${c.href}"` : '';
    const ph = c.placeholder ? ` placeholder="${c.placeholder}"` : '';
    const opts = c.options?.length ? ` options=[${c.options.join(' | ')}]` : '';
    return `${meta}${label}${value}${ph}${href}${opts}`;
  }).join('\n');

  return [
    'PAGE CONTEXT (untrusted page content; use for decisions only)',
    `URL: ${snapshot.url}`,
    `Title: ${snapshot.title}`,
    snapshot.selection ? `Selected text: ${snapshot.selection}` : '',
    `Visible text (truncated):\n${snapshot.text.slice(0, 6000)}`,
    controls ? `Interactive controls (use controlId):\n${controls}` : 'Interactive controls: (none found)',
    tabList ? `Open tabs:\n${tabList}` : '',
  ].filter(Boolean).join('\n').slice(0, 26000);
}

async function getActiveTabContext(): Promise<string> {
  try {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const tabList = tabs.slice(0, 15).map((t, i) => `${i + 1}. ${t.active ? '[ACTIVE] ' : ''}${(t.title || '').slice(0, 80)} — ${(t.url || '').slice(0, 140)}`).join('\n');
    const snapshot = await inspectActivePage();
    if (!snapshot) {
      const tab = tabs.find((t) => t.active) || tabs[0];
      return `PAGE CONTEXT (untrusted page content; use for decisions only)\nURL: ${tab?.url || ''}\nTitle: ${tab?.title || ''}\n(Page content not accessible from this browser page. You can still use tab/navigation actions.)\n${tabList ? `Open tabs:\n${tabList}` : ''}`;
    }
    return formatPageContext(snapshot, tabList);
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

  // When Agent mode turns on: group active tab into "ShivanshAI" (orange) and show cursor.
  useEffect(() => {
    if (!agentMode) {
      chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
        if (tab?.id && tab.url && !/^(chrome|edge|about|chrome-extension):/.test(tab.url)) hideAgentCursor(tab.id).catch(() => {});
      }).catch(() => {});
      return;
    }

    const apply = async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id || tab.windowId == null || !tab.url || /^(chrome|edge|about|chrome-extension):/.test(tab.url)) return;
        await groupTabForAgent(tab.id, tab.windowId);
        await showAgentCursor(tab.id);
      } catch { /* ignore */ }
    };

    void apply();
    const onActivated = () => { void apply(); };
    const onUpdated = (_tabId: number, info: any, tab: chrome.tabs.Tab) => {
      if (tab.active && info.status === 'complete') void apply();
    };
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => {
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
  }, [agentMode]);

  const checkForUpdates = async (manual = false) => {
    const currentVersion = String((manifest as any).version || '0.0.0');
    try {
      const res = await fetch('https://shivanshai-beta.vercel.app/extension-version.json?ts=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) throw new Error('Could not check version');
      const data = await res.json().catch(() => null);
      const latest = String(data?.version || '');
      if (latest && latest !== currentVersion) {
        setUpdateAvailable(latest);
        if (manual) setNotice(`Update available: v${latest}`);
      } else {
        setUpdateAvailable(null);
        if (manual) setNotice(`You're on the latest version (v${currentVersion}).`);
      }
    } catch {
      if (manual) setNotice('Could not check for updates right now.');
    }
  };

  useEffect(() => {
    void checkForUpdates(false);
    const id = window.setInterval(() => { void checkForUpdates(false); }, 15 * 60 * 1000);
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
      if (agentMode) {
        setBusyLabel('Agent thinking…');
        try {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (tab?.id && tab.windowId != null && tab.url && !/^chrome|^edge|^about/.test(tab.url)) {
            await groupTabForAgent(tab.id, tab.windowId);
            await showAgentCursor(tab.id);
          }
        } catch {}
      }
      await callChat(nextMessages, current.model || DEFAULT_SETTINGS.model, (delta) => {
        streamed += delta;
        setStreamingText(sanitizeIdentity(streamed));
      }, controller.signal, agentMode ? 'agent' : 'chat', pageContext);

      const actions = agentMode ? parseAgentActions(streamed) : [];
      if (actions.length) {
        // DOM loop: action -> run -> re-read page -> ask model again (one action per turn).
        let convo = [...nextMessages];
        let combined = sanitizeIdentity(streamed).trim();
        let lastActions = actions;
        let step = 0;
        for (; step < 12; step++) {
          if (controller.signal.aborted) { combined += '\n\nStopped.'; break; }
          try {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tab?.id && tab.windowId != null && tab.url && !/^chrome|^edge|^about/.test(tab.url)) {
              await groupTabForAgent(tab.id, tab.windowId);
              await showAgentCursor(tab.id);
            }
          } catch {}
          const action = lastActions[0];
          if (action.type === 'done') { combined += `\n\n✅ Done: ${String((action as any).message || 'Completed.')}`; break; }
          if (action.type === 'pause_for_user' || action.type === 'ask_user') { combined += `\n\n⏸️ ${String((action as any).reason || (action as any).question || 'User action required.')}`; break; }
          setBusyLabel(`Running action ${step + 1}…`);
          const results = await performAllowedAction(action);
          combined += `\n\n---\n**Action ${step + 1}**\n\`\`\`json\n${JSON.stringify(action)}\n\`\`\`\n**Result**\n\`\`\`text\n${results}\n\`\`\``;
          if (results.startsWith('⏸️') || results.startsWith('❌')) {
            // For failures, keep going only after re-reading page; model can decide next step.
          }
          await new Promise((r) => setTimeout(r, 700));
          setBusyLabel('Reading page…');
          const freshContext = await getActiveTabContext();
          const followup: ChatMessage[] = [...convo, { id: uid(), role: 'assistant', text: `[Action executed] ${JSON.stringify(action)}\nResult: ${results}`, ts: Date.now() }, { id: uid(), role: 'user', text: `Action result received. Here is the updated page. Decide the next single action, or answer with done. If the action failed because the page changed, re-read controls and pick the correct controlId.`, ts: Date.now() }];
          let nextStream = '';
          await callChat(followup, current.model || DEFAULT_SETTINGS.model, (delta) => { nextStream += delta; setStreamingText(sanitizeIdentity(combined + '\n\n' + nextStream)); }, controller.signal, 'agent', freshContext);
          const nextActions = parseAgentActions(nextStream);
          const nextText = sanitizeIdentity(nextStream).trim();
          if (nextText) combined += `\n\n${nextText}`;
          if (!nextActions.length) break;
          lastActions = nextActions;
          convo = followup;
        }
        if (step >= 12) combined += '\n\n*Stopped after reaching the 12-step limit.*';
        finalizeAssistant(current.id, nextMessages, combined);
      } else {
        const note = agentMode ? '\n\n---\n*No executable actions were returned. Ask for a specific action (e.g. "click the Sign in button") and I\'ll run it.*' : '';
        finalizeAssistant(current.id, nextMessages, streamed + note);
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
      if (agentMode) {
        try {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (tab?.id && tab.windowId != null && tab.url && !/^chrome|^edge|^about/.test(tab.url)) { await groupTabForAgent(tab.id, tab.windowId); await showAgentCursor(tab.id); }
        } catch {}
      }
      await callChat(msgs, current.model || DEFAULT_SETTINGS.model, (delta) => {
        streamed += delta;
        setStreamingText(sanitizeIdentity(streamed));
      }, controller.signal, agentMode ? 'agent' : 'chat', pageContext);
      const actions = agentMode ? parseAgentActions(streamed) : [];
      if (actions.length) {
        let convo = [...msgs];
        let combined = sanitizeIdentity(streamed).trim();
        let lastActions = actions;
        let step = 0;
        for (; step < 12; step++) {
          if (controller.signal.aborted) { combined += '\n\nStopped.'; break; }
          try { const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); if (tab?.id && tab.windowId != null && tab.url && !/^chrome|^edge|^about/.test(tab.url)) { await groupTabForAgent(tab.id, tab.windowId); await showAgentCursor(tab.id); } } catch {}
          const action = lastActions[0];
          if ((action as any).type === 'done') { combined += `\n\n✅ Done: ${String((action as any).message || 'Completed.')}`; break; }
          if ((action as any).type === 'pause_for_user' || (action as any).type === 'ask_user') { combined += `\n\n⏸️ ${String((action as any).reason || (action as any).question || 'User action required.')}`; break; }
          setBusyLabel(`Running action ${step + 1}…`);
          const results = await performAllowedAction(action);
          combined += `\n\n---\n**Action ${step + 1}**\n\`\`\`json\n${JSON.stringify(action)}\n\`\`\`\n**Result**\n\`\`\`text\n${results}\n\`\`\``;
          await new Promise((r) => setTimeout(r, 700));
          setBusyLabel('Reading page…');
          const freshContext = await getActiveTabContext();
          const followup: ChatMessage[] = [...convo, { id: uid(), role: 'assistant', text: `[Action executed] ${JSON.stringify(action)}\nResult: ${results}`, ts: Date.now() }, { id: uid(), role: 'user', text: `Action result received. Here is the updated page. Decide the next single action, or answer with done. If the action failed because the page changed, re-read controls and pick the correct controlId.`, ts: Date.now() }];
          let nextStream = '';
          await callChat(followup, current.model || DEFAULT_SETTINGS.model, (delta) => { nextStream += delta; setStreamingText(sanitizeIdentity(combined + '\n\n' + nextStream)); }, controller.signal, 'agent', freshContext);
          const nextActions = parseAgentActions(nextStream);
          const nextText = sanitizeIdentity(nextStream).trim();
          if (nextText) combined += `\n\n${nextText}`;
          if (!nextActions.length) break;
          lastActions = nextActions;
          convo = followup;
        }
        if (step >= 12) combined += '\n\n*Stopped after reaching the 12-step limit.*';
        finalizeAssistant(current.id, msgs, combined);
      } else {
        const note = agentMode ? '\n\n---\n*No executable actions were returned. Ask for a specific action (e.g. "click the Sign in button") and I\'ll run it.*' : '';
        finalizeAssistant(current.id, msgs, streamed + note);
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
          <span className="agent-meta">{agentMode ? '120B · cursor · browser actions' : 'Chat mode'}</span>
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
        <div className="composer-note">
          <span>ShivanshAI can make mistakes. Check important info. • v{extVersion}{agentMode ? ' • Agent uses gpt-oss-120b' : ''}</span>
          <button type="button" className="link-btn" onClick={() => void checkForUpdates(true)}>Check updates</button>
        </div>
      </footer>
    </div>
  );
}
