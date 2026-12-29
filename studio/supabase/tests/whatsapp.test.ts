// WhatsApp in and out: what Gupshup sends is read right, and only the owner can send, once, within 24 hours.
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readEvent } from '../functions/whatsapp-in/read';

const here = import.meta.dirname;
const O = '00000000-0000-0000-0000-00000000000a', P = '00000000-0000-0000-0000-00000000000d';
const HOOK = 'h'.repeat(40);
const R = '11111111-1111-4111-8111-11111111111';
let db: PGlite;

// The few calls the functions make, on the real tables.
class Query {
  private w: string[] = []; private v: unknown[] = []; private tail = ''; private one = false; private sql = '';
  constructor(private table: string) {}
  private p(x: unknown) { return `$${this.v.push(x)}`; }
  select(c: string) { this.sql ||= `select ${c} from ${this.table}`; return this; }
  eq(c: string, x: unknown) { this.w.push(`${c} = ${this.p(x)}`); return this; }
  order(c: string) { this.tail += ` order by ${c} desc`; return this; }
  limit(n: number) { this.tail += ` limit ${n}`; return this; }
  maybeSingle() { this.one = true; return this; }
  single() { this.one = true; return this; }
  insert(r: object) { this.sql = `insert into ${this.table} (${Object.keys(r)}) values (${Object.values(r).map((x) => this.p(x))})`; return this; }
  update(r: object) { this.sql = `update ${this.table} set ${Object.entries(r).map(([k, x]) => `${k} = ${this.p(x)}`)}`; return this; }
  upsert(rs: object[]) { this.sql = `insert into ${this.table} (${Object.keys(rs[0]!)}) values ${rs.map((r) => `(${Object.values(r).map((x) => this.p(x))})`)} on conflict (wa_id) do nothing`; return this; }
  async then(ok: (r: unknown) => unknown) {
    try {
      const { rows } = await db.query(this.sql + (this.w.length ? ` where ${this.w.join(' and ')}` : '') + this.tail, this.v);
      return ok({ data: this.one ? rows[0] ?? null : rows, error: null });
    } catch (e) { return ok({ data: null, error: e }); }
  }
}
vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => ({
  from: (t: string) => new Query(t),
  rpc: async (_: string, a: { p_ids: string[]; p_status: string; p_problem: string | null }) => ({ data: (await db.query<{ r: boolean }>('select wa_news($1, $2, $3) r', [a.p_ids, a.p_status, a.p_problem])).rows[0]!.r }),
  auth: { getUser: async (t: string) => ({ data: { user: [O, P].includes(t) ? { id: t } : null } }) },
}) }));

type Handler = (r: Request) => Promise<Response>;
const handlers: Handler[] = [];
const env: Record<string, string> = { WHATSAPP_HOOK_KEY: HOOK, GUPSHUP_API_KEY: 'k' };
const gupshup = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const arrives = async (body: unknown, key = HOOK) => (await handlers[0]!(new Request(`http://x/functions/v1/whatsapp-in/${key}`, { method: 'POST', body: JSON.stringify(body) }))).status;
const send = async (who: string, b: object) => { const r = await handlers[1]!(new Request('http://x/', { method: 'POST', headers: { Authorization: `Bearer ${who}` }, body: JSON.stringify(b) })); return { status: r.status, ...await r.json() as { sent?: boolean; error?: string } }; };
const rows = async () => (await db.query<Record<string, any>>('select * from wa_messages order by at')).rows;
const secs = (hoursAgo = 0) => String(Math.floor(Date.now() / 1000) - hoursAgo * 3600);
const meta = (field: string, value: object) => ({ object: 'whatsapp_business_account', gs_app_id: 'x', entry: [{ id: '1', changes: [{ field, value }] }] });
const hello = (id = 'wamid.1', hoursAgo = 0) => meta('messages', { contacts: [{ wa_id: '919811100001', profile: { name: 'Priya' } }], messages: [{ from: '919811100001', id, timestamp: secs(hoursAgo), type: 'text', text: { body: 'Price for bridal?' } }] });

beforeAll(async () => {
  db = new PGlite();
  await db.exec(readFileSync(join(here, 'db.test.ts'), 'utf8').match(/const SUPABASE_STUB = `([\s\S]*?)`;/)![1]!);
  for (const f of readdirSync(join(here, '..', 'migrations')).sort()) await db.exec(readFileSync(join(here, '..', 'migrations', f), 'utf8'));
  await db.query(`insert into auth.users (id) values ('${O}'), ('${P}')`);
  await db.query(`insert into profiles (id, display_name, username, is_owner, is_trainer, is_staff) values ('${O}', 'Namita', 'namita', true, true, false), ('${P}', 'Pooja', 'pooja', false, false, true)`);
  vi.stubGlobal('Deno', { serve: (h: Handler) => { handlers.push(h); }, env: { get: (k: string) => env[k] ?? 'x' } });
  vi.stubGlobal('fetch', gupshup);
  await import(/* @vite-ignore */ '../functions/whatsapp-in/index.ts' as string);
  await import(/* @vite-ignore */ '../functions/whatsapp-send/index.ts' as string);
}, 60_000);
beforeEach(async () => {
  await db.exec('delete from wa_messages');
  gupshup.mockReset().mockImplementation(async () => { setTimeout(() => void arrives({ type: 'message-event', payload: { gsId: 'g1', id: 'wamid.out', type: 'sent' } }), 100); return Response.json({ status: 'submitted', messageId: 'g1' }); });
});

describe('what arrives', () => {
  it('reads both of the shapes Gupshup sends', () => {
    const v2 = readEvent({ app: 'x', timestamp: 1718007189549, version: 2, type: 'message', payload: { id: 'a', source: '919811100001', type: 'image', payload: { url: 'u', caption: 'This look' }, sender: { phone: '919811100001', name: 'Priya' } } });
    expect(v2.messages).toEqual([{ wa_id: 'a', phone: '919811100001', name: 'Priya', incoming: true, kind: 'image', body: 'This look', at: '2024-06-10T08:13:09.549Z', status: 'received' }]);
    expect(readEvent(hello()).messages[0]).toMatchObject({ phone: '919811100001', name: 'Priya', body: 'Price for bridal?', incoming: true });
    expect(readEvent(meta('smb_message_echoes', { message_echoes: [{ from: '919235112453', to: '919811100001', id: 'e', timestamp: '1773387740', type: 'text', text: { body: 'Hi' } }] })).messages[0]).toMatchObject({ phone: '919811100001', incoming: false, status: 'sent', at: '2026-03-13T07:42:20.000Z' });
  });
  it('is not upset by anything else', () => {
    for (const e of [null, 'x', {}, { entry: 'x' }, { type: 'user-event', payload: { type: 'sandbox-start' } }, meta('history', {}), meta('messages', { messages: [{ from: '919811100001', id: 'r', type: 'reaction' }] })]) expect(readEvent(e)).toEqual({ messages: [], news: [] });
  });
  it('keeps a message once, and only with the right key', async () => {
    expect(await arrives(hello(), 'wrong')).toBe(404);
    expect(await rows()).toHaveLength(0);
    expect(await arrives(hello())).toBe(200);
    expect(await arrives(hello())).toBe(200);
    expect(await rows()).toHaveLength(1);
  });
});

describe('who can see the chats', () => {
  it('is the owner only, and nobody can write them', async () => {
    await arrives(hello());
    const as = async (who: string, sql: string) => { await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [who]); await db.exec('set role authenticated'); try { return (await db.query(sql)).rows; } finally { await db.exec('reset role'); } };
    expect(await as(O, 'select * from wa_messages')).toHaveLength(1);
    expect(await as(P, 'select * from wa_messages')).toHaveLength(0);
    await expect(as(O, `insert into wa_messages (phone, incoming) values ('919811100001', true)`)).rejects.toThrow(/permission denied/);
    await expect(as(O, `select wa_news(array['x'], 'read')`)).rejects.toThrow(/permission denied/);
  });
  it('and the backup leaves them out', async () => {
    expect((await db.query<{ b: object }>('select backup_all() b')).rows[0]!.b).not.toHaveProperty('wa_messages');
  });
});

describe('sending', () => {
  const b = { phone: '919811100001', text: 'It is 15,000 rupees.', request: `${R}1` };
  it('sends her words to the client', async () => {
    await arrives(hello());
    expect(await send(O, b)).toEqual({ status: 200, sent: true });
    const form = gupshup.mock.calls[0]![1].body as URLSearchParams;
    expect(Object.fromEntries(form)).toMatchObject({ source: '919235112453', destination: '919811100001', 'src.name': 'NamitaGargMakeover' });
    expect(JSON.parse(form.get('message')!)).toEqual({ type: 'text', text: 'It is 15,000 rupees.' });
    expect((await rows()).at(-1)).toMatchObject({ incoming: false, status: 'sent', sent_by: O });
  });
  it('never sends the same reply twice', async () => {
    await arrives(hello());
    await send(O, b);
    expect((await send(O, b)).status).toBe(409);
    expect(gupshup).toHaveBeenCalledTimes(1);
  });
  it('refuses staff, strangers, late replies and people who never wrote', async () => {
    expect((await send(O, b)).status).toBe(409);
    await arrives(hello('wamid.old', 25));
    expect((await send(O, b)).status).toBe(409);
    await arrives(hello());
    expect((await send(P, b)).status).toBe(403);
    expect((await send('x', b)).status).toBe(401);
    expect(gupshup).not.toHaveBeenCalled();
  });
  it('says so when it did not go, as with an empty wallet', async () => {
    await arrives(hello());
    gupshup.mockImplementation(async () => { setTimeout(() => void arrives({ type: 'message-event', payload: { id: 'g1', type: 'failed', payload: { code: 1, reason: 'Insufficient balance' } } }), 100); return Response.json({ messageId: 'g1' }); });
    expect((await send(O, b)).error).toMatch(/not sent.*Insufficient balance/);
    expect((await rows()).at(-1)!.status).toBe('failed');
  });
  it('does not claim to know when the line drops', async () => {
    await arrives(hello());
    gupshup.mockRejectedValue(new Error('network'));
    expect((await send(O, b)).error).toMatch(/not certain/);
    expect((await rows()).at(-1)!.status).toBe('unsure');
  });
  it('news only moves forward', async () => {
    await arrives(hello());
    await send(O, b);
    for (const type of ['read', 'delivered', 'failed']) await arrives({ type: 'message-event', payload: { gsId: 'g1', id: 'w', type } });
    expect((await rows()).at(-1)!.status).toBe('read');
  });
});
