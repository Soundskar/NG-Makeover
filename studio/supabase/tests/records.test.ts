// New clients, where they heard of us, discount reasons and enquiries, on the same throwaway database as db.test.ts.
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { DISCOUNT_NOTES } from '../../src/features/salon/discounts';

const here = import.meta.dirname;
const stub = readFileSync(join(here, 'db.test.ts'), 'utf8').match(/const SUPABASE_STUB = `([\s\S]*?)`;/)![1]!;
const O = '00000000-0000-0000-0000-00000000000a', P = '00000000-0000-0000-0000-00000000000d';
let db: PGlite;
let wax: string;
async function as<T = Record<string, any>>(who: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [who]);
  await db.exec('set role authenticated');
  try { return (await db.query<T>(sql, params)).rows; } finally { await db.exec('reset role'); }
}
const bill = (who: string, phone: string | null, p: object = {}) => as(who, 'select log_visit($1::jsonb) as id', [JSON.stringify({
  client_phone: phone, paid_cash: 350, lines: [{ service_id: wax, price: 350, staff_id: P }], ...p })]).then((r) => r[0]!.id as string);
const card = async (who: string, phone: string) => (await as(who, 'select client_card($1) c', [phone]))[0]!.c;
const day = `today_ist()`;
const report = async () => (await as(O, `select studio_report(${day}, ${day}) s, growth_report(${day}, ${day}) g`))[0]!;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(stub);
  for (const f of readdirSync(join(here, '..', 'migrations')).sort()) await db.exec(readFileSync(join(here, '..', 'migrations', f), 'utf8'));
  await db.query(`insert into auth.users (id) values ('${O}'), ('${P}')`);
  await db.query(`insert into profiles (id, display_name, username, is_owner, is_trainer, is_staff) values ('${O}', 'Namita', 'namita', true, true, false), ('${P}', 'Pooja', 'pooja', false, false, true)`);
  wax = (await db.query<{ id: string }>(`select id from services where name_en = 'Rica wax · Full arms'`)).rows[0]!.id;
}, 60_000);

describe('a new client, or one from before the app', () => {
  it('keeps the answers an employee takes on the bill', async () => {
    await bill(P, '9811100001', { client_name: 'Neha', came_before: false, heard_from: 'instagram' });
    expect(await card(P, '9811100001')).toMatchObject({ came_before: false, heard_from: 'instagram', first_bill: false });
    // A later bill without answers changes nothing.
    await bill(P, '9811100001');
    expect(await card(O, '9811100001')).toMatchObject({ came_before: false, heard_from: 'instagram', visits: 2 });
  });
  it('works without answers, without a phone, and refuses an unknown source', async () => {
    await bill(P, null, { came_before: false, heard_from: 'google' });
    await bill(P, '9811100002');
    expect(await card(P, '9811100002')).toMatchObject({ came_before: null, heard_from: null });
    await expect(bill(P, '9811100003', { heard_from: 'tv' })).rejects.toThrow(/heard_from/);
    expect(await card(P, '9811100003')).toMatchObject({ first_bill: true, known: false });
  });
  it('does not count an old regular as new', async () => {
    const before = (await report()).s;
    await bill(P, '9811100004', { came_before: true });
    const after = (await report()).s;
    expect(after.clients_new).toBe(before.clients_new);
    expect(after.clients_returning).toBe(before.clients_returning + 1);
  });
});

describe('why a discount was given', () => {
  it('has a code for every reason the app sends, and for older words', async () => {
    const of = async (discount_note: string) => {
      const id = await bill(O, null, { discount: 50, paid_cash: 300, discount_note });
      return (await as(O, 'select discount_reason r from visits where id = $1', [id]))[0]!.r;
    };
    for (const [code, words] of Object.entries(DISCOUNT_NOTES)) expect(await of(words)).toBe(code);
    expect(await of('दोस्त या परिवार')).toBe('family');
    expect(await of('Colour was late')).toBe('other');
    const plain = await bill(O, null);
    expect((await as(O, 'select discount_reason r from visits where id = $1', [plain]))[0]!.r).toBeNull();
  });
});

describe('enquiries', () => {
  const add = (who: string, p: Record<string, unknown>) => as(who, `insert into enquiries (${Object.keys(p)}) values (${Object.keys(p).map((_, i) => `$${i + 1}`)}) returning *`, Object.values(p)).then((r) => r[0]!);
  it('are only for the owner', async () => {
    await add(O, { name: 'Ritika', phone: '9811100005', wants: 'bridal', heard_from: 'google' });
    expect(await as(P, 'select * from enquiries')).toEqual([]);
    await expect(add(P, { name: 'X', wants: 'salon' })).rejects.toThrow(/row-level security/);
    await expect(as(P, `select growth_report(${day}, ${day})`)).rejects.toThrow(/Not allowed/);
    await expect(as(P, `select enquiry_heard_from('9811100005')`)).rejects.toThrow(/permission denied/);
  });
  it('give the source to her first bill', async () => {
    expect((await card(P, '9811100005')).heard_from).toBe('google');
    expect((await as(P, `select client_name_for_phone('9811100005') n`))[0]!.n).toBe('Ritika');
    await bill(P, '9811100005', { came_before: false });
    expect((await as(O, `select heard_from from clients where phone = '9811100005'`))[0]!.heard_from).toBe('google');
  });
  it('keep the day they were closed, and open again', async () => {
    const e = await add(O, { name: 'Anjali', wants: 'course' });
    expect([e.status, e.closed_on]).toEqual(['open', null]);
    const set = async (x: string) => (await as(O, `update enquiries set ${x} where id = $1 returning status, closed_on is not null as closed`, [e.id]))[0];
    await expect(set(`lost_reason = 'price'`)).rejects.toThrow(/check/);
    expect(await set(`status = 'lost', lost_reason = 'price'`)).toEqual({ status: 'lost', closed: true });
    expect(await set(`status = 'open', lost_reason = null`)).toEqual({ status: 'open', closed: false });
    await set(`status = 'lost', lost_reason = 'price'`);
  });
  it('are counted in the report, without the mistakes', async () => {
    await add(O, { name: 'Twice', wants: 'salon', status: 'lost', lost_reason: 'mistake' });
    await add(O, { name: 'Priya', wants: 'party', status: 'booked' });
    const { g } = await report();
    expect(g.enquiries).toEqual({ asked: 3, booked: 1, lost: 1, open: 1 });
    expect(g.lost).toEqual([{ reason: 'price', count: 1 }]);
    // New clients only, with those nobody asked at the end.
    expect(g.heard_from).toEqual([{ from: 'google', count: 1 }, { from: 'instagram', count: 1 }, { from: null, count: 1 }]);
    expect(g.discounts.find((d: { reason: string }) => d.reason === 'family')).toEqual({ reason: 'family', count: 2, amount: 100 });
  });
});
