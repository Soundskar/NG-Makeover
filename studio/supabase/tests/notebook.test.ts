import { beforeEach, describe, expect, it, vi } from 'vitest';
import { compare, sameName, type Bill, type Entry } from '../functions/read-notebook/compare';

const e = (client: string | null, service: string | null, amount: number | null, staff: string[] = [], more: Partial<Entry> = {}): Entry =>
  ({ page: 'p1', client, services: service ? [{ service, written: service }] : [{ service: null, written: 'something' }], staff, amount, paid: null, unsure: false, ...more });
const b = (id: string, client: string | null, lines: [string, number, ...string[]][], more: Partial<Bill> = {}): Bill => {
  const total = lines.reduce((s, l) => s + l[1], 0);
  return { id, client, total, by: 'mom', cash: total, upi: 0, card: 0, udhaar: 0, advance: 0, lines: lines.map(([s, amount, ...staff]) => ({ service: s, name: s, amount, staff })), ...more };
};
const states = (items: ReturnType<typeof compare>) => Object.fromEntries(items.map((i) => [i.bill ?? 'none', i.state]));

describe('comparing a page with the bills', () => {
  it('matches rows in any order, with names spelled differently', () => {
    expect(states(compare([e('Neha ji', 'wax', 350, ['pooja']), e('Pryia', 'facial', 900, ['rina'])],
      [b('1', 'Priya', [['facial', 900, 'rina']]), b('2', 'Neha', [['wax', 350, 'pooja']])]))).toEqual({ 1: 'match', 2: 'match' });
  });
  it('puts several rows on one bill, and one row on a bill of several services', () => {
    const bill = b('1', 'Neha', [['wax', 350, 'pooja'], ['brows', 50, 'rina']]);
    expect(states(compare([e('Neha', 'wax', 350, ['pooja']), e('Neha', 'brows', 50, ['rina'])], [bill]))).toEqual({ 1: 'match' });
    expect(states(compare([e('Neha', null, 400)], [bill]))).toEqual({ 1: 'match' });
    expect(states(compare([e('Neha', 'wax', 400, [], { services: [{ service: 'wax', written: 'wax' }, { service: 'brows', written: 'brows' }] })], [bill]))).toEqual({ 1: 'match' });
  });
  it('finds a missed bill, an unwritten bill and a wrong amount', () => {
    const r = compare([e('Neha', 'wax', 350), e('Kavita', 'facial', 900), e('Asha', 'haircut', 500)],
      [b('1', 'Neha', [['wax', 350, 'pooja']]), b('2', 'Asha', [['haircut', 450, 'rina']]), b('3', 'Meena', [['spa', 1200, 'rina']])]);
    expect(states(r)).toEqual({ 1: 'match', 2: 'different', 3: 'only_app', none: 'only_book' });
    expect(r[1]!.diffs).toEqual([{ what: 'amount', book: 500, app: 450 }]);
  });
  it('counts two identical services as two', () => {
    const r = compare([e(null, 'brows', 50), e(null, 'brows', 50)], [b('1', null, [['brows', 50, 'rina']])]);
    expect(r.map((i) => i.state).sort()).toEqual(['match', 'only_book']);
  });
  it('sees a different employee, payment or service', () => {
    const bill = b('1', 'Neha', [['wax', 350, 'pooja'], ['brows', 50, 'pooja']]);
    expect(compare([e('Neha', 'wax', 350, ['rina'], { paid: 'upi' })], [bill])[0]!.diffs.map((d) => d.what)).toEqual(['amount', 'service_missing_in_book', 'staff', 'paid']);
  });
  it('never calls a doubtful row a match', () => {
    expect(states(compare([e('Neha', 'wax', 350, [], { unsure: true })], [b('1', 'Neha', [['wax', 350, 'pooja']])]))).toEqual({ 1: 'unsure' });
    expect(states(compare([e('Neha', 'wax', null)], [b('1', 'Neha', [['wax', 350, 'pooja']])]))).toEqual({ 1: 'unsure' });
  });
  it('does not judge names it cannot compare', () => {
    expect(sameName('Neha', 'नेहा')).toBeNull();
    expect(sameName('', 'Neha')).toBeNull();
    expect(sameName('Neha', 'Kavita')).toBe(false);
  });
});

// The real function, with Supabase and Gemini played by hand.
const db = vi.hoisted(() => ({ caller: '', pages: [] as any[], files: {} as Record<string, Blob> }));
const people: Record<string, object> = { mom: { is_owner: true, active: true }, pooja: { is_staff: true, active: true }, tara: { is_trainer: true, active: true }, gone: { is_staff: true, active: false } };
vi.mock('npm:@supabase/supabase-js@2', () => {
  const rows = (table: string) => table === 'services' ? [{ id: 's1', name_en: 'Full arms wax' }] : table === 'profiles' ? [{ id: 'pooja', display_name: 'Pooja' }] : db.pages;
  const from = (table: string) => {
    let list = rows(table), patch: any = null, counting = false;
    const q: any = {
      select: (_: string, o?: any) => { counting = !!o?.head; return q; },
      eq: (k: string, v: any) => { if (table === 'profiles' && k === 'id') list = people[v] ? [people[v]] : []; else list = list.filter((r: any) => r[k] === v); return q; },
      is: (k: string) => { list = list.filter((r: any) => r[k] == null); return q; }, order: () => q,
      insert: (x: any) => { const r = { id: `p${db.pages.length + 1}`, status: 'waiting', tries: 0, entries: [], page_day: null, removed_at: null, taken_at: 'now', ...x }; db.pages.push(r); list = [r]; return q; },
      update: (x: any) => { patch = x; return q; },
      maybeSingle: async () => ({ data: list[0] ?? null, error: null }), single: async () => ({ data: list[0], error: null }),
      then: (f: any) => { if (patch) list.forEach((r: any) => Object.assign(r, patch)); return Promise.resolve(f({ data: list, count: counting ? list.length : null, error: null })); },
    };
    return q;
  };
  return { createClient: () => ({
    auth: { getUser: async () => ({ data: { user: db.caller ? { id: db.caller } : null } }) }, from,
    rpc: async () => ({ data: [b('1', 'Neha', [['s1', 350, 'pooja']]), b('2', 'Secret', [['s1', 999, 'rina']])], error: null }),
    storage: { from: () => ({
      upload: async (p: string, x: Uint8Array) => { db.files[p] = new Blob([x as BlobPart]); return { data: {}, error: null }; },
      download: async (p: string) => ({ data: db.files[p], error: null }), createSignedUrl: async (p: string) => ({ data: { signedUrl: `u/${p}` }, error: null }) }) },
  }) };
});
let handler: (r: Request) => Promise<Response>;
let gemini: () => Response;
const later: Promise<unknown>[] = [];
const asked: { url: string; init: RequestInit }[] = [];
const said = (x: unknown) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: typeof x === 'string' ? x : JSON.stringify(x) }] } }] }));
const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const call = async (as: string, body: object) => {
  db.caller = as;
  const r = await handler(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() as any };
};
const photo = '/9j/4AAQ';
const good = { date: '', rows: [
  { kind: 'work', client: 'Neha', services: [{ no: 1, written: 'arms wax' }], staff: [1], amount: 350, paid: 'cash', unsure: false },
  { kind: 'other', client: '', services: [], staff: [], amount: 350, paid: 'none', unsure: false },
  { kind: 'work', client: 'Kavita', services: [{ no: 77, written: 'gold facial' }], staff: [9], amount: -1, paid: 'none', unsure: true }] };

describe('the read-notebook function', () => {
  beforeEach(async () => {
    vi.stubGlobal('Deno', { serve: (h: typeof handler) => { handler = h; }, env: { get: (k: string) => k } });
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { asked.push({ url, init }); return gemini(); });
    vi.stubGlobal('EdgeRuntime', { waitUntil: (p: Promise<unknown>) => { later.push(p); } });
    later.length = 0;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.resetModules();
    await import(/* @vite-ignore */ '../functions/read-notebook/index.ts' as string);
    db.pages = []; db.files = {}; asked.length = 0; gemini = () => said(good);
  });
  it('reads a page, ignores totals and unknown numbers, and compares it', async () => {
    const r = await call('mom', { action: 'add', day: today(), photo });
    expect(r.status).toBe(200);
    expect(r.body.items.map((i: any) => i.state)).toEqual(['match', 'only_app', 'only_book']);
    expect(db.pages[0].entries[1]).toMatchObject({ services: [{ service: null, written: 'gold facial' }], staff: [], amount: null, paid: null });
    // The key goes in a header, never in the address or the answer.
    expect(asked[0]!.url).not.toContain('GEMINI_API_KEY');
    expect(JSON.stringify(r.body)).not.toContain('GEMINI_API_KEY');
  });
  it('keeps the photo when Gemini is busy or talks nonsense, and reads it later', async () => {
    for (const bad of [() => new Response('busy', { status: 429 }), () => said('sorry')]) {
      gemini = bad;
      const r = await call('mom', { action: 'add', day: today(), photo });
      expect(r.body).toMatchObject({ checked: false, items: [] });
      expect(r.body.pages.at(-1)).toMatchObject({ status: 'waiting', can_retry: true });
    }
    gemini = () => said(good);
    expect((await call('mom', { action: 'read', page: 'p1' })).body.pages[0].status).toBe('read');
    expect((await call('mom', { action: 'read', page: 'p1' })).status).toBe(400);
  });
  it('tries the second model only when the first name is gone', async () => {
    gemini = () => (asked.length === 1 ? new Response('', { status: 404 }) : said(good));
    expect((await call('mom', { action: 'add', day: today(), photo })).body.checked).toBe(true);
    expect(asked).toHaveLength(2);
  });
  it('lets staff send a photo and tells them nothing but that it was sent', async () => {
    await call('mom', { action: 'add', day: today(), photo });
    expect((await call('pooja', { action: 'add', day: today(), photo })).body).toEqual({ sent: 1 });
    expect((await call('pooja', { action: 'day', day: today() })).body).toEqual({ sent: 1 });
    // It is still read, for the owner.
    await Promise.all(later);
    expect(db.pages[1].status).toBe('read');
    expect((await call('mom', { action: 'day', day: today() })).body.pages).toHaveLength(2);
    expect((await call('pooja', { action: 'day', day: '2026-01-01' })).status).toBe(400);
    for (const action of ['photo', 'read']) expect((await call('pooja', { action, page: 'p2' })).status).toBe(403);
    expect((await call('pooja', { action: 'remove', page: 'p1' })).status).toBe(403);
  });
  it('refuses everyone else, and files that are not photos', async () => {
    for (const [who, status] of [['', 401], ['tara', 403], ['gone', 403]] as const) expect((await call(who, { action: 'day', day: today() })).status).toBe(status);
    expect((await call('mom', { action: 'add', day: today(), photo: 'PHN2Zz4' })).status).toBe(400);
    expect((await call('mom', { action: 'add', day: '2999-01-01', photo })).status).toBe(400);
  });
  it('sets a wrong photo aside but keeps it', async () => {
    await call('mom', { action: 'add', day: today(), photo });
    expect((await call('mom', { action: 'remove', page: 'p1' })).body.pages).toEqual([]);
    expect(db.pages).toHaveLength(1);
    expect(Object.keys(db.files)).toHaveLength(1);
  });
});
