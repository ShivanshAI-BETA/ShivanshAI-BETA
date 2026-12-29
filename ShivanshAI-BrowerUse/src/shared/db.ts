import { supabase } from './supabase';
import type { ChatMessage } from './types';

export interface ChatRecord {
  id: string;
  title: string;
  model: string;
  updatedAt: number;
  messages: ChatMessage[];
  pending?: boolean;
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
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session || null;
}

export async function getAccessToken(ownerId: string | null): Promise<string> {
  const session = await getSession();
  if ((session?.user.id || null) !== ownerId) throw new Error('Account changed. Try again.');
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
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

async function requireOwner(owner: string) {
  if ((await getSession())?.user.id !== owner) throw new Error('The account changed.');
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

export async function loadChats(owner: string): Promise<ChatRecord[]> {
  await requireOwner(owner);
  const { data: chats, error } = await supabase
    .from('chats')
    .select('id,title,model,updated_at')
    .eq('user_id', owner)
    .order('updated_at', { ascending: false })
    .limit(100);
  if (error) throw error;
  const rows = (chats || []) as any[];
  if (!rows.length) return [];

  const messageRows: any[] = [];
  const chatIds = rows.map((row) => row.id);
  for (let offset = 0; ; offset += 1000) {
    const { data, error: msgErr } = await supabase
      .from('messages')
      .select('id,chat_id,role,content,created_at')
      .eq('user_id', owner)
      .in('chat_id', chatIds)
      .order('created_at', { ascending: true }).order('id')
      .range(offset, offset + 999);
    if (msgErr) throw msgErr;
    messageRows.push(...(data || []));
    if ((data || []).length < 1000) break;
  }

  const byChat = new Map<string, any[]>();
  for (const message of messageRows) {
    const list = byChat.get(message.chat_id) || [];
    list.push(message);
    byChat.set(message.chat_id, list);
  }
  return rows.map((row) => ({
    ...chatFromRow(row),
    messages: (byChat.get(row.id) || []).map((message: any) => ({
      id: message.id,
      role: message.role === 'assistant' ? 'assistant' : 'user',
      text: String(message.content || ''),
      ts: message.created_at ? new Date(message.created_at).getTime() : Date.now()
    }))
  }));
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

export async function saveChat(chat: ChatRecord, userId: string): Promise<void> {
  await requireOwner(userId);
  await upsertChat(chat, userId);
  // Messages use stable IDs, including a regenerated reply. A failed write
  // leaves the previous transcript in place.
  if (!chat.messages.length) return;
  const rows = chat.messages.map((m, index) => ({
    id: m.id,
    chat_id: chat.id,
    user_id: userId,
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: String(m.text || ''),
    created_at: new Date((chat.updatedAt || Date.now()) - (chat.messages.length - index)).toISOString()
  }));
  const { error: insErr } = await supabase.from('messages').upsert(rows, { onConflict: 'id' });
  if (insErr) throw insErr;
}

export async function deleteChat(chatId: string, owner: string): Promise<void> {
  await requireOwner(owner);
  // The database cascades this delete to messages and share links.
  const { error: chatError } = await supabase.from('chats').delete().eq('id', chatId).eq('user_id', owner);
  if (chatError) throw chatError;
}

export async function ensureProfile(): Promise<void> {
  const session = await getSession();
  if (!session?.user) return;
  const profile = sessionToProfile(session);
  if (!profile) return;
  const { error } = await supabase.from('profiles').upsert({
    id: profile.userId,
    display_name: profile.name,
    avatar_url: profile.picture,
    provider: session.user.app_metadata?.provider || 'email'
  }, { onConflict: 'id' });
  if (error) throw error;
}
