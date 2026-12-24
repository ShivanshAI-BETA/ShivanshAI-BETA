import type { Action, Page } from './conversation';

type Control = {
  id: number;
  tag: string;
  kind: string;
  label: string;
  href: string;
  disabled: boolean;
  checked?: boolean;
  options?: string[];
  privateField: boolean;
  submit: boolean;
};

type Snapshot = {
  title: string;
  text: string;
  selection: string;
  controls: Control[];
  hasSecrets: boolean;
};

// This function is injected into the isolated world. Observation and execution must
// use exactly the same ordering and visibility rules for numbered controls.
function pageOperation(action: Action | null, expected: Control | null): Snapshot | string {
  const pick = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight &&
      r.right > 0 && r.left < innerWidth && style.visibility === 'visible' &&
      style.display !== 'none' && !el.closest('[aria-hidden=true],[inert]');
  };
  const nodes = document.querySelectorAll<HTMLElement>(
    'a,button,input,textarea,select,[role=button],[role=link],[role=checkbox],[role=radio],[role=menuitem],[role=tab],[role=textbox],[contenteditable=true]'
  );
  const controls: Control[] = [];
  const elements: HTMLElement[] = [];
  let hasSecrets = false;
  for (const el of nodes) {
    if (!visible(el)) continue;
    const input = el as HTMLInputElement;
    const tag = el.localName;
    const kind = el.getAttribute('role') || input.type || tag;
    const label = pick(el.getAttribute('aria-label') || el.title || input.placeholder ||
      input.labels?.[0]?.innerText || input.name || (el.isContentEditable || tag === 'textarea' ? '' : el.innerText) || '', 90);
    const privateField = /password|one-time-code|cc-|credit.card|security.code|passcode|\botp\b|\bcvv\b|captcha|\bpin\b|secret|token|ssn|social.security|bank.account|routing.number|tax.id|(?:api|access|auth|private).{0,12}key/i
      .test([input.type, input.autocomplete, input.name, el.id, label].join(' '));
    if (privateField) hasSecrets = true;
    if (controls.length >= 80) continue;
    controls.push({
      id: controls.length, tag, kind, label: privateField ? 'Private field' : label,
      href: el instanceof HTMLAnchorElement ? el.href : '',
      disabled: el.matches(':disabled,[aria-disabled=true]'),
      checked: ['checkbox','radio'].includes(input.type) ? input.checked : undefined,
      options: el instanceof HTMLSelectElement ? Array.from(el.options).slice(0, 12).map((opt) => pick(opt.text, 40)) : undefined,
      submit: !!input.form && ['submit', 'image', 'reset'].includes(input.type),
      privateField,
    });
    elements.push(el);
  }
  if (!action) {
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    let text = '';
    while (walker.nextNode() && text.length < 5000) {
      const node = walker.currentNode;
      const parent = node.parentElement;
      if (!parent || parent.closest('script,style,noscript,svg,textarea,input,[contenteditable=true]') || !visible(parent)) continue;
      const part = pick(node.textContent || '', 1000);
      if (part) text += part + ' ';
    }
    return {
      title: pick(document.title, 160), text: text.trim(), controls, hasSecrets,
      selection: hasSecrets ? '' : pick(window.getSelection()?.toString() || '', 1500),
    };
  }

  if (action.type === 'scroll') {
    const dir = action.direction;
    if (dir === 'top' || dir === 'bottom') window.scrollTo(0, dir === 'top' ? 0 : document.documentElement.scrollHeight);
    else window.scrollBy(0, Math.round(innerHeight * (dir === 'down' ? 0.85 : -0.85)));
    return 'Scrolled ' + dir;
  }
  if (action.type === 'highlight_text') {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const start = (node.textContent || '').toLowerCase().indexOf(action.text.toLowerCase());
      if (start < 0 || !node.parentElement || !visible(node.parentElement)) continue;
      const range = new Range();
      range.setStart(node, start);
      range.setEnd(node, start + action.text.length);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return 'Highlighted the requested text';
    }
    throw new Error('The requested text is not visible.');
  }
  if (!('controlId' in action) || !expected || !controls[action.controlId] ||
      Object.keys(expected).some((key) => {
        const field = key as keyof Control;
        return JSON.stringify(controls[action.controlId][field]) !== JSON.stringify(expected[field]);
      })) {
    throw new Error('The page changed. Please try again.');
  }
  const el = elements[action.controlId];
  const label = expected.label || expected.kind;
  // Brief visual feedback only while acting. No page overlay or tab grouping during chat.
  el.animate([{ outline: '3px solid #62beff', outlineOffset: '3px' }, { outline: '3px solid transparent' }], 850);
  if (action.type === 'hover') {
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('mouseenter'));
    return 'Hovered over ' + label;
  }
  if (action.type === 'click' || action.type === 'double_click') {
    el.click();
    if (action.type === 'double_click') {
      el.click();
      el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    }
    return 'Clicked ' + label;
  }
  if ((action.type === 'check' || action.type === 'uncheck') && el instanceof HTMLInputElement &&
      ['checkbox', 'radio'].includes(el.type)) {
    if (el.checked !== (action.type === 'check')) el.click();
    return (el.checked ? 'Checked ' : 'Unchecked ') + label;
  }
  if (action.type === 'select_option' && el instanceof HTMLSelectElement) {
    const option = Array.from(el.options).find((opt) => !opt.disabled && opt.text.trim().toLowerCase() === action.text.toLowerCase());
    if (!option) throw new Error('The requested option is unavailable.');
    el.value = option.value;
  } else if ((action.type === 'type' || action.type === 'clear') &&
      (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && ['text', 'search', 'url'].includes(el.type))) && !el.readOnly) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
    el.focus();
    setter.call(el, action.type === 'type' ? action.text : '');
  } else throw new Error('That control does not support the requested action.');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return 'Updated ' + label + ' without submitting';
}

function describe(snapshot: Snapshot, url: string) {
  const controls = snapshot.controls.map((c) => {
    const flags = [c.disabled && 'disabled', c.checked && 'checked', c.submit && 'submit', c.options?.join('|')].filter(Boolean);
    return '[' + c.id + '] ' + [c.kind, c.label, ...flags].join(' ');
  }).join('\n');
  return [
    snapshot.title, new URL(url).origin + new URL(url).pathname.slice(0, 200),
    snapshot.selection && 'Selected text: ' + snapshot.selection,
    'Visible text: ' + snapshot.text.slice(0, 3500),
    'Controls:\n' + controls.slice(0, 2500),
  ].filter(Boolean).join('\n');
}

const sensitive = /\b(?:buy|pay|payment|checkout|purchase|order|subscribe|submit|send|post|publish|confirm|transfer|donate|delete|remove|erase|save|install|download|upload|share|password|log ?in|log ?out|sign ?in|sign ?out|sign ?up|captcha|authorize|allow|accept|agree|unsubscribe|cancel)\b/i;
const manual = 'Please handle that step in the tab yourself. I paused before taking action.';

export function checkControl(control: Control | undefined) {
  if (!control || control.disabled) throw new Error('That control is unavailable. Please try again.');
  if (control.privateField || control.submit || ['file', 'password'].includes(control.kind) ||
      sensitive.test(control.label + ' ' + control.href) || (control.href && !/^https?:\/\//i.test(control.href))) {
    throw new Error(manual);
  }
}

export function requestedURL(goal: string, value: string) {
  const url = new URL(value);
  const supplied = goal.match(/(?:https?:\/\/)?[\w.-]+\.[a-z]{2,}(?:[/?#][^\s]*)?/gi) || [];
  if (url.username || url.password || !['http:', 'https:'].includes(url.protocol) || !supplied.some((part) => {
    try {
      const literal = part.replace(/[.,!?)]+$/, '');
      return new URL(/^https?:/i.test(literal) ? literal : 'https://' + literal).href === url.href;
    } catch { return false; }
  })) throw new Error('Please include the exact web address you want me to open.');
  return url.href;
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id == null) throw new Error('Open a browser tab first.');
  return { id: tab.id, windowId: tab.windowId, url: tab.url || '', title: tab.title || '', status: tab.status };
}

// Keep a task attached to its original tab, following only switches it made itself.
export function browserSession(goal: string, signal: AbortSignal) {
  let taskTab: number | undefined;
  async function current() {
    signal.throwIfAborted();
    const tab = await activeTab();
    signal.throwIfAborted();
    taskTab ??= tab.id;
    if (tab.id !== taskTab) throw new Error('You switched tabs, so I stopped. Ask again to use the new tab.');
    return tab;
  }
  return async (visual: boolean): Promise<Page> => {
    const tab = await current();
    const restricted = !/^https?:\/\//i.test(tab.url);
    const result = restricted ? null : await chrome.scripting.executeScript({
      target: { tabId: tab.id }, func: pageOperation, args: [null, null],
    }).then(([value]) => value).catch(() => null);
    const snapshot = result?.result as Snapshot | undefined;
    const context = snapshot ? describe(snapshot, tab.url) : 'This browser page is inaccessible. Only navigation is available.';
    let screenshot: string | undefined;
    if (visual && snapshot && !snapshot.hasSecrets) {
      await current();
      screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 80 });
      if ((await current()).url !== tab.url) throw new Error('The tab changed while reading it.');
    }

    const perform = async (action: Action): Promise<string> => {
      if ((await current()).url !== tab.url) throw new Error('The page changed. Please ask again.');
      let description: string;
      switch (action.type) {
        case 'open_tab': case 'open_url': case 'search': {
          let url: string;
          if ('text' in action) {
            if (!/\b(search|google|look up|find|browse)\b/i.test(goal) || !goal.toLowerCase().includes(action.text.toLowerCase())) {
              throw new Error('Tell me the exact words to search for.');
            }
            url = 'https://www.google.com/search?q=' + encodeURIComponent(action.text);
          } else url = requestedURL(goal, action.url);
          if (action.type === 'open_tab' || restricted) {
            const created = await chrome.tabs.create({ url, active: true, windowId: tab.windowId });
            taskTab = created.id;
          } else await chrome.tabs.update(tab.id, { url });
          description = 'Opened ' + url;
          break;
        }
        case 'go_back': case 'go_forward': case 'reload': {
          if (restricted || !goal.toLowerCase().includes(action.type.replace('_', ' ')) && !(action.type === 'reload' && /refresh/i.test(goal))) throw new Error(manual);
          if (action.type === 'go_back') await chrome.tabs.goBack(tab.id);
          if (action.type === 'go_forward') await chrome.tabs.goForward(tab.id);
          if (action.type === 'reload') await chrome.tabs.reload(tab.id);
          description = 'Navigation completed: ' + action.type.replace('_', ' ');
          break;
        }
        case 'switch_tab': {
          if (!/\btab\b/i.test(goal) || !goal.toLowerCase().includes(action.text.toLowerCase())) throw new Error(manual);
          const tabs = await chrome.tabs.query({ windowId: tab.windowId });
          const match = tabs.find((item) => item.title?.toLowerCase().includes(action.text.toLowerCase()));
          if (!match?.id) throw new Error('I couldn’t find that tab.');
          await current();
          await chrome.tabs.update(match.id, { active: true });
          taskTab = match.id;
          description = 'Switched to ' + match.title;
          break;
        }
        case 'search_history': case 'read_bookmarks': {
          const history = action.type === 'search_history';
          if (!(history ? /\bhistory\b/i : /\bbookmarks?\b/i).test(goal) ||
              !goal.toLowerCase().includes(action.text.toLowerCase())) throw new Error(manual);
          const items = history ? await chrome.history.search({ text: action.text, maxResults: 8 }) : await chrome.bookmarks.search(action.text);
          return items.slice(0, 8).map((item) => item.title + ' ' + item.url?.split(/[?#]/)[0]).join('\n') || 'No matches.';
        }
        case 'create_bookmark':
          if (restricted || !/\bbookmark (?:this|the)\b/i.test(goal)) throw new Error(manual);
          await chrome.bookmarks.create({ url: tab.url, title: tab.title });
          return 'Bookmarked ' + tab.title;
        case 'wait':
          description = 'Waited for the page';
          break;
        default: {
          if (!snapshot || !result?.documentId) throw new Error('I can’t access this tab. Open a website and try again.');
          const control = 'controlId' in action ? snapshot.controls[action.controlId] : null;
          if ('controlId' in action) checkControl(control ?? undefined);
          if (action.type === 'type' && !goal.includes(action.text)) throw new Error('Please specify the exact text to type.');
          const [response] = await chrome.scripting.executeScript({
            target: { tabId: tab.id, documentIds: [result.documentId] }, func: pageOperation, args: [action, control],
          });
          if (typeof response?.result !== 'string') throw new Error('The page changed or the control was unavailable.');
          description = response.result;
        }
      }
      for (let i = 0; i < 30; i++) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        if ((await current()).status !== 'loading' && (action.type !== 'wait' || i >= 2)) break;
      }
      return description;
    };
    return { context, screenshot, perform };
  };
}
