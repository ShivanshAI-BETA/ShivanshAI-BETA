export type Role = 'user' | 'assistant';

export interface ChatMessage {
  id: string;
  role: Role;
  text: string;
  ts: number;
}

export interface AgentSettings {
  apiBase: string;
  model: string;
}

export const DEFAULT_SETTINGS: AgentSettings = {
  apiBase: 'https://shivanshai-beta.vercel.app',
  model: 'Qwen3-VL-2B-Instruct',
};
