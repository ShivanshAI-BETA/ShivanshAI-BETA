import type { ModelState, Prompt, Reply, Request } from './protocol';

const preference = 'sba_qwen_device_v1';

// One resident worker per open panel. React remounts and every browser step reuse it.
let worker: Worker | undefined;
let state: ModelState = { phase: 'idle' };
const listeners = new Set<() => void>();
let pending: {
  delta: (text: string) => void;
  finish: (error?: Error) => void;
} | undefined;
let watchdog: number | undefined;

function update(next: ModelState) {
  state = next;
  listeners.forEach((listener) => listener());
}

function send(message: Request) {
  worker?.postMessage(message);
}

function dispose(next: ModelState) {
  window.clearTimeout(watchdog);
  worker?.terminate();
  worker = undefined;
  pending?.finish(new Error(next.phase === 'error' ? next.message : 'Stopped.'));
  update(next);
}

function watch() {
  window.clearTimeout(watchdog);
  watchdog = window.setTimeout(() => dispose({
    phase: 'error', message: 'The model stopped responding. Retry or try CPU mode.',
  }), 180_000);
}

function load(cpu = false) {
  if (worker) return;
  void navigator.storage?.persist?.().catch(() => false);
  update({ phase: 'loading' });
  try {
    worker = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = (e) => dispose({ phase: 'error', message: e.message || 'Could not start the model worker.' });
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.type === 'state') {
        if (data.state.phase === 'error') return dispose(data.state);
        if (data.state.phase === 'ready') {
          window.clearTimeout(watchdog);
          localStorage.setItem(preference, cpu ? 'cpu' : 'auto');
        } else watch();
        update(data.state);
      } else if (data.type === 'delta') {
        watch();
        pending?.delta(data.text);
      } else {
        pending?.finish();
      }
    };
    watch();
    send({ type: 'load', cpu });
  } catch (err) {
    dispose({ phase: 'error', message: String(err) });
  }
}

export const localModel = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  snapshot: () => state,
  restore() {
    const device = localStorage.getItem(preference);
    if (device && state.phase === 'idle') load(device === 'cpu');
  },
  load,
  cancel() {
    localStorage.removeItem(preference);
    dispose({ phase: 'idle' });
  },
  generate(prompt: Prompt, signal: AbortSignal, onDelta: (text: string) => void): Promise<string> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      if (pending || state.phase !== 'ready') throw new Error('The local model is not ready.');
      let answer = '';
      const abort = () => {
        send({ type: 'stop' });
        // CPU prefill can block worker events. Force a clean restart if it can't yield.
        window.clearTimeout(watchdog);
        watchdog = window.setTimeout(() => {
          dispose({ phase: 'idle' });
          localModel.restore();
        }, 1500);
      };
      signal.addEventListener('abort', abort, { once: true });
      pending = {
        delta(text) {
          if (signal.aborted) return;
          answer += text;
          onDelta(text);
        },
        finish(error) {
          window.clearTimeout(watchdog);
          pending = undefined;
          signal.removeEventListener('abort', abort);
          if (signal.aborted) reject(signal.reason);
          else if (error) reject(error);
          else resolve(answer.trim());
        },
      };
      watch();
      send({ type: 'generate', prompt });
    });
  },
};
