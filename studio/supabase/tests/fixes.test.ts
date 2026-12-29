// The fixes of 29 December 2026, on the same throwaway database as db.test.ts.
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { TABLES } from '../../src/features/settings/backupTables';
import { shareOut } from '../../src/lib/money';
import { withoutRepeats, type Entry } from '../functions/read-notebook/compare';

const here = import.meta.dirname;
const stub = readFileSync(join(here, 'db.test.ts'), 'utf8').match(/const SUPABASE_STUB = `([\s\S]*?)`;/)![1]!;
const O = '00000000-0000-0000-0000-00000000000a', P = '00000000-0000-0000-0000-00000000000d';
let db: PGlite;
async function as<T = Record<string, any>>(who: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [who]);
  await db.exec('set role authenticated');
  try { return (await db.query<T>(sql, params)).rows; } finally { await db.exec('reset role'); }
}
const su = async <T = Record<string, any>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const sid = async (n: string) => (await su('select id from services where name_en = $1', [n]))[0]!.id as string;
const id = () => crypto.randomUUID();
const bill = (who: string, p: object) => as(who, 'select log_visit($1::jsonb) as id', [JSON.stringify(p)]).then((r) => r[0]!.id as string);
const booking = async (advance: number) => {
  const [b] = await as(O, `insert into appointments (client_phone, client_name, day, start_time) values ('9811100001', 'Kavita', today_ist(), '15:00') returning id`);
  await as(O, `select add_advance($1, $2, 'upi')`, [b!.id, advance]);
  return b!.id as string;
};
const held = async (a: string) => (await su('select coalesce(sum(amount), 0)::int n from appointment_advances where appointment_id = $1 and not voided', [a]))[0]!.n;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(stub);
  for (const f of readdirSync(join(here, '..', 'migrations')).sort()) await db.exec(readFileSync(join(here, '..', 'migrations', f), 'utf8'));
  await su(`insert into auth.users (id) values ('${O}'), ('${P}')`);
  await su(`insert into profiles (id, display_name, username, is_owner, is_trainer, is_staff) values ('${O}', 'Namita', 'namita', true, true, false), ('${P}', 'Pooja', 'pooja', false, false, true)`);
}, 60_000);

describe('saving again after the internet dropped', () => {
  it('makes one bill, not two', async () => {
    const p = { request_id: id(), paid_cash: 350, lines: [{ service_id: await sid('Rica wax · Full arms'), price: 350, staff_id: P }] };
    const first = await bill(P, p);
    expect(await bill(P, p)).toBe(first);
    expect((await su('select count(*)::int n from visits'))[0]!.n).toBe(1);
    await expect(bill(P, { ...p, paid_cash: 0, paid_upi: 350 })).rejects.toThrow(/already saved before you changed it/);
    await expect(bill(O, p)).rejects.toThrow(/Not allowed/);
    // A refused bill leaves nothing behind, so it can be put right and saved.
    const q = { ...p, request_id: id() };
    await expect(bill(P, { ...q, paid_cash: 1 })).rejects.toThrow(/does not match/);
    expect(await bill(P, q)).not.toBe(first);
  });
  it('takes one advance and one udhaar payment', async () => {
    const a = await booking(500), r = id();
    for (let i = 0; i < 2; i++) await as(O, `select add_advance($1, 200, 'cash', $2)`, [a, r]);
    expect(await held(a)).toBe(700);
    await bill(O, { client_name: 'Asha', client_phone: '9811100009', paid_udhaar: 350, lines: [{ service_id: await sid('Rica wax · Full arms'), price: 350, staff_id: P }] });
    const u = id();
    for (let i = 0; i < 2; i++) await as(O, `select collect_udhaar_for_phone('9811100009', 100, 'cash', $1)`, [u]);
    expect((await as(O, `select sum(outstanding)::int n from udhaar_for_phone('9811100009')`))[0]!.n).toBe(250);
  });
  it('hides the parts behind it', async () => {
    for (const q of [`select log_visit_now('{}'::jsonb)`, `select first_time(gen_random_uuid(), 'x', 'x')`, 'select * from saved_once', 'select backup_all()', 'select help_feed()']) {
      await expect(as(O, q)).rejects.toThrow(/permission denied/);
    }
  });
});

describe('prices', () => {
  it('keeps staff at the menu price, with the discount for anything lower', async () => {
    const service_id = await sid('Threading · Eyebrows');
    const at = (price: number) => ({ paid_cash: price, lines: [{ service_id, price, staff_id: P }] });
    await expect(bill(P, at(0))).rejects.toThrow(/below the menu/);
    await expect(bill(P, at(29))).rejects.toThrow(/below the menu/);
    await bill(P, at(30));
    await bill(O, at(10));
    await bill(P, { ...at(30), paid_cash: 20, discount: 10, discount_note: 'Regular client' });
  });
  it('shares an agreed price over the services to the rupee', () => {
    expect(shareOut(900, [500, 700])).toEqual([375, 525]);
    expect(shareOut(1000, [1, 1, 1])).toEqual([334, 333, 333]);
    expect(shareOut(100, [0, 0])).toEqual([50, 50]);
    expect(shareOut(0, [300])).toEqual([0]);
  });
});

describe('giving an advance back', () => {
  it('returns what the bill did not use, and no more', async () => {
    const a = await booking(1000);
    await bill(O, { appointment_id: a, paid_advance: 350, lines: [{ service_id: await sid('Rica wax · Full arms'), price: 350, staff_id: P }] });
    await expect(as(O, `select return_advance($1, 651, 'cash')`, [a])).rejects.toThrow(/Only 650/);
    await expect(as(P, `select return_advance($1, 650, 'cash')`, [a])).rejects.toThrow(/Not allowed/);
    const r = id();
    for (let i = 0; i < 2; i++) await as(O, `select return_advance($1, 650, 'cash', $2)`, [a, r]);
    expect(await held(a)).toBe(350);
  });
  it('works after a cancelled booking, and the old advance cannot be cancelled too', async () => {
    const a = await booking(400);
    await as(O, `update appointments set status = 'cancelled', cancel_reason = 'x' where id = $1`, [a]);
    await as(O, `select return_advance($1, 400, 'upi')`, [a]);
    const [x] = await su('select id from appointment_advances where appointment_id = $1 and amount > 0', [a]);
    await expect(as(O, `select void_advance($1, 'x')`, [x!.id])).rejects.toThrow(/already given back/);
  });
});

describe('reminders and offers', () => {
  it('counts a service used from an offer as a visit', async () => {
    const arm = await sid('Rica wax · Full arms');
    const phone = '9811100020';
    const due = async () => (await as(O, 'select last_visit::text, visit_count, last_services from clients_due() where client_phone = $1', [phone]))[0];
    await bill(O, { client_name: 'Meena', client_phone: phone, visit_date: (await su(`select (today_ist() - 40)::text d`))[0]!.d, paid_cash: 350, lines: [{ service_id: arm, price: 350, staff_id: P }] });
    expect((await due())!.visit_count).toBe(1);
    const [o] = await su(`insert into offers (name, price) values ('Pack', 900) returning id`);
    const [c] = await su(`insert into client_offers (offer_id, client_phone, client_name, pay) values ($1, $2, 'Meena', 'start') returning id`, [o!.id, phone]);
    const [i] = await su(`insert into client_offer_items (client_offer_id, service_id, qty) values ($1, $2, 3) returning id`, [c!.id, arm]);
    const [u] = await su(`insert into client_offer_uses (item_id, staff_id, done_on) values ($1, $2, today_ist() - 5) returning id`, [i!.id, P]);
    expect(await due()).toBeUndefined();
    await su(`update client_offer_uses set done_on = today_ist() - 30 where id = $1`, [u!.id]);
    expect(await due()).toMatchObject({ visit_count: 2, last_services: 'Rica wax · Full arms' });
    await su(`update client_offer_uses set voided = true where id = $1`, [u!.id]);
    expect((await due())!.visit_count).toBe(1);
  });
});

describe('the backup', () => {
  // Not records of the business, or kept back on purpose (PINs).
  const SKIP = ['saved_once', 'staff_logins', 'receipt_counters', 'notebook_pages', 'wa_messages'];
  it('has every table, each in a fixed order', async () => {
    const all = (await su(`select tablename t from pg_tables where schemaname = 'public'`)).map((r) => r.t as string);
    expect(TABLES.map((x) => x.name).sort()).toEqual(all.filter((t) => !SKIP.includes(t)).sort());
    for (const { name, by } of TABLES) {
      const pk = (await su(`select a.attname c from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey) where i.indrelid = $1::regclass and i.indisprimary`, [`public.${name}`])).map((r) => r.c);
      expect(pk.sort(), name).toEqual([...by].sort());
      await as(O, `select ${by} from ${name} limit 1`);
    }
  });
  it('keeps the PINs out of the copy on the server', async () => {
    const [r] = await su('select backup_all() b');
    expect(Object.keys(r!.b)).toEqual(expect.arrayContaining(['appointments', 'appointment_advances', 'client_followups', 'notebook_pages']));
    expect(r!.b.staff_logins).toBeUndefined();
    expect(r!.b.visits.length).toBeGreaterThan(3);
  });
});

describe('help', () => {
  it('keeps what she asks for, once', async () => {
    const r = id();
    for (let i = 0; i < 2; i++) await as(O, `select ask_help('Edit this video', $1)`, [r]);
    await expect(as(P, `select ask_help('x')`)).rejects.toThrow(/Not allowed/);
    const rows = await as(O, 'select * from help_requests');
    expect(rows).toHaveLength(1);
    expect(await as(P, 'select * from help_requests')).toHaveLength(0);
    await as(O, 'select set_help_done($1, true)', [rows[0]!.id]);
    expect((await su('select help_feed() f'))[0]!.f).toMatchObject([{ text: 'Edit this video', status: 'Done' }]);
  });
  it('counts a repeated problem and keeps no client details', async () => {
    for (let i = 0; i < 3; i++) await as(P, `select report_problem($1, '/clients/9811100020?x=Neha')`, ['bad input for type integer: "Neha Sharma" 9811100020']);
    const [p] = await su(`select text, place, times from help_requests where kind = 'auto'`);
    expect(p).toMatchObject({ times: 3 });
    expect(JSON.stringify(p)).not.toMatch(/Neha|98111/);
    for (let i = 0; i < 30; i++) await as(P, `select report_problem($1, '/')`, [`odd ${'x'.repeat(i + 1)}`]);
    expect((await su(`select count(*)::int n from help_requests where kind = 'auto'`))[0]!.n).toBe(20);
  });
});

describe('the same notebook page photographed twice', () => {
  const e = (page: string, client: string | null, service: string, amount: number, unsure = false): Entry =>
    ({ page, client, services: [{ service, written: service }], staff: [], amount, paid: null, unsure });
  const count = (...pages: Entry[][]) => withoutRepeats(pages.map((rows) => ({ id: rows[0]!.page, rows })));
  it('counts a retaken page once', () => {
    const r = count([e('a', 'Neha', 'wax', 350), e('a', 'Asha', 'spa', 900)], [e('b', 'Neha', 'wax', 350), e('b', 'Asha', 'spa', 900)]);
    expect(r.rows).toHaveLength(2);
    expect(r.repeats).toEqual(['a']);
  });
  it('adds only the new rows when the page was filled in further', () => {
    const r = count([e('a', 'Neha', 'wax', 350)], [e('b', 'Neha', 'wax', 350), e('b', 'Asha', 'spa', 900), e('b', 'Meena', 'cut', 250)]);
    expect(r.rows.map((x) => x.client)).toEqual(['Neha', 'Asha', 'Meena']);
  });
  it('does not count a row read differently in the two photos as two', () => {
    const r = count([e('a', 'Neha', 'wax', 350), e('a', 'Asha', 'spa', 900), e('a', 'Meena', 'cut', 250)],
      [e('b', 'Neha', 'wax', 350), e('b', 'Asha', 'spa', 900), e('b', 'Meena', 'cut', 280)]);
    expect(r.rows.map((x) => x.amount)).toEqual([350, 900, 280]);
  });
  it('keeps two different pages apart, even with the same small jobs', () => {
    expect(count([e('a', null, 'brows', 30), e('a', 'Neha', 'wax', 350)], [e('b', null, 'brows', 30), e('b', 'Asha', 'spa', 900)]).rows).toHaveLength(4);
    expect(count([e('a', null, 'brows', 30)], [e('b', null, 'brows', 30)]).rows).toHaveLength(2);
  });
});

describe('the dashboard feed', () => {
  it('opens only with its own key, sent in a header', async () => {
    let handler!: (r: Request) => Promise<Response>;
    const env: Record<string, string> = { DASHBOARD_KEY: '' };
    vi.doMock('npm:@supabase/supabase-js@2', () => ({ createClient: () => ({ rpc: async () => ({ data: [{ text: 'x' }], error: null }) }) }));
    vi.stubGlobal('Deno', { serve: (h: typeof handler) => { handler = h; }, env: { get: (k: string) => env[k] ?? 'x' } });
    await import(/* @vite-ignore */ '../functions/help-feed/index.ts' as string);
    const get = async (key: string, url = 'http://x/') => (await handler(new Request(url, { headers: { 'x-dashboard-key': key } }))).status;
    expect(await get('')).toBe(404);
    env.DASHBOARD_KEY = 'd'.repeat(64);
    expect(await get('')).toBe(404);
    expect(await get('', `http://x/?key=${env.DASHBOARD_KEY}`)).toBe(404);
    expect(await get(env.DASHBOARD_KEY)).toBe(200);
  });
});
