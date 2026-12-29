import { addDays, todayIST } from '../../lib/dates';
import { must, supabase } from '../../lib/supabase';
import { normalizePhone } from '../../lib/whatsapp';
import { all, type Row } from './lookup';
import { sameName } from './names';

// The salon's WhatsApp chats, as they came in through Gupshup.

export interface ChatMessage { phone: string; name: string | null; incoming: boolean; kind: string; body: string; at: string; status: string; problem: string | null }
export interface Chat {
  phone: string;
  name: string;
  /** Oldest first. */
  messages: ChatMessage[];
  /** What the client wrote since the salon last answered. */
  waiting: ChatMessage[];
  /** WhatsApp allows a free reply for 24 hours after the client's last message. */
  canReply: boolean;
}

const DAYS = 14;

/** Newest chat first. A client's saved name wins over the one on her WhatsApp. */
export function group(rows: ChatMessage[], saved: Map<string, string>, now = Date.now()): Chat[] {
  const by = new Map<string, ChatMessage[]>();
  for (const m of rows) by.set(m.phone, [...(by.get(m.phone) ?? []), m]);
  const last = (c: { messages: ChatMessage[] }) => c.messages.at(-1)!.at;
  return [...by].map(([phone, list]) => {
    const messages = [...list].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    // A reply that failed is not an answer.
    const answered = messages.findLastIndex((m) => !m.incoming && m.status !== 'failed');
    const theirs = messages.filter((m) => m.incoming);
    const ten = normalizePhone(phone);
    return {
      phone, messages, waiting: messages.slice(answered + 1).filter((m) => m.incoming),
      name: (ten && saved.get(ten)) || theirs.findLast((m) => m.name)?.name || `+${phone}`,
      canReply: theirs.length > 0 && now - Date.parse(theirs.at(-1)!.at) < 24 * 3_600_000,
    };
  }).sort((a, b) => Date.parse(last(b)) - Date.parse(last(a)));
}

export async function chats(): Promise<Chat[]> {
  const [rows, clients] = await Promise.all([
    all((a, b) => supabase.from('wa_messages').select('phone, name, incoming, kind, body, at, status, problem')
      .gte('at', `${addDays(todayIST(), -DAYS)}T00:00:00+05:30`).order('at', { ascending: false }).order('id').range(a, b)),
    all((a, b) => supabase.rpc('client_list').order('phone').range(a, b)),
  ]);
  return group(rows as ChatMessage[], new Map(clients.filter((c) => c.name).map((c) => [c.phone as string, c.name as string])));
}

export function chatsOf(said: string, list: Chat[]): Chat[] {
  const digits = said.replace(/\D/g, '');
  return list.filter((c) => (digits.length >= 4 ? c.phone.includes(normalizePhone(digits) ?? digits) : sameName(said, c.name) || c.messages.some((m) => m.incoming && sameName(said, m.name))));
}

/** Pictures, voice notes and files can't be read out, only named. */
export function forHer(m: ChatMessage): Row {
  return {
    from: m.incoming ? 'client' : 'salon', at: new Date(m.at).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
    ...(m.body && { text: m.body }), ...(m.kind !== 'text' && { also_has: m.kind }), ...(m.status === 'failed' && { not_sent: m.problem ?? true }),
  };
}

/** Sends a reply from the salon's number. It has gone, or this throws. */
export async function sendReply(phone: string, text: string, request: string): Promise<Row> {
  const { data, error } = await supabase.functions.invoke('whatsapp-send', { body: { phone, text, request } });
  if (error) {
    const ctx = (error as { context?: unknown }).context;
    const said = ctx instanceof Response ? ((await ctx.json().catch(() => null)) as { error?: string } | null)?.error : null;
    throw new Error(said ?? 'The internet dropped (network), so it is not certain whether it was sent.');
  }
  return must({ data, error: null }) as Row;
}
