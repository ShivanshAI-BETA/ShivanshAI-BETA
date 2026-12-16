import { supabase } from './supabase';
import type { ChatMessage } from './types';

export interface ChatRecord {
  id: string;
  title: string;
  model: string;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface AccountProfile {
  userId: string;
  name: string;
  email: string;
  picture: string;
}

function sessionToProfile(session: { user: { id: string; email?: string; user_metadata?: Record<string, unknown> } } | null): AccountProfile | null {
  const user = session?.user;
  if (!user) return null;
  const meta = (user.user_metadata || {}) as Record<string, string>;
  const email = user.email || '';
  return {
    userId: user.id,
    name: meta.full_name || meta.name || (email ? email.split('@')[0] : 'ShivanshAI user'),
    email,
    picture: meta.avatar_url || meta.picture || ''
  };
}

export async function getSession() {
  const { data } = await supabase.auth.getSession();
  return data.session || null;
}

export async function getAccessToken(): Promise<string> {
  const session = await getSession();
  return session?.access_token || '';
}

export async function getProfile(): Promise<AccountProfile | null> {
  return sessionToProfile(await getSession());
}

export async function signInWithPassword(email: string, password: string) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return sessionToProfile(data.session);
}

export async function signUpWithPassword(name: string, email: string, password: string) {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { data: { full_name: name } }
  });
  if (error) throw error;
  // If email confirmation is disabled this returns a session; otherwise null session.
  return sessionToProfile(data.session);
}

export async function signOut() {
  await supabase.auth.signOut();
}

function newId() {
  return globalThis.crypto?.randomUUID?.() || `chat_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function chatFromRow(row: any): ChatRecord {
  return {
    id: row.id,
    title: row.title || 'New conversation',
    model: row.model || 'ShivanshAI-1.1',
    updatedAt: row.updated_at ? new Date(row.updated_at).getTime() : Date.now(),
    messages: []
  };
}

export async function loadChats(): Promise<ChatRecord[]> {
  const session = await getSession();
  if (!session?.user) return [];
  const { data: chats, error } = await supabase
    .from('chats')
    .select('id,title,model,updated_at')
    .eq('user_id', session.user.id)
    .order('updated_at', { ascending: false })
    .limit(100);
  if (error) throw error;
  const rows = (chats || []) as any[];
  const result: ChatRecord[] = [];
  for (const row of rows) {
    const { data: msgs, error: msgErr } = await supabase
      .from('messages')
      .select('id,role,content,created_at')
      .eq('chat_id', row.id)
      .order('created_at', { ascending: true })
      .limit(200);
    if (msgErr) throw msgErr;
    result.push({
      ...chatFromRow(row),
      messages: (msgs || []).map((m: any) => ({
        id: m.id,
        role: m.role === 'assistant' ? 'assistant' : 'user',
        text: String(m.content || ''),
        ts: m.created_at ? new Date(m.created_at).getTime() : Date.now()
      }))
    });
  }
  return result;
}

async function upsertChat(chat: ChatRecord, userId: string) {
  const { error } = await supabase.from('chats').upsert({
    id: chat.id,
    user_id: userId,
    title: chat.title,
    model: chat.model,
    updated_at: new Date(chat.updatedAt || Date.now()).toISOString()
  }, { onConflict: 'id' });
  if (error) throw error;
}

export async function saveChat(chat: ChatRecord): Promise<void> {
  const session = await getSession();
  if (!session?.user) return;
  const userId = session.user.id;
  await upsertChat(chat, userId);

  // Replace messages for this chat with the current snapshot (simple + consistent).
  const { error: delErr } = await supabase.from('messages').delete().eq('chat_id', chat.id);
  if (delErr) throw delErr;

  if (!chat.messages.length) return;
  const rows = chat.messages.map((m, index) => ({
    id: m.id || newId(),
    chat_id: chat.id,
    user_id: userId,
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: String(m.text || ''),
    created_at: new Date((chat.updatedAt || Date.now()) - (chat.messages.length - index)).toISOString()
  }));
  const { error: insErr } = await supabase.from('messages').insert(rows);
  if (insErr) throw insErr;
}

export async function deleteChat(chatId: string): Promise<void> {
  const session = await getSession();
  if (!session?.user) return;
  await supabase.from('messages').delete().eq('chat_id', chatId);
  await supabase.from('chats').delete().eq('id', chatId).eq('user_id', session.user.id);
}

export async function ensureProfile(): Promise<void> {
  const session = await getSession();
  if (!session?.user) return;
  const profile = sessionToProfile(session);
  if (!profile) return;
  await supabase.from('profiles').upsert({
    id: profile.userId,
    display_name: profile.name,
    avatar_url: profile.picture,
    provider: session.user.app_metadata?.provider || 'email'
  }, { onConflict: 'id' });
}
