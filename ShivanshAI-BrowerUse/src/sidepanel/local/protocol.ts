export type Turn = { role: 'system' | 'user' | 'assistant'; content: string };
export type Prompt = { messages: Turn[]; screenshot?: string; maxTokens?: number };
export type ModelState =
  | { phase: 'idle' }
  | { phase: 'loading'; progress?: number }
  | { phase: 'warming' | 'ready'; device: 'GPU' | 'CPU' }
  | { phase: 'error'; message: string };

export type Request =
  | { type: 'load'; cpu: boolean }
  | { type: 'generate'; prompt: Prompt }
  | { type: 'stop' };

export type Reply =
  | { type: 'state'; state: ModelState }
  | { type: 'delta'; text: string }
  | { type: 'end' };
