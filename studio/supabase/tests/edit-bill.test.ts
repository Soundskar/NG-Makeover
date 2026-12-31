// Correcting a saved bill, on the same throwaway database as db.test.ts.
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';

const here = import.meta.dirname;
const stub = readFileSync(join(here, 'db.test.ts'), 'utf8').match(/const SUPABASE_STUB = `([\s\S]*?)`;/)![1]!;
const O = '00000000-0000-0000-0000-00000000000a', P = '00000000-0000-0000-0000-00000000000d', R = '00000000-0000-0000-0000-00000000000e';
let db: PGlite, arms: string, legs: string;
const su = async <T = Record<string, any>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
async function as<T = Record<string, any>>(who: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [who]);
  await db.exec('set role authenticated');
  try { return (await db.query<T>(sql, params)).rows; } finally { await db.exec('reset role'); }
}
const line = (service_id: string, price: number, x: object = {}) => ({ service_id, price, staff_id: P, ...x });
const bill = async (who: string, p: object) => (await as(who, 'select log_visit($1::jsonb) id', [JSON.stringify(p)]))[0]!.id as string;
const edit = (who: string, id: string, p: object) => as(who, 'select edit_visit($1, $2::jsonb)', [id, JSON.stringify(p)]);
const row = async (id: string) => (await su('select * from visits where id = $1', [id]))[0]!;
const lines = async (id: string) => (await su('select service_id, price, discount from visit_lines where visit_id = $1 order by sort', [id]));
const edits = (id: string) => su('select * from visit_edits where visit_id = $1 order by edited_at', [id]);
const daily = async () => {
  await db.exec('set role service_role');
  try { return (await db.query<{ f: any[][] }>(`select sheet_feed('daily') f`)).rows[0]!.f; } finally { await db.exec('reset role'); }
};

beforeAll(async () => {
  db = new PGlite();
  await db.exec(stub);
  for (const f of readdirSync(join(here, '..', 'migrations')).sort()) await db.exec(readFileSync(join(here, '..', 'migrations', f), 'utf8'));
  await su(`insert into auth.users (id) values ('${O}'), ('${P}'), ('${R}')`);
  await su(`insert into profiles (id, display_name, username, is_owner, is_staff) values ('${O}', 'Namita', 'namita', true, false), ('${P}', 'Pooja', 'pooja', false, true), ('${R}', 'Rina', 'rina', false, true)`);
  const id = async (n: string) => (await su('select id from services where name_en = $1', [n]))[0]!.id;
  arms = await id('Rica wax · Full arms'); legs = await id('Rica wax · Full legs');
}, 60_000);

it('changes the same bill, and keeps what it said before and after, also in the sheet', async () => {
  const id = await bill(P, { client_name: 'Neha', client_phone: '9811100001', paid_cash: 350, lines: [line(arms, 350)] });
  const made = await row(id);
  await edit(P, id, { client_name: 'Neha S', client_phone: '9811100002', paid_upi: 1000, discount: 100, discount_note: 'Offer',
    lines: [line(arms, 350), line(legs, 750, { shared_with: [R] })] });
  expect(await row(id)).toMatchObject({ client_name: 'Neha S', client_phone: '9811100002', total: 1000, discount: 100, paid_cash: 0, paid_upi: 1000,
    created_by: P, created_at: made.created_at, visit_date: made.visit_date, voided: false });
  expect((await lines(id)).map((l) => [l.service_id, l.price - l.discount])).toEqual([[arms, 318], [legs, 682]]);
  expect((await su('select count(*)::int n from visits'))[0]!.n).toBe(1);
  expect((await su('select count(*)::int n from visit_lines'))[0]!.n).toBe(2);
  // The new number went into the client list by itself.
  expect(await su(`select name from clients where phone = '9811100002'`)).toEqual([{ name: 'Neha S' }]);

  const [e] = await edits(id);
  expect(e).toMatchObject({ edited_by: P, before: 'Client: Neha 9811100001 | Rica wax · Full arms (Pooja) Rs 350 | Total Rs 350 | Cash 350' });
  expect(e!.after).toBe('Client: Neha S 9811100002 | Rica wax · Full arms (Pooja) Rs 350, Rica wax · Full legs (Pooja + Rina) Rs 750 | Discount Rs 100 (Offer) | Total Rs 1000 | UPI 1000');
  const [head, first] = await daily();
  expect(head!.slice(-3)).toEqual(['Status', 'Before edit', 'After edit']);
  expect(first).toHaveLength(head!.length);
  expect(first!.slice(-3)).toEqual([expect.stringMatching(/^Edited by Pooja, \d\d \w{3} \d\d:\d\d$/), e!.before, e!.after]);
  // The history has the change, and nothing about the way it was saved.
  expect((await su(`select action from audit_log where table_name = 'visits' order by id`)).map((x) => x.action)).toEqual(['insert', 'update']);
});

it('lists every edit, and nothing when nothing changed', async () => {
  const p = { paid_cash: 350, lines: [line(arms, 350)] };
  const id = await bill(P, p);
  await edit(P, id, p);
  expect(await edits(id)).toHaveLength(0);
  await edit(P, id, { ...p, paid_cash: 0, paid_card: 350 });
  await edit(O, id, { ...p, paid_cash: 300, discount: 50, discount_note: 'Offer' });
  const r = (await daily()).find((x) => String(x.at(-1)).includes('Card 350'))!;
  expect(r.at(-3).split('\n')).toHaveLength(2);
  await as(P, `select void_visit($1, 'Twice')`, [id]);
  expect((await daily()).find((x) => String(x.at(-1)).includes('Card 350'))!.at(-3)).toBe('Cancelled: Twice');
});

it('saves an edit once when it is sent twice', async () => {
  const id = await bill(P, { paid_cash: 350, lines: [line(arms, 350)] });
  const p = { request_id: crypto.randomUUID(), paid_upi: 350, lines: [line(arms, 350)] };
  await edit(P, id, p); await edit(P, id, p);
  expect(await edits(id)).toHaveLength(1);
});

it('keeps every rule of a bill, and leaves it alone when refused', async () => {
  const id = await bill(P, { paid_cash: 350, lines: [line(arms, 350)] });
  const was = [await row(id), await lines(id)];
  await expect(edit(P, id, { paid_cash: 1, lines: [line(arms, 350)] })).rejects.toThrow(/does not match/);
  await expect(edit(P, id, { paid_cash: 100, lines: [line(arms, 100)] })).rejects.toThrow(/below the menu/);
  await expect(edit(P, id, { lines: [] })).rejects.toThrow(/at least one/);
  await expect(edit(P, id, { paid_udhaar: 350, lines: [line(arms, 350)] })).rejects.toThrow(/name and phone/);
  expect([await row(id), await lines(id)]).toEqual(was);
});

it('is for the person who made it, that day; the owner any day', async () => {
  const p = { paid_cash: 350, lines: [line(arms, 350)] };
  const id = await bill(P, p);
  await expect(edit(R, id, p)).rejects.toThrow(/Not allowed/);
  await su('update visits set visit_date = today_ist() - 1 where id = $1', [id]);
  await expect(edit(P, id, p)).rejects.toThrow(/same day/);
  await edit(O, id, { ...p, paid_cash: 0, paid_upi: 350 });
  expect((await su('select visit_date = today_ist() - 1 ok, created_by from visits where id = $1', [id]))[0]).toEqual({ ok: true, created_by: P });
  await as(O, `select void_visit($1, 'x')`, [id]);
  await expect(edit(O, id, p)).rejects.toThrow(/already cancelled/);
  // The words behind it, and the list of edits, are not for employees.
  for (const q of [`select visit_words('${id}')`, `select bill_to_change('${id}')`]) await expect(as(P, q)).rejects.toThrow(/permission denied/);
  expect(await as(P, 'select * from visit_edits')).toEqual([]);
  expect((await as(O, 'select * from visit_edits')).length).toBeGreaterThan(0);
  await expect(as(O, `insert into visit_edits (visit_id, before, after) values ('${id}', 'a', 'b')`)).rejects.toThrow(/permission denied/);
});

it('stops once udhaar on it was collected', async () => {
  const p = { client_name: 'Asha', client_phone: '9811100005', paid_udhaar: 350, lines: [line(arms, 350)] };
  const id = await bill(P, p);
  await as(O, `select collect_udhaar($1, 100, 'cash')`, [id]);
  await expect(edit(P, id, p)).rejects.toThrow(/Cancel that first/);
});

it('keeps a bill joined to its booking and advance', async () => {
  const a = (await as(O, `insert into appointments (client_phone, client_name, day, start_time) values ('9811100006', 'Ritu', today_ist(), '15:00') returning id`))[0]!.id;
  await as(O, `select add_advance($1, 200, 'upi')`, [a]);
  const her = { client_name: 'Ritu', client_phone: '9811100006' };
  const id = await bill(O, { ...her, appointment_id: a, paid_advance: 200, paid_cash: 150, lines: [line(arms, 350)] });
  await edit(O, id, { ...her, paid_advance: 200, paid_cash: 550, lines: [line(legs, 750)] });
  expect(await row(id)).toMatchObject({ appointment_id: a, paid_advance: 200, total: 750 });
  expect((await su('select status, visit_id from appointments where id = $1', [a]))[0]).toEqual({ status: 'done', visit_id: id });
  await expect(edit(O, id, { ...her, paid_advance: 300, paid_cash: 450, lines: [line(legs, 750)] })).rejects.toThrow(/Only 200/);
});

it('knows an imported client, and says who is new', async () => {
  await su(`insert into clients (phone, name, notes) values ('9811100007', 'Kavita', 'Sensitive skin')`);
  const card = async (n: string) => (await as(P, 'select client_card($1) c', [n]))[0]!.c;
  expect(await card('9811100007')).toMatchObject({ known: true, first_bill: true, name: 'Kavita', notes: 'Sensitive skin' });
  expect(await card('9811100008')).toMatchObject({ known: false, first_bill: true });
  expect((await as(P, `select client_name_for_phone('9811100007') n`))[0]!.n).toBe('Kavita');
});
