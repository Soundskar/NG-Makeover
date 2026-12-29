// Reads what Gupshup sends about the salon's WhatsApp. Two shapes arrive: Gupshup's
// own (version 2), and Meta's, passed on as it is because the number is also used
// in the WhatsApp Business app.

type Any = Record<string, any>;
export interface Msg { wa_id: string; phone: string; name: string | null; incoming: boolean; kind: string; body: string; at: string; status: string }
export interface News { ids: string[]; status: 'sent' | 'delivered' | 'read' | 'failed'; problem: string | null }

const digits = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const words = (v: unknown) => (typeof v === 'string' ? v.slice(0, 4000) : '');
const NEWS = ['sent', 'delivered', 'read', 'failed'];
// Not something the client said: a tap on a heart, a correction, a deletion.
const SKIP = ['reaction', 'edit', 'revoke', 'unsupported', 'system'];

function when(v: unknown): string {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return new Date().toISOString();
  // Meta counts in seconds, Gupshup in milliseconds. A time still to come would hide newer messages.
  return new Date(Math.min(n < 1e11 ? n * 1000 : n, Date.now())).toISOString();
}

function msg(m: Omit<Msg, 'status'>): Msg[] {
  if (!m.wa_id || !/^\d{8,15}$/.test(m.phone) || SKIP.includes(m.kind)) return [];
  return [{ ...m, status: m.incoming ? 'received' : 'sent' }];
}

function metaBody(m: Any): string {
  const part = m[m.type] as Any | undefined;
  return words(m.text?.body ?? part?.caption ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? part?.filename ?? part?.name);
}

export function readEvent(e: unknown): { messages: Msg[]; news: News[] } {
  const messages: Msg[] = [];
  const news: News[] = [];
  const x = (e ?? {}) as Any;

  for (const entry of Array.isArray(x.entry) ? x.entry : []) {
    for (const c of Array.isArray(entry?.changes) ? entry.changes : []) {
      const v = (c?.value ?? {}) as Any;
      if (c.field === 'messages') {
        for (const m of v.messages ?? []) {
          const who = (v.contacts ?? []).find((p: Any) => digits(p.wa_id) === digits(m.from));
          messages.push(...msg({ wa_id: String(m.id ?? ''), phone: digits(m.from), name: words(who?.profile?.name) || null, incoming: true, kind: String(m.type ?? 'text'), body: metaBody(m), at: when(m.timestamp) }));
        }
        for (const s of v.statuses ?? []) {
          if (NEWS.includes(s.status)) news.push({ ids: [s.id, s.gs_id].filter(Boolean).map(String), status: s.status, problem: words(s.errors?.[0]?.title ?? s.errors?.[0]?.message) || null });
        }
      }
      // What she types in the WhatsApp Business app herself.
      if (c.field === 'smb_message_echoes') {
        for (const m of v.message_echoes ?? []) {
          messages.push(...msg({ wa_id: String(m.id ?? ''), phone: digits(m.to), name: null, incoming: false, kind: String(m.type ?? 'text'), body: metaBody(m), at: when(m.timestamp) }));
        }
      }
    }
  }

  const p = (x.payload ?? {}) as Any;
  if (x.type === 'message') {
    const inner = (p.payload ?? {}) as Any;
    messages.push(...msg({
      wa_id: String(p.id ?? ''), phone: digits(p.sender?.phone ?? p.source), name: words(p.sender?.name) || null, incoming: true,
      kind: String(p.type ?? 'text'), body: words(inner.text ?? inner.caption ?? inner.title ?? inner.name), at: when(x.timestamp),
    }));
  }
  if (x.type === 'message-event' && NEWS.includes(p.type)) {
    news.push({ ids: [p.gsId, p.id].filter(Boolean).map(String), status: p.type, problem: words(p.payload?.reason) || null });
  }
  return { messages, news };
}
