// Runs every migration on a throwaway in-memory Postgres (PGlite) with a
// minimal stand-in for Supabase's auth schema and roles, then checks what each
// kind of user can and can't do. No Supabase project or network needed.

import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { summarizeFees } from '../../src/lib/money';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema public, auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated;
  -- Like a project created with "Automatically expose new tables" switched off:
  -- no default table rights for the API roles, so the migrations must grant
  -- everything the app needs themselves.
  alter default privileges in schema public revoke execute on functions from public;
`;

const U = {
  owner: '00000000-0000-0000-0000-00000000000a',
  trainer: '00000000-0000-0000-0000-00000000000b',
  trainer2: '00000000-0000-0000-0000-00000000000c',
  staff: '00000000-0000-0000-0000-00000000000d',
  staff2: '00000000-0000-0000-0000-00000000000e',
  gone: '00000000-0000-0000-0000-00000000000f', // deactivated staff
  outsider: '00000000-0000-0000-0000-000000000010', // signed up, no profile
} as const;
type Who = keyof typeof U | 'anon';

let db: PGlite;

/** Runs SQL as a given user, the way a request through Supabase's API would. */
async function as<T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [who === 'anon' ? '' : U[who]]);
  await db.exec(`set role ${who === 'anon' ? 'anon' : 'authenticated'}`);
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.exec('reset role');
  }
}

async function su<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}

const today = async () => (await su<{ d: string }>(`select today_ist()::text as d`))[0]!.d;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUB);
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
  }
  for (const [name, id] of Object.entries(U)) {
    await su(`insert into auth.users (id, email) values ($1, $2)`, [id, `${name}@ngstudio.invalid`]);
  }
  await su(`
    insert into profiles (id, display_name, username, is_owner, is_trainer, is_staff, active) values
      ('${U.owner}',    'Namita',  'namita',   true,  true,  false, true),
      ('${U.trainer}',  'Trainer', 'trainer',  false, true,  false, true),
      ('${U.trainer2}', 'Other',   'trainer2', false, true,  false, true),
      ('${U.staff}',    'Pooja',   'pooja',    false, false, true,  true),
      ('${U.staff2}',   'Rina',    'rina',     false, false, true,  true),
      ('${U.gone}',     'Left',    'leftjob',  false, false, true,  false)
  `);
}, 60_000);

const serviceId = async (name: string) =>
  (await su<{ id: string }>(`select id from services where name_en = $1`, [name]))[0]!.id;

const courseId = async (code: string) =>
  (await su<{ id: string }>(`select id from courses where code = $1`, [code]))[0]!.id;

describe('catalog seed', () => {
  it('has the website courses and price list', async () => {
    const [c] = await su<{ courses: number; modules: number; cats: number; services: number }>(`
      select (select count(*)::int from courses) as courses, (select count(*)::int from course_modules) as modules,
             (select count(*)::int from service_categories) as cats, (select count(*)::int from services) as services`);
    expect(c).toEqual({ courses: 4, modules: 12, cats: 11, services: 78 });
    const [combo] = await su<{ n: number }>(`select cardinality(included_course_ids) as n from courses where code = 'combo'`);
    expect(combo!.n).toBe(3);
  });
});

describe('who can see anything at all', () => {
  it('blocks anonymous visitors from everything but the keep-alive ping', async () => {
    await expect(as('anon', `select * from services`)).rejects.toThrow(/permission denied/);
    await expect(as('anon', `select log_visit('{}'::jsonb)`)).rejects.toThrow(/permission denied/);
    await expect(as('anon', `select * from enrollment_fee_status`)).rejects.toThrow(/permission denied/);
    await expect(as('anon', `select client_name_for_phone('9876543210')`)).rejects.toThrow(/permission denied/);
    expect(await as('anon', `select ping() as p`)).toEqual([{ p: 'ok' }]);
  });

  it('shows nothing to an account Mom did not create', async () => {
    expect(await as('outsider', `select * from services`)).toHaveLength(0);
    expect(await as('outsider', `select * from profiles`)).toHaveLength(0);
  });

  it('shows nothing to a deactivated account', async () => {
    expect(await as('gone', `select * from services`)).toHaveLength(0);
    await expect(as('gone', `select log_visit('{}'::jsonb)`)).rejects.toThrow(/Not allowed/);
  });

  it('stops staff from promoting themselves', async () => {
    await as('staff', `update profiles set is_owner = true where id = auth.uid()`);
    const [p] = await su<{ is_owner: boolean }>(`select is_owner from profiles where id = $1`, [U.staff]);
    expect(p!.is_owner).toBe(false);
  });
});

describe('salon log', () => {
  let visitId: string;

  it('staff log a visit; the total and catalog prices are filled in by the database', async () => {
    const wax = await serviceId('Rica wax · Full arms');
    const brows = await serviceId('Threading (eyebrows, forehead, upper lip, chin)');
    const [r] = await as<{ id: string }>('staff', `select log_visit($1::jsonb) as id`, [JSON.stringify({
      client_name: 'Asha', client_phone: '9876543210', paid_cash: 200, paid_upi: 200,
      lines: [
        { service_id: wax, price: 350, staff_id: U.staff },
        { service_id: brows, price: 50, staff_id: U.staff2 },
      ],
    })]);
    visitId = r!.id;
    const [v] = await su<{ total: number; created_by: string }>(`select total, created_by from visits where id = $1`, [visitId]);
    expect(v).toEqual({ total: 400, created_by: U.staff });
    const lines = await su<{ service_name: string; list_price: number }>(
      `select service_name, list_price from visit_lines where visit_id = $1 order by sort`, [visitId]);
    expect(lines.map((l) => l.list_price)).toEqual([350, 30]);
  });

  it('keeps notebook pages and the day\'s bills on the server', async () => {
    for (const who of ['anon', 'staff', 'owner'] as const) {
      await expect(as(who, `select * from notebook_pages`)).rejects.toThrow(/permission denied/);
      await expect(as(who, `select notebook_bills(today_ist())`)).rejects.toThrow(/permission denied/);
    }
  });

  it('staff see only their own entries; the owner sees all', async () => {
    expect(await as('staff', `select id from visits`)).toHaveLength(1);
    expect(await as('staff', `select id from visit_lines`)).toHaveLength(2);
    expect(await as('staff2', `select id from visits`)).toHaveLength(0);
    expect(await as('owner', `select id from visits`)).toHaveLength(1);
    expect(await as('trainer', `select id from visits`)).toHaveLength(0);
  });

  it('a switched-off login sees none of its own entries, even with a session still open', async () => {
    const wax = await serviceId('Rica wax · Full arms');
    const [v] = await su<{ id: string }>(
      `insert into visits (client_name, total, paid_cash, created_by) values ('Old', 350, 350, $1) returning id`, [U.gone]);
    await su(`insert into visit_lines (visit_id, service_id, service_name, list_price, price, staff_id)
              values ($1, $2, 'Rica wax', 350, 350, $3)`, [v!.id, wax, U.gone]);
    expect(await as('gone', `select id from visits`)).toHaveLength(0);
    expect(await as('gone', `select id from visit_lines`)).toHaveLength(0);
    await su(`delete from visits where id = $1`, [v!.id]);
  });

  it('rejects a payment that does not match the total', async () => {
    const wax = await serviceId('Rica wax · Full arms');
    await expect(as('staff', `select log_visit($1::jsonb)`, [JSON.stringify({
      paid_cash: 300, lines: [{ service_id: wax, price: 350, staff_id: U.staff }],
    })])).rejects.toThrow(/does not match/);
  });

  it('staff can only log for today; the owner can back-date', async () => {
    const wax = await serviceId('Rica wax · Full arms');
    const body = (d: string) => JSON.stringify({
      visit_date: d, paid_cash: 350, lines: [{ service_id: wax, price: 350, staff_id: U.staff }],
    });
    await expect(as('staff', `select log_visit($1::jsonb)`, [body('2026-01-01')])).rejects.toThrow(/only be added for today/);
    const [r] = await as<{ id: string }>('owner', `select log_visit($1::jsonb) as id`, [body('2026-01-01')]);
    expect(r!.id).toBeTruthy();
  });

  it('staff cannot write to the tables directly', async () => {
    await expect(as('staff', `insert into visits (total, paid_cash) values (100, 100)`))
      .rejects.toThrow(/row-level security/);
    await as('staff', `update visits set total = 1, paid_cash = 1, paid_upi = 0 where id = $1`, [visitId]);
    const [v] = await su<{ total: number }>(`select total from visits where id = $1`, [visitId]);
    expect(v!.total).toBe(400);
  });

  it('only the creator can cancel, and only on the same day', async () => {
    await expect(as('staff2', `select void_visit($1, 'oops')`, [visitId])).rejects.toThrow(/Not allowed/);
    await su(`update visits set visit_date = today_ist() - 1 where id = $1`, [visitId]);
    await expect(as('staff', `select void_visit($1, 'oops')`, [visitId])).rejects.toThrow(/same day/);
    await su(`update visits set visit_date = today_ist(), created_at = now() - interval '5 hours' where id = $1`, [visitId]);
    await as('staff', `select void_visit($1, 'Wrong service')`, [visitId]);
    const [v] = await su<{ voided: boolean; voided_by: string }>(`select voided, voided_by from visits where id = $1`, [visitId]);
    expect(v).toEqual({ voided: true, voided_by: U.staff });
  });

  it('fills in a known client name from the phone number', async () => {
    const [r] = await as<{ n: string }>('staff2', `select client_name_for_phone('9876543210') as n`);
    // The only visit with that phone was cancelled, so nothing comes back.
    expect(r!.n).toBeNull();
    const facial = await serviceId('Hydra facial');
    await as('staff', `select log_visit($1::jsonb)`, [JSON.stringify({
      client_name: 'Asha Verma', client_phone: '9876543210', paid_upi: 3000,
      lines: [{ service_id: facial, price: 3000, staff_id: U.staff }],
    })]);
    const [r2] = await as<{ n: string }>('staff2', `select client_name_for_phone('9876543210') as n`);
    expect(r2!.n).toBe('Asha Verma');
  });

  it('closes the day against cash logged today', async () => {
    const d = await today();
    const [c] = await as<{ expected_cash: number; upi_expected: number }>('owner',
      `select expected_cash, upi_expected from close_day($1::date, 0, true, null)`, [d]);
    // Cancelled visit doesn't count; the Hydra facial was UPI.
    expect(c).toEqual({ expected_cash: 0, upi_expected: 3000 });
    await expect(as('staff', `select close_day($1::date, 0, true, null)`, [d])).rejects.toThrow(/Not allowed/);
  });
});

describe('salon work log: discounts, udhaar, work per person', () => {
  let udhaarVisit: string;
  const log = (who: Who, p: Record<string, unknown>) =>
    as<{ id: string }>(who, `select log_visit($1::jsonb) as id`, [JSON.stringify(p)]);

  it('splits a bill discount across the services by price, to the rupee', async () => {
    const wax = await serviceId('Rica wax · Full arms');
    const brows = await serviceId('Threading (eyebrows, forehead, upper lip, chin)');
    const [r] = await log('staff', {
      client_name: 'Bargain Didi', client_phone: '9811111111', discount: 55, discount_note: 'Regular client', paid_cash: 345,
      lines: [{ service_id: wax, price: 350, staff_id: U.staff }, { service_id: brows, price: 50, staff_id: U.staff2 }],
    });
    const [v] = await su(`select total, discount, discount_note from visits where id = $1`, [r!.id]);
    expect(v).toEqual({ total: 345, discount: 55, discount_note: 'Regular client' });
    // 55 × 350/400 = 48.1 and 55 × 50/400 = 6.9: the spare rupee goes to the bigger fraction.
    const lines = await su<{ discount: number }>(`select discount from visit_lines where visit_id = $1 order by sort`, [r!.id]);
    expect(lines.map((l) => l.discount)).toEqual([48, 7]);
  });

  it('refuses a discount bigger than the bill, and a payment that ignores the discount', async () => {
    const wax = await serviceId('Rica wax · Full arms');
    const line = [{ service_id: wax, price: 350, staff_id: U.staff }];
    await expect(log('staff', { discount: 400, paid_cash: 0, lines: line })).rejects.toThrow(/more than the bill/);
    await expect(log('staff', { discount: 50, paid_cash: 350, lines: line })).rejects.toThrow(/does not match/);
  });

  it('udhaar needs a name and phone, and can be part of a payment', async () => {
    const facial = await serviceId('Hydra facial');
    const line = [{ service_id: facial, price: 3000, staff_id: U.staff }];
    await expect(log('staff', { paid_udhaar: 3000, lines: line })).rejects.toThrow(/name and phone/);
    const [r] = await log('staff', { client_name: 'Neha', client_phone: '9822222222', paid_upi: 1000, paid_udhaar: 2000, lines: line });
    udhaarVisit = r!.id;
    const [s] = await as('owner', `select udhaar, collected, outstanding from udhaar_status where visit_id = $1`, [udhaarVisit]);
    expect(s).toEqual({ udhaar: 2000, collected: 0, outstanding: 2000 });
  });

  it('staff see what a client owes, but only the owner collects it, never more than is owed', async () => {
    const owed = await as('staff2', `select visit_id, outstanding from udhaar_for_phone('9822222222')`);
    expect(owed).toEqual([{ visit_id: udhaarVisit, outstanding: 2000 }]);
    await expect(as('staff2', `select collect_udhaar($1, 500, 'cash')`, [udhaarVisit])).rejects.toThrow(/Not allowed/);
    await expect(as('trainer', `select collect_udhaar($1, 100, 'cash')`, [udhaarVisit])).rejects.toThrow(/Not allowed/);
    await expect(as('owner', `select collect_udhaar($1, 2500, 'cash')`, [udhaarVisit])).rejects.toThrow(/Only 2000/);
    await as('owner', `select collect_udhaar($1, 500, 'cash')`, [udhaarVisit]);
    const [s] = await as('owner', `select collected, outstanding from udhaar_status where visit_id = $1`, [udhaarVisit]);
    expect(s).toEqual({ collected: 500, outstanding: 1500 });
    // Only through the function, and staff never see the owner's collections.
    await expect(as('staff', `insert into udhaar_collections (visit_id, amount, mode) values ($1, 1, 'cash')`, [udhaarVisit]))
      .rejects.toThrow(/permission denied/);
    expect(await as('staff', `select id from udhaar_collections`)).toHaveLength(0);
    expect(await as('owner', `select id from udhaar_collections`)).toHaveLength(1);
  });

  it('an entry with udhaar already collected cannot be cancelled until that collection is', async () => {
    await expect(as('staff', `select void_visit($1, 'oops')`, [udhaarVisit])).rejects.toThrow(/Cancel that first/);
  });

  it('closes the day counting udhaar collected in cash as drawer cash', async () => {
    const d = await today();
    const [c] = await as('owner', `select expected_cash, upi_expected from close_day($1::date, 0, true, null)`, [d]);
    // Cash: the discounted bill 345 + udhaar collected 500. UPI: Hydra facial 3000 + Neha's 1000.
    expect(c).toEqual({ expected_cash: 845, upi_expected: 4000 });
  });

  it('each person sees the work they did, without amounts; the owner sees everyone\'s totals', async () => {
    const d = await today();
    expect(await as('staff2', `select service_name, price, discount from my_work($1::date, $1::date)`, [d])).toEqual([
      { service_name: 'Threading (eyebrows, forehead, upper lip, chin)', price: null, discount: null },
    ]);
    const rows = await as('owner',
      `select staff_id, services::int, charged::int, discount::int, net::int from work_by_staff($1::date, $1::date) order by net desc`, [d]);
    expect(rows).toEqual([
      { staff_id: U.staff, services: 3, charged: 6350, discount: 48, net: 6302 },
      { staff_id: U.staff2, services: 1, charged: 50, discount: 7, net: 43 },
    ]);
    await expect(as('staff', `select * from work_by_staff($1::date, $1::date)`, [d])).rejects.toThrow(/Not allowed/);
  });

  it('udhaar collections are cancelled by the owner, not deleted', async () => {
    const [col] = await su<{ id: string }>(`select id from udhaar_collections where visit_id = $1`, [udhaarVisit]);
    await expect(as('staff', `select void_udhaar_collection($1, 'x')`, [col!.id])).rejects.toThrow(/Not allowed/);
    await as('owner', `select void_udhaar_collection($1, 'Wrong amount')`, [col!.id]);
    const [s] = await as('owner', `select outstanding from udhaar_status where visit_id = $1`, [udhaarVisit]);
    expect(s).toEqual({ outstanding: 2000 });
    await as('staff', `select void_visit($1, 'Client changed her mind')`, [udhaarVisit]);
    expect(await as('owner', `select * from udhaar_status where visit_id = $1`, [udhaarVisit])).toHaveLength(0);
  });

  it('collects a client\'s udhaar in one go, settling her oldest entries first', async () => {
    const wax = await serviceId('Rica wax · Full arms');
    const facial = await serviceId('Hydra facial');
    const phone = '9833333333';
    const [older] = await log('owner', {
      visit_date: '2026-01-05', client_name: 'Kavya', client_phone: phone, paid_udhaar: 350,
      lines: [{ service_id: wax, price: 350, staff_id: U.staff }],
    });
    const [newer] = await log('staff', {
      client_name: 'Kavya', client_phone: phone, paid_cash: 1000, paid_udhaar: 2000,
      lines: [{ service_id: facial, price: 3000, staff_id: U.staff }],
    });
    await expect(as('staff2', `select collect_udhaar_for_phone($1, 1000, 'upi')`, [phone])).rejects.toThrow(/Not allowed/);
    await expect(as('owner', `select collect_udhaar_for_phone($1, 3000, 'upi')`, [phone])).rejects.toThrow(/Only 2350/);
    await as('owner', `select collect_udhaar_for_phone($1, 1000, 'upi')`, [phone]);
    const owed = await as('owner',
      `select visit_id, outstanding from udhaar_status where client_phone = $1 order by visit_date`, [phone]);
    expect(owed).toEqual([{ visit_id: older!.id, outstanding: 0 }, { visit_id: newer!.id, outstanding: 1350 }]);
    expect(await as('staff', `select * from udhaar_for_phone($1)`, [phone])).toHaveLength(1);
    await expect(as('trainer', `select collect_udhaar_for_phone($1, 10, 'cash')`, [phone])).rejects.toThrow(/Not allowed/);
  });
});

describe('academy', () => {
  let enrollmentId: string;
  let studentId: string;

  const admission = async (agreed: number, plan: { due_date: string; amount: number }[], trainer = U.trainer) => ({
    student: { full_name: 'Priya Singh', phone: '9123456780', source: 'Instagram' },
    details: { address: 'Gomti Nagar', guardian_name: 'R. Singh', id_last4: '1234' },
    enrollment: {
      course_id: await courseId('makeup'), start_date: '2026-10-01', expected_end_date: '2026-11-15',
      trainer_ids: [trainer], days_of_week: [1, 3, 5],
    },
    fees: { list_fee: 30000, agreed_fee: agreed, discount_note: 'Referral' },
    installments: plan,
    first_payment: { amount: 10000, mode: 'upi', paid_on: '2026-10-01' },
  });

  it('creates an admission with plan and first payment, numbering the receipt', async () => {
    const plan = [
      { due_date: '2026-10-01', amount: 10000 },
      { due_date: '2026-11-01', amount: 9000 },
      { due_date: '2026-12-01', amount: 9000 },
    ];
    const [r] = await as<{ r: { enrollment_id: string; student_id: string; receipt_no: string } }>(
      'owner', `select create_admission($1::jsonb) as r`, [JSON.stringify(await admission(28000, plan))]);
    enrollmentId = r!.r.enrollment_id;
    studentId = r!.r.student_id;
    expect(r!.r.receipt_no).toBe('NGM/26-27/0001');
    const [e] = await su<{ days_of_week: number[] }>(`select days_of_week from enrollments where id = $1`, [enrollmentId]);
    expect(e!.days_of_week).toEqual([1, 3, 5]);
  });

  it('refuses a plan that does not add up to the agreed fee', async () => {
    await expect(as('owner', `select create_admission($1::jsonb)`, [JSON.stringify(
      await admission(28000, [{ due_date: '2026-10-01', amount: 20000 }]))])).rejects.toThrow(/must add up/);
  });

  it('only the owner can admit students', async () => {
    await expect(as('trainer', `select create_admission($1::jsonb)`, [JSON.stringify(
      await admission(10000, [{ due_date: '2026-10-01', amount: 10000 }]))])).rejects.toThrow(/Not allowed/);
  });

  it('numbers receipts in order', async () => {
    const [p] = await as<{ receipt_no: string }>('owner',
      `insert into payments (enrollment_id, amount, mode, paid_on) values ($1, 5000, 'cash', '2026-10-20') returning receipt_no`,
      [enrollmentId]);
    expect(p!.receipt_no).toBe('NGM/26-27/0002');
    const [q] = await as<{ receipt_no: string }>('owner',
      `insert into payments (enrollment_id, amount, mode, paid_on) values ($1, 100, 'cash', '2027-04-02') returning receipt_no`,
      [enrollmentId]);
    expect(q!.receipt_no).toBe('NGM/27-28/0001');
  });

  it('payments can be cancelled but never edited or deleted', async () => {
    const [p] = await su<{ id: string }>(`select id from payments where receipt_no = 'NGM/27-28/0001'`);
    await expect(as('owner', `update payments set amount = 1 where id = $1`, [p!.id])).rejects.toThrow(/can't be edited/);
    await as('owner', `delete from payments where id = $1`, [p!.id]);
    expect(await su(`select id from payments where id = $1`, [p!.id])).toHaveLength(1);
    await as('owner', `update payments set voided = true, void_reason = 'Entered twice' where id = $1`, [p!.id]);
    const [v] = await su<{ voided_by: string }>(`select voided_by from payments where id = $1`, [p!.id]);
    expect(v!.voided_by).toBe(U.owner);
  });

  it('fee status in the database matches the app calculation', async () => {
    const d = await today();
    const [s] = await as<{ paid: number; balance: number; overdue_amount: number; next_due_date: string | null }>(
      'owner', `select paid, balance, overdue_amount, next_due_date::text from enrollment_fee_status where enrollment_id = $1`,
      [enrollmentId]);
    const inst = await su<{ id: string; due_date: string; amount: number }>(
      `select id, due_date::text, amount from installments where enrollment_id = $1`, [enrollmentId]);
    const pays = await su<{ amount: number; voided: boolean }>(`select amount, voided from payments where enrollment_id = $1`, [enrollmentId]);
    const js = summarizeFees(28000, inst, pays, d);
    expect(s).toEqual({
      paid: js.paid, balance: js.balance, overdue_amount: js.overdueAmount, next_due_date: js.nextDue?.date ?? null,
    });
    expect(s!.paid).toBe(15000);
  });

  it("trainers see their own students but never fees or private details", async () => {
    expect(await as('trainer', `select id from students`)).toHaveLength(1);
    expect(await as('trainer', `select id from enrollments`)).toHaveLength(1);
    expect(await as('trainer', `select * from student_details`)).toHaveLength(0);
    expect(await as('trainer', `select * from enrollment_fees`)).toHaveLength(0);
    expect(await as('trainer', `select * from payments`)).toHaveLength(0);
    expect(await as('trainer', `select * from installments`)).toHaveLength(0);
    expect(await as('trainer', `select * from enrollment_fee_status`)).toHaveLength(0);
    expect(await as('trainer2', `select id from students`)).toHaveLength(0);
    expect(await as('staff', `select id from students`)).toHaveLength(0);
  });

  it('trainers mark attendance and progress only for their own students', async () => {
    await as('trainer', `insert into attendance (enrollment_id, day, status) values ($1, '2026-10-05', 'present')`, [enrollmentId]);
    await expect(as('trainer2', `insert into attendance (enrollment_id, day, status) values ($1, '2026-10-07', 'present')`,
      [enrollmentId])).rejects.toThrow(/row-level security/);
    const [m] = await su<{ id: string }>(`select id from course_modules where title_en = 'Eye Makeup'`);
    await as('trainer', `insert into module_progress (enrollment_id, module_id, status, rating) values ($1, $2, 'done', 4)`,
      [enrollmentId, m!.id]);
    expect(await as('trainer', `select * from module_progress`)).toHaveLength(1);
    // Trainers can't move students between slots or change the course.
    await as('trainer', `update enrollments set notes = 'x' where id = $1`, [enrollmentId]);
    const [e] = await su<{ notes: string | null }>(`select notes from enrollments where id = $1`, [enrollmentId]);
    expect(e!.notes).toBeNull();
  });

  it('records history that only the owner can read', async () => {
    expect((await as('owner', `select id from audit_log where table_name = 'payments'`)).length).toBeGreaterThanOrEqual(3);
    expect(await as('staff', `select id from audit_log`)).toHaveLength(0);
    expect(await as('trainer', `select id from audit_log`)).toHaveLength(0);
    expect(studentId).toBeTruthy();
  });
});

describe('reports and call-backs', () => {
  const log = (who: Who, p: Record<string, unknown>) =>
    as<{ id: string }>(who, `select log_visit($1::jsonb) as id`, [JSON.stringify(p)]);
  const daysAgo = async (n: number) => (await su<{ d: string }>(`select (today_ist() - $1::int)::text as d`, [n]))[0]!.d;

  interface Report {
    salon: Record<string, number>;
    by_day: { day: string; salon: number; fees: number; visits: number }[];
    top_services: { name: string; count: number; amount: number }[];
    by_staff: { staff_id: string; count: number; amount: number }[];
    clients_new: number;
    clients_returning: number;
    udhaar: { given: number; collected: number };
  }

  it('reports a period: totals, each day, top services, new and returning clients', async () => {
    const thread = await serviceId('Threading (eyebrows, forehead, upper lip, chin)');
    const facial = await serviceId('Hydra facial');
    // Rekha came before the period and once inside it; Meera is new.
    await log('owner', { visit_date: '2026-02-01', client_name: 'Rekha', client_phone: '9844444444', paid_cash: 50,
      lines: [{ service_id: thread, price: 50, staff_id: U.staff }] });
    await log('owner', { visit_date: '2026-02-10', client_name: 'Rekha', client_phone: '9844444444', paid_cash: 50,
      lines: [{ service_id: thread, price: 50, staff_id: U.staff }] });
    await log('owner', { visit_date: '2026-02-11', client_name: 'Meera', client_phone: '9855555555', discount: 300, discount_note: 'Offer',
      paid_upi: 2000, paid_udhaar: 700, lines: [{ service_id: facial, price: 3000, staff_id: U.staff2 }] });

    const [{ r }] = await as<{ r: Report }>('owner', `select studio_report('2026-02-10', '2026-02-12') as r`);
    expect(r.salon).toEqual({ billed: 2750, visits: 2, discount: 300, cash: 50, upi: 2000, card: 0, udhaar: 700, advance: 0, clients: 2, no_phone: 0 });
    expect(r.by_day.map((d) => [d.day, d.salon, d.visits])).toEqual([['2026-02-10', 50, 1], ['2026-02-11', 2700, 1], ['2026-02-12', 0, 0]]);
    expect(r.top_services[0]).toEqual({ name: 'Hydra facial', count: 1, amount: 2700 });
    expect(r.by_staff).toEqual([{ staff_id: U.staff2, count: 1, amount: 2700 }, { staff_id: U.staff, count: 1, amount: 50 }]);
    expect([r.clients_new, r.clients_returning]).toEqual([1, 1]);
    expect(r.udhaar).toEqual({ given: 700, collected: 0 });
    await expect(as('staff', `select studio_report('2026-02-10', '2026-02-12')`)).rejects.toThrow(/Not allowed/);
  });

  it('lists clients due for a visit, and hides them once reminded or if they said no', async () => {
    const thread = await serviceId('Threading (eyebrows, forehead, upper lip, chin)');
    const bridal = await serviceId('Bridal makeup · Airbrush');
    const line = (s: string, price: number) => [{ service_id: s, price, staff_id: U.staff }];
    await log('owner', { visit_date: await daysAgo(30), client_name: 'Due Didi', client_phone: '9866666666', paid_cash: 50, lines: line(thread, 50) });
    await log('owner', { visit_date: await daysAgo(10), client_name: 'Recent', client_phone: '9877777777', paid_cash: 50, lines: line(thread, 50) });
    await log('owner', { visit_date: await daysAgo(60), client_name: 'Bride', client_phone: '9888888888', paid_cash: 20000, lines: line(bridal, 20000) });

    const ours = `client_phone in ('9866666666', '9877777777', '9888888888', '9844444444')`;
    const due = () => as<{ client_phone: string }>('owner',
      `select client_phone, client_name, last_services, visit_count, due_on::text from clients_due() where ${ours} order by client_phone`);
    // Threading comes back after 21 days: 30 days ago is due, 10 days ago isn't; bridal never.
    // Rekha's last threading was in February, so she is due too.
    expect(await due()).toEqual([
      { client_phone: '9844444444', client_name: 'Rekha', last_services: 'Threading (eyebrows, forehead, upper lip, chin)', visit_count: 2, due_on: '2026-03-03' },
      { client_phone: '9866666666', client_name: 'Due Didi', last_services: 'Threading (eyebrows, forehead, upper lip, chin)', visit_count: 1, due_on: await daysAgo(9) },
    ]);
    await as('owner', `insert into client_followups (client_phone, kind) values ('9866666666', 'reminded'), ('9844444444', 'stop')`);
    expect(await due()).toEqual([]);
    await expect(as('staff', `select * from clients_due()`)).rejects.toThrow(/Not allowed/);
    await expect(as('staff', `insert into client_followups (client_phone, kind) values ('1', 'stop')`)).rejects.toThrow(/row-level security/);
  });
});

describe('reminders for each service', () => {
  const daysAgo = async (n: number) => (await su<{ d: string }>(`select (today_ist() - $1::int)::text as d`, [n]))[0]!.d;
  const visit = async (phone: string, ago: number, ...names: string[]) => as('owner', `select log_visit($1::jsonb)`, [JSON.stringify({
    visit_date: await daysAgo(ago), client_name: 'Test', client_phone: phone, paid_cash: names.length * 100,
    lines: await Promise.all(names.map(async (n) => ({ service_id: await serviceId(n), price: 100, staff_id: U.staff }))),
  })]);
  const due = async (phone: string) => (await as<{ due: { name_en: string; days: number; own_gap: boolean }[] }>('owner',
    `select due from clients_due() where client_phone = $1`, [phone]))[0]?.due.map((d) => [d.name_en, d.days, d.own_gap]);

  it('follows eyebrows and facials separately', async () => {
    await visit('9700000001', 10, 'Threading · Eyebrows', 'Hydra facial');
    expect(await due('9700000001')).toEqual([['Threading · Eyebrows', 7, false]]);
    await visit('9700000002', 31, 'Threading · Eyebrows', 'Hydra facial');
    expect(await due('9700000002')).toEqual([['Threading · Eyebrows', 7, false], ['Hydra facial', 30, false]]);
  });
  it('uses her own gap once she has come three times', async () => {
    for (const ago of [54, 32, 12]) await visit('9700000003', ago, 'Threading · Eyebrows'); // every 20 to 22 days
    expect(await due('9700000003')).toBeUndefined();
    for (const ago of [66, 44, 22]) await visit('9700000004', ago, 'Threading · Eyebrows');
    expect(await due('9700000004')).toEqual([['Threading · Eyebrows', 22, true]]);
  });
  it('takes one facial or arm wax for another', async () => {
    await visit('9700000005', 40, 'Hydra facial', 'Rica wax · Full arms');
    await visit('9700000005', 5, 'Korean Hydra facial', 'Simple wax · Full arms');
    expect(await due('9700000005')).toBeUndefined();
  });
  it('lets go of a service she has stopped taking, and waits after a visit', async () => {
    await visit('9700000006', 100, 'Hydra facial');
    await visit('9700000006', 8, 'Threading · Eyebrows');
    expect(await due('9700000006')).toEqual([['Threading · Eyebrows', 7, false]]);
    await visit('9700000007', 40, 'Hydra facial');
    await visit('9700000007', 1, 'Threading · Eyebrows');
    expect(await due('9700000007')).toBeUndefined();
  });
});

describe('clients, bookings and reviews', () => {
  const log = (who: Who, p: Record<string, unknown>) =>
    as<{ id: string }>(who, `select log_visit($1::jsonb) as id`, [JSON.stringify(p)]);
  const dayFromToday = async (n: number) => (await su<{ d: string }>(`select (today_ist() + $1::int)::text as d`, [n]))[0]!.d;
  const book = async (who: Who, phone: string, name: string, day: string, services: string[], text: string) =>
    (await as<{ id: string }>(who, `insert into appointments (client_phone, client_name, day, start_time, service_ids, services_text)
       values ($1, $2, $3, '11:00', $4::uuid[], $5) returning id`, [phone, name, day, `{${services.join(',')}}`, text]))[0]!.id;

  it('keeps one card per client; staff see notes but never past visits or money, and not the list', async () => {
    // Rekha was logged twice (₹50 each) in the reports tests.
    expect(await su(`select name from clients where phone = '9844444444'`)).toEqual([{ name: 'Rekha' }]);
    await as('owner', `update clients set notes = 'Sensitive skin', birth_day = 12, birth_month = 3 where phone = '9844444444'`);
    const [{ c }] = await as<{ c: Record<string, unknown> }>('staff', `select client_card('9844444444') as c`);
    expect(c).toMatchObject({ name: 'Rekha', notes: 'Sensitive skin', known: true, first_bill: false, birth_day: 12, birth_month: 3 });
    for (const k of ['spent', 'visits', 'last_visit', 'last_services', 'next_booking']) expect(c).not.toHaveProperty(k);
    expect((await as<{ c: object }>('owner', `select client_card('9844444444') as c`))[0]!.c).toMatchObject({ visits: 2 });
    expect(await as('staff', `select * from clients`)).toHaveLength(0);
    await expect(as('staff', `select * from client_list()`)).rejects.toThrow(/Not allowed/);
    expect(await as('owner', `select visit_count, spent::int from client_list() where phone = '9844444444'`))
      .toEqual([{ visit_count: 2, spent: 100 }]);
    expect((await as<{ c: unknown }>('trainer', `select client_card('9844444444') as c`))[0]!.c).toBeNull();
  });

  it('books a client, takes an advance, and takes it off the bill', async () => {
    const facial = await serviceId('Hydra facial');
    const wax = await serviceId('Rica wax · Full arms');
    const appt = await book('owner', '9899999999', 'Bride To Be', await dayFromToday(1), [facial], 'Hydra facial');
    // Booking her made her a client.
    expect(await su(`select name from clients where phone = '9899999999'`)).toEqual([{ name: 'Bride To Be' }]);
    await as('owner', `select add_advance($1, 1000, 'upi')`, [appt]);

    // For now bookings are the owner's alone: staff can't see, make or take money on them.
    await expect(book('staff', '9899999998', 'Walk In', await dayFromToday(1), [facial], 'Hydra facial'))
      .rejects.toThrow(/row-level security/);
    await expect(as('staff', `select add_advance($1, 100, 'cash')`, [appt])).rejects.toThrow(/Not allowed/);
    expect(await as('staff', `select id from appointments`)).toHaveLength(0);
    expect(await as('staff', `select id from appointment_advances`)).toHaveLength(0);
    const card = async (who: Who) =>
      (await as<{ c: { next_booking: unknown } }>(who, `select client_card('9899999999') as c`))[0]!.c.next_booking;
    expect(await card('staff')).toBeUndefined();
    expect(await card('owner')).toMatchObject({ id: appt, services: 'Hydra facial' });

    const bill = (advance: number, cash: number) => log('owner', {
      appointment_id: appt, paid_advance: advance, paid_cash: cash, client_name: 'Bride To Be', client_phone: '9899999999',
      lines: [{ service_id: facial, price: 3000, staff_id: U.staff }],
    });
    await expect(bill(1500, 1500)).rejects.toThrow(/Only 1000/);
    const [{ id: visit }] = await bill(1000, 2000);
    expect(await su(`select status, visit_id from appointments where id = $1`, [appt])).toEqual([{ status: 'done', visit_id: visit }]);
    await expect(bill(1000, 2000)).rejects.toThrow(/already closed/);

    // The advance is now part of a bill: it can't be cancelled on its own.
    const [adv] = await su<{ id: string }>(`select id from appointment_advances where appointment_id = $1`, [appt]);
    await expect(as('owner', `select void_advance($1, 'x')`, [adv!.id])).rejects.toThrow(/used in the bill/);
    // Cancelling the entry reopens the booking, advance and all.
    await as('owner', `select void_visit($1, 'Wrong client')`, [visit]);
    expect(await su(`select status, visit_id from appointments where id = $1`, [appt])).toEqual([{ status: 'booked', visit_id: null }]);

    await expect(log('staff', { paid_advance: 100, paid_cash: 250, lines: [{ service_id: wax, price: 350, staff_id: U.staff }] }))
      .rejects.toThrow(/must come from a booking/);
    await expect(as('staff', `insert into appointment_advances (appointment_id, amount, mode) values ($1, 5, 'cash')`, [appt]))
      .rejects.toThrow(/permission denied/);
    expect(await as('trainer', `select id from appointments`)).toHaveLength(0);
  });

  it('counts advances taken in cash in the day close, and in reports', async () => {
    const d = await today();
    const close = async () =>
      (await as<{ expected_cash: number }>('owner', `select expected_cash from close_day($1::date, 0, true, null)`, [d]))[0]!.expected_cash;
    const before = await close();
    const appt = await book('owner', '9898989898', 'Advance Ji', await dayFromToday(3), [], 'Engagement makeup');
    await as('owner', `select add_advance($1, 700, 'cash')`, [appt]);
    expect(await close()).toBe(before + 700);
    const [{ r }] = await as<{ r: { advances: number; bookings: { total: number } } }>('owner', `select studio_report($1::date, $1::date) as r`, [d]);
    expect(r.advances).toBe(1700);
  });

  it('call-backs skip a client who already has a booking; review requests are remembered', async () => {
    const thread = await serviceId('Threading (eyebrows, forehead, upper lip, chin)');
    await log('owner', { visit_date: await dayFromToday(-30), client_name: 'Booked Didi', client_phone: '9812121212',
      paid_cash: 50, lines: [{ service_id: thread, price: 50, staff_id: U.staff }] });
    const isDue = async () => (await as('owner', `select 1 from clients_due() where client_phone = '9812121212'`)).length === 1;
    expect(await isDue()).toBe(true);
    await book('owner', '9812121212', 'Booked Didi', await dayFromToday(2), [thread], 'Threading');
    expect(await isDue()).toBe(false);

    await as('staff', `select mark_review_asked('9812121212')`);
    expect(await su(`select review_asked_on = today_ist() as ok from clients where phone = '9812121212'`)).toEqual([{ ok: true }]);
    await expect(as('trainer', `select mark_review_asked('9812121212')`)).rejects.toThrow(/Not allowed/);
  });
});

describe('salon improvements', () => {
  const DAY = '2026-03-03';
  const log = (who: Who, p: Record<string, unknown>) =>
    as<{ id: string }>(who, `select log_visit($1::jsonb) as id`, [JSON.stringify(p)]);

  it('needs a reason for every discount', async () => {
    const wax = await serviceId('Rica wax · Full arms');
    const bill = { discount: 50, paid_cash: 300, lines: [{ service_id: wax, price: 350, staff_id: U.staff }] };
    await expect(log('staff', bill)).rejects.toThrow(/reason for the discount/);
    await expect(log('owner', { ...bill, discount_note: '  ' })).rejects.toThrow(/reason for the discount/);
  });

  it('holds staff, but not the owner, to the discount limit', async () => {
    const wax = await serviceId('Simple wax · Underarms'); // ₹100
    const bill = (discount: number) => ({
      discount, discount_note: 'Offer', paid_cash: 100 - discount, lines: [{ service_id: wax, price: 100, staff_id: U.staff }],
    });
    await as('owner', `update settings set staff_discount_limit = 10`);
    try {
      await expect(log('staff', bill(11))).rejects.toThrow(/up to 10%/);
      const [s] = await log('staff', bill(10));
      await as('staff', `select void_visit($1, 'test')`, [s!.id]);
      const [o] = await log('owner', bill(100));
      await as('owner', `select void_visit($1, 'test')`, [o!.id]);
    } finally {
      await as('owner', `update settings set staff_discount_limit = null`);
    }
  });

  it('keeps shared services apart from each person\'s own work', async () => {
    const wax = await serviceId('Rica wax · Full arms');
    const legs = await serviceId('Rica wax · Full legs');
    await log('owner', {
      visit_date: DAY, paid_cash: 1100,
      lines: [
        { service_id: wax, price: 350, staff_id: U.staff },
        { service_id: legs, price: 750, staff_id: U.staff, shared_with: [U.staff2, U.staff2, U.staff] },
      ],
    });
    const rows = await as('owner', `select staff_id, services::int, net::int, shared_services::int, shared_net::int
      from work_by_staff($1::date, $1::date) order by net desc`, [DAY]);
    expect(rows).toEqual([
      { staff_id: U.staff, services: 1, net: 350, shared_services: 1, shared_net: 750 },
      { staff_id: U.staff2, services: 0, net: 0, shared_services: 1, shared_net: 750 },
    ]);
    const mine = await as('staff2', `select service_name, staff_ids from my_work($1::date, $1::date)`, [DAY]);
    expect(mine).toEqual([{ service_name: 'Rica wax · Full legs', staff_ids: [U.staff, U.staff2] }]);
    const [rep] = await as<{ r: { by_staff: unknown; shared: unknown } }>('owner', `select studio_report($1::date, $1::date) as r`, [DAY]);
    expect(rep!.r.by_staff).toEqual([{ staff_id: U.staff, count: 1, amount: 350 }]);
    expect(rep!.r.shared).toEqual({ count: 1, amount: 750 });
  });

  it('refuses a shared service with someone who has left', async () => {
    const wax = await serviceId('Rica wax · Full arms');
    await expect(log('owner', {
      paid_cash: 350, lines: [{ service_id: wax, price: 350, staff_id: U.staff, shared_with: [U.gone] }],
    })).rejects.toThrow(/Unknown staff/);
  });

  it('splits threading into four and hides the old item', async () => {
    const rows = await su(`select name_en, active, price_min, price_max, rebook_days from services where name_en like 'Threading%' order by sort, name_en`);
    const part = (n: string) => ({ name_en: `Threading · ${n}`, active: true, price_min: 30, price_max: 50, rebook_days: n === 'Eyebrows' ? 7 : 21 });
    expect(rows.filter((r) => r.active)).toEqual(['Eyebrows', 'Forehead', 'Upper lip', 'Chin'].map(part));
    expect(rows.filter((r) => !r.active)).toHaveLength(1);
  });
});

describe('google sheet of records', () => {
  /** Runs as the server, the way the sheet-feed Edge Function does. */
  const feed = async (tab: string) => {
    await db.exec('set role service_role');
    try {
      return (await db.query<{ f: unknown[][] }>(`select sheet_feed($1) as f`, [tab])).rows[0]!.f;
    } finally {
      await db.exec('reset role');
    }
  };

  it('is for the server only, never for a login', async () => {
    await expect(as('owner', `select sheet_feed('students')`)).rejects.toThrow(/permission denied/);
    await expect(as('anon', `select sheet_feed('clients')`)).rejects.toThrow(/permission denied/);
    await expect(feed('passwords')).rejects.toThrow(/Unknown tab/);
  });

  it('gives each tab a header and its rows', async () => {
    const students = await feed('students');
    expect(students[0]![0]).toBe('Student');
    expect(students.length).toBeGreaterThan(1);

    const daily = await feed('daily');
    expect(daily[0]).toContain('Entered by');
    const types = new Set(daily.slice(1).map((r) => r[2]));
    expect(types).toContain('Salon');
    expect(types).toContain('Fee');
    expect(types).toContain('Udhaar collected');
    expect(types).toContain('Booking advance');
    expect(JSON.stringify(daily)).toContain('Rica wax · Full legs (Pooja + Rina)');
    // Phones keep a space so the sheet treats them as text.
    expect(daily.slice(1).some((r) => typeof r[4] === 'string' && /^\d{5} \d{5}$/.test(r[4]))).toBe(true);

    const monthly = await feed('monthly');
    const month = (await su<{ m: string }>(`select to_char(today_ist(), 'Mon YYYY') as m`))[0]!.m;
    expect(monthly[1]![0]).toBe(month);
    expect(Number(monthly[1]![1])).toBeGreaterThan(0);

    const clients = await feed('clients');
    expect(clients[0]![0]).toBe('Phone');
    expect(clients.length).toBeGreaterThan(1);

    const employees = await feed('employees');
    expect(employees.slice(1).map((r) => r[0])).toContain('Namita');
    expect(JSON.stringify(employees)).not.toMatch(/pin|password/i);
  });
});

describe('offers', () => {
  interface Card { id: string; state: string; paid: number; due: number | null; pay: string; details: string | null; phone: string | null; payments: { id: string }[]; items: { id: string; name_en: string; qty: number; used: number; uses: { id: string }[] }[] }
  const board = async (who: Who) => (await as<{ b: { id: string; name: string; live: boolean; price: number | null; clients: Card[] }[] }>(who, 'select offers_board() as b'))[0]!.b;
  const make = async (p: object, who: Who = 'owner') => (await as<{ id: string }>(who, 'select save_offer($1::jsonb) as id', [JSON.stringify(p)]))[0]!.id;
  const join = async (offer: string, phone: string, price: number | null, paid: number, who: Who = 'owner') =>
    (await as<{ id: string }>(who, 'select join_offer($1, $2, $3, $4, $5) as id', [offer, phone, 'Offer Test', price, paid]))[0]!.id;
  const card = async (id: string, who: Who = 'owner') => (await board(who)).flatMap((o) => o.clients).find((c) => c.id === id)!;
  let facials: string;
  let first: string;

  it('keeps each offer with its own settings, menu services and own words together', async () => {
    const arms = await serviceId('Rica wax · Full arms');
    facials = await make({ name: 'Winter pack', price: 3000, pay: 'visits', details: 'Only Monday to Friday', valid_days: 60,
      items: [{ service_id: arms, qty: 2 }, { label: 'Free hair wash', qty: 1 }] });
    const discount = await make({ name: 'Colour week', price: null, details: '20% off', items: [{ label: '20% off hair colour', qty: 1 }] });
    const all = await board('owner');
    expect(all.find((o) => o.id === facials)).toMatchObject({ price: 3000, pay: 'visits', details: 'Only Monday to Friday', live: true });
    expect(all.find((o) => o.id === discount)!.price).toBeNull();
    await expect(make({ name: 'Empty', price: 1, items: [] })).rejects.toThrow(/at least one/);
    await expect(make({ name: 'Both', price: 1, items: [{ service_id: arms, label: 'x', qty: 1 }] })).rejects.toThrow(/check constraint/);
    await expect(make({ name: 'Mine', price: 1, items: [{ label: 'x', qty: 1 }] }, 'staff')).rejects.toThrow(/Not allowed/);
  });

  it('counts what is paid and what is left, and never takes too much', async () => {
    first = await join(facials, '9811155501', null, 1000);
    expect(await card(first)).toMatchObject({ paid: 1000, due: 2000, state: 'going', pay: 'visits' });
    await expect(as('owner', 'select pay_offer($1, 2001)', [first])).rejects.toThrow(/more than what is left/);
    await as('staff', 'select pay_offer($1, 500)', [first]);
    // She sees her own payment, not what the client has paid before or owes.
    expect(await card(first, 'staff')).toMatchObject({ price: null, paid: null, due: null, payments: [{ amount: 500 }] });
    expect((await card(first, 'staff')).payments).toHaveLength(1);
    const paid = (await card(first)).payments;
    expect(paid.length).toBe(2);
    await expect(as('staff', 'select undo_offer_payment($1)', [paid[0]!.id])).rejects.toThrow(/Not allowed/);
    await as('staff', 'select undo_offer_payment($1)', [paid[1]!.id]);
    expect((await card(first)).due).toBe(2000);
    await expect(join(facials, '9811155501', null, 0)).rejects.toThrow(/already on this offer/);
    await expect(join(facials, '9811155502', 100, 0, 'staff')).rejects.toThrow(/Only the owner/);
    await expect(join(facials, '9811155502', null, 5000)).rejects.toThrow(/more than what is left/);
    expect((await board('owner')).find((o) => o.id === facials)!.clients.length).toBe(1);
  });

  it('counts services done, and changing the offer leaves her promise alone', async () => {
    await make({ id: facials, name: 'Winter pack', price: 9000, pay: 'start', details: 'New rules', items: [{ label: 'Something else', qty: 1 }] });
    const c = await card(first);
    expect(c).toMatchObject({ due: 2000, pay: 'visits', details: 'Only Monday to Friday' });
    expect(c.items.map((i) => [i.name_en, i.qty])).toEqual([['Rica wax · Full arms', 2], ['Free hair wash', 1]]);
    const use = (item: string, who: Who = 'staff') => as(who, 'select use_offer($1, $2)', [item, U.staff]);
    await use(c.items[0]!.id); await use(c.items[0]!.id);
    await expect(use(c.items[0]!.id)).rejects.toThrow(/already done/);
    await use(c.items[1]!.id);
    expect(await card(first)).toMatchObject({ state: 'finished', due: 2000 });
    // She may still owe after the last visit.
    await as('owner', 'select pay_offer($1, 2000)', [first]);
    expect((await card(first)).due).toBe(0);
    await as('staff', 'select undo_offer_use($1)', [(await card(first)).items[1]!.uses[0]!.id]);
    expect((await card(first)).state).toBe('going');
  });

  it('hides numbers from staff, tables from everyone but the owner, and the sheet from every login', async () => {
    expect(await card(first, 'staff')).toMatchObject({ phone: null, price: null, paid: null, due: null, pay: 'visits', payments: [], details: 'Only Monday to Friday' });
    expect((await card(first, 'staff')).items).toEqual((await card(first)).items);
    expect((await board('staff')).map((o) => o.price)).toEqual((await board('owner')).map((o) => o.price));
    expect(await as('staff', 'select * from client_offer_payments')).toEqual([]);
    await expect(as('owner', 'insert into client_offer_payments (client_offer_id, amount) values ($1, 5)', [first])).rejects.toThrow(/permission denied/);
    await expect(as('trainer', 'select offers_board()')).rejects.toThrow(/Not allowed/);
    await expect(as('anon', 'select offers_board()')).rejects.toThrow(/permission denied/);
    await expect(as('owner', 'select sheet_offers()')).rejects.toThrow(/permission denied/);
    await db.exec('set role service_role');
    const sheet = (await db.query<{ f: unknown[][] }>('select sheet_offers() as f')).rows[0]!.f;
    await db.exec('reset role');
    const [head, ...lines] = sheet;
    expect(lines.length).toBe(2);
    expect(lines.every((l) => l.length === head!.length)).toBe(true);
    expect(lines.map((l) => l[head!.indexOf('Paid')])).toEqual([3000, null]);
  });

  it('stops a closed offer for new clients, and takes a client off', async () => {
    await make({ id: facials, name: 'Winter pack', price: 9000, active: false, items: [{ label: 'x', qty: 1 }] });
    await expect(join(facials, '9811155503', null, 0)).rejects.toThrow(/not running/);
    await expect(as('staff', 'select cancel_client_offer($1)', [first])).rejects.toThrow(/Not allowed/);
    await as('owner', 'select cancel_client_offer($1)', [first]);
    expect((await card(first)).state).toBe('cancelled');
    await expect(as('owner', 'select pay_offer($1, 1)', [first])).rejects.toThrow(/over/);
  });
});

describe('membership cards', () => {
  interface M { id: string; card_no: string; state: string; renewed: boolean; starts_on: string; ends_on: string | null; phone: string | null; discount_percent: number | null; price: number }
  const all = async (who: Who = 'owner') => (await as<{ b: { id: string; name: string; members: M[] }[] }>(who, 'select memberships_board() as b'))[0]!.b.flatMap((c) => c.members);
  const card = async (p: object, who: Who = 'owner') => (await as<{ id: string }>(who, 'select save_card_type($1::jsonb) as id', [JSON.stringify(p)]))[0]!.id;
  const give = async (type: string, phone: string, extra: { price?: number; no?: string; renew?: boolean } = {}, who: Who = 'owner') =>
    (await as<{ id: string }>(who, 'select give_membership($1, $2, $3, $4, $5, $6) as id', [type, phone, 'Card Test', extra.price ?? null, extra.no ?? null, extra.renew ?? false]))[0]!.id;
  const one = async (id: string) => (await all()).find((m) => m.id === id)!;
  const day = async (n: number) => (await su<{ d: string }>('select (today_ist() + $1::int)::text as d', [n]))[0]!.d;
  let gold: string;
  let first: string;

  it('gives one card per client, and a number of its own', async () => {
    gold = await card({ name: 'Gold', price: 2000, valid_days: 365, discount_percent: 10, benefits: 'Free threading' });
    await expect(card({ name: 'X', price: 1 }, 'staff')).rejects.toThrow(/Not allowed/);
    first = await give(gold, '9811166601');
    expect(await one(first)).toMatchObject({ state: 'active', price: 2000, discount_percent: 10, starts_on: await today(), ends_on: await day(364) });
    expect((await one(first)).card_no).toMatch(/^NG-\d{4}$/);
    await expect(give(gold, '9811166601')).rejects.toThrow(/already has a card/);
    await expect(give(gold, '9811166602', { no: (await one(first)).card_no.toLowerCase() })).rejects.toThrow(/another client/);
    await expect(give(gold, '9811166602', { price: 5 }, 'staff')).rejects.toThrow(/Only the owner/);
    expect((await one(await give(gold, '9811166602', { no: 'VIP 7' }, 'staff'))).card_no).toBe('VIP 7');
  });

  it('renews without losing days, keeps the number, and only once', async () => {
    const next = await give(gold, '9811166601', { renew: true });
    expect(await one(next)).toMatchObject({ state: 'upcoming', starts_on: await day(365), card_no: (await one(first)).card_no });
    expect((await one(first)).renewed).toBe(true);
    await expect(give(gold, '9811166601', { renew: true })).rejects.toThrow(/already has a card/);
    await as('owner', 'select cancel_membership($1)', [next]);
    expect((await one(first)).renewed).toBe(false);
  });

  it('shows her card on the bill, with what she took it for, only while it is valid', async () => {
    const now = async (who: Who) => (await as<{ m: { discount_percent: number; card_type: string } | null }>(who, `select client_membership('9811166601') as m`))[0]!.m;
    await card({ id: gold, name: 'Gold', price: 2500, valid_days: 365, discount_percent: 5 });
    expect(await now('staff')).toMatchObject({ card_type: 'Gold', discount_percent: 10 });
    expect(await now('trainer')).toBeNull();
    await su(`update memberships set starts_on = today_ist() - 400, ends_on = today_ist() - 1 where id = $1`, [first]);
    expect(await now('staff')).toBeNull();
    expect((await one(first)).state).toBe('expired');
    // Ended: the new one starts today and keeps her number.
    expect(await one(await give(gold, '9811166601'))).toMatchObject({ state: 'active', starts_on: await today(), card_no: (await one(first)).card_no });
  });

  it('keeps numbers from staff, and the tables from direct changes', async () => {
    expect((await all('staff')).every((m) => m.phone === null)).toBe(true);
    expect(await as('staff', 'select * from memberships')).toEqual([]);
    await expect(as('owner', `update memberships set price = 0`)).rejects.toThrow(/permission denied/);
    await expect(as('anon', `select client_membership('9811166601')`)).rejects.toThrow(/permission denied/);
    await expect(as('staff', 'select cancel_membership($1)', [first])).rejects.toThrow(/Not allowed/);
  });
});

describe('the business sheet', () => {
  const tab = async (name: string) => {
    await db.exec('set role service_role');
    try { return (await db.query<{ f: unknown[][] }>('select sheet_business($1) as f', [name])).rows[0]!.f; } finally { await db.exec('reset role'); }
  };
  it('is for the server only', async () => {
    await expect(as('owner', `select sheet_business('client_data')`)).rejects.toThrow(/permission denied/);
    await expect(tab('passwords')).rejects.toThrow(/Unknown tab/);
  });
  it.each(['client_data', 'birthdays', 'prices', 'card_types', 'members', 'offer_list', 'offers'])('%s has a header and full rows', async (name) => {
    await su(`update clients set birth_day = 29, birth_month = 2 where phone = '9811166601'`);
    const [head, ...lines] = await tab(name);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((l) => l.length === head!.length)).toBe(true);
  });
  it('puts each client\'s birthday and card in her row, and leaves bill-only lines out of the prices', async () => {
    const [head, ...lines] = await tab('client_data');
    const her = lines.find((l) => l[1] === '98111 66601')!;
    expect(her[head!.indexOf('Birthday')]).toBe('29 Feb');
    expect(her[head!.indexOf('Membership card')]).toBe('Gold');
    expect(head!.slice(-4)).toEqual(['Average bill', 'Days since last visit', 'Old or new', 'Heard from']);
    const days = (await tab('birthdays')).slice(1).map((l) => Number(l[1]));
    expect(days).toEqual([...days].sort((a, b) => a - b));
    expect(days.every((d) => d >= 0 && d <= 366)).toBe(true);
    const prices = await tab('prices');
    expect(prices.length - 1).toBe(76);
  });
});

describe('work done and daily turnover', () => {
  const tab = async (name: string) => {
    await db.exec('set role service_role');
    try { return (await db.query<{ f: (string | number | null)[][] }>('select sheet_work($1) as f', [name])).rows[0]!.f; } finally { await db.exec('reset role'); }
  };
  const n = async (q: string) => Number((await su<{ n: string }>(q))[0]!.n);
  it('is for the server only', async () => {
    await expect(as('owner', `select sheet_work('work')`)).rejects.toThrow(/permission denied/);
    await expect(as('anon', `select sheet_work('turnover')`)).rejects.toThrow(/permission denied/);
    await expect(tab('passwords')).rejects.toThrow(/Unknown tab/);
  });
  it('has one row per service, without cancelled bills', async () => {
    const [head, ...rows] = await tab('work');
    expect(rows).toHaveLength(await n(`select count(*) n from visit_lines l join visits v on v.id = l.visit_id where not v.voided`));
    const at = head!.indexOf('Amount');
    expect(rows.reduce((s, r) => s + Number(r[at]), 0)).toBe(await n(`select sum(total) n from visits where not voided`));
    expect(rows.some((r) => r[head!.indexOf('Done with')])).toBe(true);
  });
  it('adds up each day, and every rupee of work belongs to someone', async () => {
    const [head, ...rows] = await tab('turnover');
    expect(rows.length).toBeGreaterThan(0);
    const c = (r: (string | number | null)[], k: string) => Number(r[head!.indexOf(k)]);
    for (const r of rows) {
      expect(r).toHaveLength(head!.length);
      expect(c(r, 'Total received')).toBe(c(r, 'Salon sales') - c(r, 'Udhaar given') - c(r, 'Advance used') + c(r, 'Udhaar collected') + c(r, 'Booking advances') + c(r, 'Academy fees'));
      expect(r.slice(head!.indexOf('Work done together')).reduce<number>((s, x) => s + Number(x), 0)).toBe(c(r, 'Salon sales'));
    }
    // The day's cash count, for each day that was closed.
    const at = head!.indexOf('Cash counted');
    expect(head!.slice(at, at + 3)).toEqual(['Cash counted', 'Cash difference', 'UPI checked']);
    for (const k of await su<{ day: string; n: number; d: number }>(`select day::text, counted_cash n, counted_cash - expected_cash d from day_closings`)) {
      const r = rows.find((x) => x[0] === k.day);
      if (r) expect([r[at], r[at + 1]]).toEqual([k.n, k.d]);
    }
    expect(rows.reduce((s, r) => s + c(r, 'Academy fees'), 0)).toBe(await n(`select coalesce(sum(amount), 0) n from payments where not voided`));
  });
});

describe('login list', () => {
  it('lists employees for the server only, and never an owner', async () => {
    await su(`insert into staff_logins (user_id, pin) values ($1, '123456')`, [U.staff]);
    for (const who of ['owner', 'staff', 'anon'] as const) {
      await expect(as(who, `select * from staff_logins`)).rejects.toThrow(/permission denied/);
      await expect(as(who, `select sheet_logins()`)).rejects.toThrow(/permission denied/);
    }
    const rows = async () => {
      await db.exec('set role service_role');
      try { return (await db.query<{ f: string[][] }>('select sheet_logins() as f')).rows[0]!.f; } finally { await db.exec('reset role'); }
    };
    const list = await rows();
    expect(list.find((r) => r[1] === 'pooja')).toEqual(['Pooja', 'pooja', '123456', 'Salon', 'On', null, await today()]);
    expect(list.find((r) => r[1] === 'rina')![4]).toBe('No password yet');
    expect(list.some((r) => r[1] === 'namita')).toBe(false);

    await su(`update profiles set is_owner = true where id = $1`, [U.staff]);
    expect(await su(`select 1 from staff_logins where user_id = $1`, [U.staff])).toHaveLength(0);
    await su(`update profiles set is_owner = false where id = $1`, [U.staff]);
  });
});
