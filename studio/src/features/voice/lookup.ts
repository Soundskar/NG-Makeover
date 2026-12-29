import { enquiries as enquiryRows } from '../enquiries/data';
import { helpRequests } from '../help/data';
import { notebookDay } from '../salon/notebook';
import { isCurrent as cardCurrent, membershipsBoard } from '../memberships/data';
import { isCurrent, isOpen, offersBoard } from '../offers/data';
import { addDays, daysUntilBirthday, todayIST, weekdayOf } from '../../lib/dates';
import { isScheduledOn } from '../../lib/schedule';
import { must, supabase } from '../../lib/supabase';
import { chats, chatsOf, forHer } from './chats';
import { closestNames, sameName } from './names';

// What the voice assistant can look up. It runs on her phone with her own login,
// so it sees what she can see and nothing more. It only reads: nothing in this
// file may add, change or delete anything.

export type Row = Record<string, any>;
export interface LookupArgs { from?: string; to?: string; name?: string }
interface Asked { from: string; to: string; name: string; today: string; dated: boolean }

const PAGE = 1000;
/** Long lists are cut here, and the answer says so, so it never passes off a part as the whole. */
const SHOW = 40;

/** Every row of a query. Supabase hands out at most 1,000 at a time. */
export async function all(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<Row[]> {
  const out: Row[] = [];
  for (;;) {
    const rows = must(await page(out.length, out.length + PAGE - 1)) as Row[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}
const rpc = async (fn: string, args?: Row) => must(await supabase.rpc(fn, args)) as unknown;

/** Leaves out empty fields, so the answer is short and quick to speak. */
function tidy(o: Row): Row {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)));
}
function listed(rows: Row[], key = 'items'): Row {
  return { count: rows.length, [key]: rows.slice(0, SHOW).map(tidy), ...(rows.length > SHOW && { note: `Only the first ${SHOW} of ${rows.length} are listed. Say so.` }) };
}
const total = (rows: Row[], k: string) => rows.reduce((s, r) => s + (r[k] ?? 0), 0);
export const hhmm = (t: string | null | undefined) => t?.slice(0, 5);
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export async function people(): Promise<Row[]> {
  return all((a, b) => supabase.from('profiles').select('*').order('id').range(a, b));
}
const namer = (team: Row[]) => (id: string | null) => (id ? team.find((p) => p.id === id)?.display_name as string | undefined : undefined);

// ---------- salon ----------

async function bookings({ from, to, name }: Asked) {
  const [team, rows] = await Promise.all([
    people(),
    all((a, b) => supabase.from('appointments').select('*').gte('day', from).lte('day', to).order('day').order('start_time').order('id').range(a, b)),
  ]);
  const who = namer(team);
  const ids = rows.map((r) => r.id as string);
  const advances = ids.length && ids.length <= 200
    ? must(await supabase.from('appointment_advances').select('*').in('appointment_id', ids).eq('voided', false)) as Row[] : [];
  const hits = rows.filter((r) => !name || sameName(name, r.client_name) || sameName(name, who(r.staff_id)));
  return {
    from, to, still_to_come: hits.filter((r) => r.status === 'booked').length,
    ...listed(hits.map((r) => ({
      day: r.day, time: hhmm(r.start_time), minutes: r.duration_minutes, client: r.client_name, phone: r.client_phone,
      services: r.services_text, staff: who(r.staff_id), quoted_price: r.quoted,
      advance_paid: total(advances.filter((x) => x.appointment_id === r.id), 'amount') || null,
      status: r.status, reminder_sent: r.reminded_on, cancel_reason: r.cancel_reason, note: r.note,
    })), 'bookings'),
    ...(name && !hits.length && { similar_names: closestNames(name, rows.map((r) => r.client_name)) }),
  };
}

/** The same figures as the Reports screen. */
async function sales({ from, to }: Asked) {
  const [team, r, g] = await Promise.all([people(), rpc('studio_report', { p_from: from, p_to: to }) as Promise<Row>, rpc('growth_report', { p_from: from, p_to: to }) as Promise<Row>]);
  const who = namer(team);
  const byDay = (r.by_day ?? []) as Row[];
  return {
    from, to, total_income: r.salon.billed + r.fees.collected,
    salon: r.salon, academy_fees: r.fees, services_done: r.services,
    clients_new: r.clients_new, clients_returning: r.clients_returning,
    new_clients_heard_from: (g.heard_from as Row[]).map((x) => ({ from: x.from ?? 'not asked', clients: x.count })), discounts_by_reason: g.discounts,
    top_services: r.top_services,
    by_staff_work_done_alone: (r.by_staff as Row[]).map((s) => ({ staff: who(s.staff_id), services: s.count, amount: s.amount })),
    done_together: r.shared, udhaar: r.udhaar, booking_advances: r.advances, bookings: r.bookings,
    new_admissions: r.admissions, attendance: r.attendance,
    ...(byDay.length > 1 && byDay.length <= 62 && { by_day: byDay.filter((d) => d.salon || d.fees) }),
  };
}

async function bills({ from, to, name }: Asked) {
  const [team, rows] = await Promise.all([
    people(),
    all((a, b) => supabase.from('visits').select('*, visit_lines(*)').gte('visit_date', from).lte('visit_date', to)
      .order('created_at', { ascending: false }).order('id').range(a, b)),
  ]);
  const hits = rows.filter((v) => !name || sameName(name, v.client_name) || v.client_phone === name
    || (v.visit_lines as Row[]).some((l) => [l.staff_id, ...(l.shared_with ?? [])].some((id) => sameName(name, namer(team)(id)))));
  const good = hits.filter((v) => !v.voided);
  return { from, to, total_of_these: total(good, 'total'), cancelled: hits.length - good.length, ...listed(hits.map((v) => bill(v, team)), 'bills') };
}

function bill(v: Row, team: Row[]): Row {
  const who = namer(team);
  return tidy({
    day: v.visit_date, client: v.client_name, phone: v.client_phone, total: v.total,
    cash: v.paid_cash || null, upi: v.paid_upi || null, card: v.paid_card || null, udhaar: v.paid_udhaar || null, from_advance: v.paid_advance || null,
    discount: v.discount || null, discount_reason: v.discount_note, note: v.note, made_by: who(v.created_by),
    services: (v.visit_lines as Row[]).map((l) => tidy({
      service: l.service_name, price: l.price, staff: [l.staff_id, ...(l.shared_with ?? [])].map(who).filter(Boolean).join(' + '),
    })),
    cancelled: v.voided ? v.void_reason : null,
  });
}

async function staff({ from, to, name }: Asked) {
  const [team, work] = await Promise.all([people(), rpc('work_by_staff', { p_from: from, p_to: to }) as Promise<Row[]>]);
  const hits = team.filter((p) => !name || sameName(name, p.display_name));
  return {
    from, to,
    team: hits.map((p) => {
      const w = work.find((x) => x.staff_id === p.id);
      return tidy({
        name: p.display_name, phone: p.phone, working_here: p.active,
        roles: [p.is_owner && 'owner', p.is_trainer && 'trainer', p.is_staff && 'salon staff'].filter(Boolean).join(', '),
        services_alone: w?.services ?? 0, amount_alone: w?.net ?? 0, discount_given: w?.discount ?? 0,
        services_with_others: w?.shared_services ?? 0, amount_with_others: w?.shared_net ?? 0,
      });
    }),
    note: 'Work done with others is not counted for commission. Staff attendance and salary are not kept in the app.',
    ...(name && !hits.length && { similar_names: team.map((p) => p.display_name) }),
  };
}

async function clients({ name, today }: Asked) {
  const rows = await all((a, b) => supabase.rpc('client_list').order('phone').range(a, b));
  const digits = name.replace(/\D/g, '');
  if (!name) {
    return {
      total_clients: rows.length,
      came_most: [...rows].sort((a, b) => b.visit_count - a.visit_count).slice(0, 10).map((c) => ({ name: c.name, visits: c.visit_count, spent: c.spent })),
      spent_most: [...rows].sort((a, b) => b.spent - a.spent).slice(0, 10).map((c) => ({ name: c.name, visits: c.visit_count, spent: c.spent })),
      birthdays_in_7_days: rows.filter((c) => c.birth_day && c.birth_month && daysUntilBirthday(c.birth_day, c.birth_month, today) <= 7)
        .map((c) => ({ name: c.name, day: c.birth_day, month: c.birth_month })),
    };
  }
  const hits = rows.filter((c) => (digits.length >= 4 ? c.phone.includes(digits) : sameName(name, c.name)));
  if (!hits.length) return { found: 0, similar_names: closestNames(name, rows.map((c) => c.name)) };
  if (hits.length > 3) return { found: hits.length, ask: 'Several match. Ask her which one.', ...listed(hits.map((c) => ({ name: c.name, phone: c.phone, last_visit: c.last_visit })), 'clients') };
  const team = await people();
  return {
    found: hits.length,
    clients: await Promise.all(hits.map(async (c) => {
      const [card, visits, owed] = await Promise.all([
        rpc('client_card', { p_phone: c.phone }) as Promise<Row | null>,
        supabase.from('visits').select('*, visit_lines(*)').eq('client_phone', c.phone).eq('voided', false).order('created_at', { ascending: false }).limit(8).then((r) => must(r) as Row[]),
        supabase.from('udhaar_status').select('*').eq('client_phone', c.phone).then((r) => must(r) as Row[]),
      ]);
      return tidy({
        name: c.name, phone: c.phone, visits: c.visit_count, spent: c.spent, first_visit: c.first_visit, last_visit: c.last_visit,
        udhaar_left: total(owed, 'outstanding'), notes: card?.notes, birthday: c.birth_day ? `${c.birth_day}/${c.birth_month}` : null,
        next_booking: card?.next_booking && { day: card.next_booking.day, time: hhmm(card.next_booking.time), services: card.next_booking.services },
        heard_about_us_from: card?.heard_from, came_before_the_app: card?.came_before,
        latest_bills: visits.map((v) => bill(v, team)),
      });
    })),
  };
}

async function callBack({ name }: Asked) {
  const rows = (await rpc('clients_due') as Row[]).filter((c) => !name || sameName(name, c.client_name));
  return listed(rows.map((c) => ({
    client: c.client_name, phone: c.client_phone, last_visit: c.last_visit, last_reminded: c.last_reminded,
    due_for: (c.due as Row[]).map((d) => tidy({ service: d.name_en, last_done: d.done_on, [d.own_gap ? 'she_usually_comes_every_days' : 'usual_gap_days']: d.days })),
  })), 'clients_due_for_a_visit');
}

async function udhaar({ name }: Asked) {
  const rows = (await all((a, b) => supabase.from('udhaar_status').select('*').order('visit_date').order('visit_id').range(a, b)))
    .filter((u) => u.outstanding > 0 && (!name || sameName(name, u.client_name) || u.client_phone === name));
  return {
    total_left: total(rows, 'outstanding'), people: new Set(rows.map((u) => u.client_phone ?? u.client_name)).size,
    ...listed(rows.map((u) => ({ client: u.client_name, phone: u.client_phone, since: u.visit_date, given: u.udhaar, paid_back: u.collected || null, left: u.outstanding })), 'udhaar'),
  };
}

async function dayClosing({ from, to }: Asked) {
  const rows = await all((a, b) => supabase.from('day_closings').select('*').gte('day', from).lte('day', to).order('day', { ascending: false }).range(a, b));
  return {
    from, to,
    ...listed(rows.map((c) => ({
      day: c.day, cash_expected: c.expected_cash, cash_counted: c.counted_cash, cash_difference: c.counted_cash - c.expected_cash,
      upi_expected: c.upi_expected, upi_checked: c.upi_checked, note: c.note,
    })), 'closed_days'),
  };
}

// ---------- academy ----------

async function academy() {
  const [team, students, enrollments, courses, slots, fees] = await Promise.all([
    people(),
    all((a, b) => supabase.from('students').select('*').order('full_name').order('id').range(a, b)),
    all((a, b) => supabase.from('enrollments').select('*').order('start_date').order('id').range(a, b)),
    all((a, b) => supabase.from('courses').select('*').order('sort').order('id').range(a, b)),
    all((a, b) => supabase.from('time_slots').select('*').order('start_time').order('id').range(a, b)),
    all((a, b) => supabase.from('enrollment_fee_status').select('*').order('enrollment_id').range(a, b)),
  ]);
  const who = namer(team);
  const slotOf = (id: string | null) => {
    const s = slots.find((x) => x.id === id);
    return s ? `${hhmm(s.start_time)}-${hhmm(s.end_time)}` : undefined;
  };
  return { who, students, enrollments, courses, slots, fees, slotOf,
    courseOf: (id: string) => courses.find((c) => c.id === id)?.name_en as string | undefined,
    studentOf: (id: string) => students.find((s) => s.id === id)?.full_name as string | undefined };
}

async function students({ name }: Asked) {
  const A = await academy();
  const count = (s: string) => A.students.filter((x) => x.status === s).length;
  const brief = (s: Row) => ({
    name: s.full_name, phone: s.phone, status: s.status, joined: s.joined_on,
    courses: A.enrollments.filter((e) => e.student_id === s.id).map((e) => A.courseOf(e.course_id)).join(', '),
  });
  if (!name) return { studying_now: count('active'), completed: count('completed'), left: count('left'), ...listed(A.students.filter((s) => s.status === 'active').map(brief), 'studying') };
  const hits = A.students.filter((s) => sameName(name, s.full_name));
  if (!hits.length) return { found: 0, similar_names: closestNames(name, A.students.map((s) => s.full_name)) };
  if (hits.length > 3) return { found: hits.length, ask: 'Several match. Ask her which one.', ...listed(hits.map(brief), 'students') };

  const mine = A.enrollments.filter((e) => hits.some((s) => s.id === e.student_id));
  const ids = mine.map((e) => e.id as string);
  const details = must(await supabase.from('student_details').select('*').in('student_id', hits.map((s) => s.id))) as Row[];
  const [attendance, progress, payments, installments, modules] = ids.length ? await Promise.all([
    all((a, b) => supabase.from('attendance').select('*').in('enrollment_id', ids).order('day', { ascending: false }).order('enrollment_id').range(a, b)),
    all((a, b) => supabase.from('module_progress').select('*').in('enrollment_id', ids).order('enrollment_id').order('module_id').range(a, b)),
    all((a, b) => supabase.from('payments').select('*').in('enrollment_id', ids).eq('voided', false).order('paid_on', { ascending: false }).order('id').range(a, b)),
    all((a, b) => supabase.from('installment_status').select('*').in('enrollment_id', ids).order('due_date').order('id').range(a, b)),
    all((a, b) => supabase.from('course_modules').select('*').order('sort').order('id').range(a, b)),
  ]) : [[], [], [], [], []];
  return {
    found: hits.length,
    students: hits.map((s) => {
      const d = details.find((x) => x.student_id === s.id);
      return tidy({
        ...brief(s), notes: s.notes, heard_from: s.source, birthday: d?.dob, address: d?.address,
        guardian: d?.guardian_name, guardian_phone: d?.guardian_phone, emergency_contact: d?.emergency_contact,
        courses: mine.filter((e) => e.student_id === s.id).map((e) => {
          const f = A.fees.find((x) => x.enrollment_id === e.id);
          const came = attendance.filter((x) => x.enrollment_id === e.id);
          const n = (st: string) => came.filter((x) => x.status === st).length;
          const done = progress.filter((x) => x.enrollment_id === e.id);
          const course = A.courses.find((c) => c.id === e.course_id);
          const syllabus = modules.filter((m) => [e.course_id, ...(course?.included_course_ids ?? [])].includes(m.course_id));
          const topics = (st: string) => syllabus.filter((m) => done.some((x) => x.module_id === m.id && x.status === st)).map((m) => m.title_en);
          return tidy({
            course: course?.name_en, status: e.status, started: e.start_date, should_end: e.expected_end_date, notes: e.notes,
            days: (e.days_of_week as number[]).map((x) => DAYS[x]).join(', '), time: A.slotOf(e.slot_id), trainers: (e.trainer_ids as string[]).map(A.who).filter(Boolean),
            attendance: { present: n('present'), absent: n('absent'), leave: n('leave'), last_marked: came.slice(0, 5).map((x) => ({ day: x.day, status: x.status })) },
            syllabus: { topics: syllabus.length, finished: topics('done'), learning_now: topics('learning') },
            fees: f && tidy({ agreed: f.agreed_fee, paid: f.paid, left: f.balance, overdue: f.overdue_amount, overdue_since: f.oldest_overdue_date, next_due: f.next_due_date, next_amount: f.next_due_amount }),
            installments_left: installments.filter((i) => i.enrollment_id === e.id && i.remaining > 0).map((i) => ({ due: i.due_date, left: i.remaining })),
            payments: payments.filter((p) => p.enrollment_id === e.id).map((p) => ({ day: p.paid_on, amount: p.amount, by: p.mode })),
          });
        }),
      });
    }),
  };
}

async function fees({ name, today, from, to, dated }: Asked) {
  const A = await academy();
  const rows = A.fees.filter((f) => f.balance > 0 && f.enrollment_status !== 'left' && (!name || sameName(name, A.studentOf(f.student_id))));
  const line = (f: Row) => ({
    student: A.studentOf(f.student_id), phone: A.students.find((s) => s.id === f.student_id)?.phone, course: A.courseOf(f.course_id),
    left: f.balance, overdue: f.overdue_amount || null, overdue_since: f.oldest_overdue_date, next_due: f.next_due_date, next_amount: f.next_due_amount,
  });
  const overdue = rows.filter((f) => f.overdue_amount > 0);
  const paid = dated ? (await all((a, b) => supabase.from('payments').select('*').gte('paid_on', from).lte('paid_on', to).eq('voided', false).order('paid_on').order('id').range(a, b)))
    .map((p): Row => ({ ...p, student: A.studentOf(A.enrollments.find((e) => e.id === p.enrollment_id)?.student_id) })).filter((p) => !name || sameName(name, p.student)) : [];
  return {
    total_left_to_collect: total(rows, 'balance'), overdue_total: total(rows, 'overdue_amount'), overdue_students: overdue.length,
    due_in_next_7_days: rows.filter((f) => f.next_due_date && f.next_due_date <= addDays(today, 7)).map((f) => tidy(line(f))),
    ...listed([...overdue, ...rows.filter((f) => !(f.overdue_amount > 0))].map(line), 'students_who_owe'),
    ...(dated && { received: { from, to, total: total(paid, 'amount'), ...listed(paid.map((p) => ({ day: p.paid_on, student: p.student, amount: p.amount, by: p.mode, receipt: p.receipt_no })), 'payments') } }),
  };
}

/** Who comes to class on a day, and how the slots are filled. */
async function classes({ from }: Asked) {
  const [A, marks, holidays, settings] = await Promise.all([
    academy(),
    all((a, b) => supabase.from('attendance').select('*').eq('day', from).order('enrollment_id').range(a, b)),
    supabase.from('holidays').select('*').eq('day', from).then((r) => must(r) as Row[]),
    supabase.from('settings').select('*').then((r) => must(r) as Row[]),
  ]);
  const closed = holidays[0]?.name ?? (settings[0]?.weekly_off === weekdayOf(from) ? 'Weekly off' : null);
  const due = closed ? [] : A.enrollments.filter((e) => isScheduledOn(e as Parameters<typeof isScheduledOn>[0], from));
  const extra = A.enrollments.filter((e) => marks.some((m) => m.enrollment_id === e.id) && !due.includes(e));
  const line = (e: Row) => ({
    student: A.studentOf(e.student_id), course: A.courseOf(e.course_id), time: A.slotOf(e.slot_id), trainers: (e.trainer_ids as string[]).map(A.who).filter(Boolean),
    attendance: marks.find((m) => m.enrollment_id === e.id)?.status ?? 'not marked yet',
  });
  const n = (st: string) => marks.filter((m) => m.status === st).length;
  return tidy({
    day: from, weekday: DAYS[weekdayOf(from)], closed, expected: due.length, present: n('present'), absent: n('absent'), leave: n('leave'),
    not_marked: due.filter((e) => !marks.some((m) => m.enrollment_id === e.id)).length,
    slots: A.slots.filter((s) => s.active).map((s) => ({ time: A.slotOf(s.id), seats: s.seats, coming: due.filter((e) => e.slot_id === s.id).length })),
    ...listed([...due, ...extra].map(line), 'students'),
  });
}

// ---------- the studio ----------

async function prices({ name }: Asked) {
  const [cats, services, courses] = await Promise.all([
    all((a, b) => supabase.from('service_categories').select('*').order('sort').order('id').range(a, b)),
    all((a, b) => supabase.from('services').select('*').eq('active', true).order('sort').order('id').range(a, b)),
    all((a, b) => supabase.from('courses').select('*').eq('active', true).order('sort').order('id').range(a, b)),
  ]);
  const words = name.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (...t: (string | undefined)[]) => words.every((w) => t.join(' ').toLowerCase().includes(w));
  const catOf = (s: Row) => cats.find((c) => c.id === s.category_id)?.name_en as string | undefined;
  const price = (s: Row) => (s.price_min && s.price_max ? `${s.price_min} to ${s.price_max}` : s.is_variable ? `from ${s.price}` : s.price);
  const found = services.filter((s) => has(s.name_en, s.name_hi, catOf(s)));
  // Not capped: the whole menu is short, and a price must never be missing from it.
  return {
    services: (found.length ? found : services).map((s) => ({ service: s.name_en, category: catOf(s), price: price(s) })),
    courses: courses.map((c) => ({ course: c.name_en, fee: c.list_fee, months: c.duration_months })),
    ...(name && !found.length && { note: 'No service matched those words, so this is the full menu.' }),
  };
}

async function studio({ today }: Asked) {
  const [settings, holidays, slots] = await Promise.all([
    supabase.from('settings').select('*').then((r) => must(r) as Row[]),
    supabase.from('holidays').select('*').gte('day', today).order('day').then((r) => must(r) as Row[]),
    supabase.from('time_slots').select('*').eq('active', true).order('start_time').then((r) => must(r) as Row[]),
  ]);
  const s = settings[0] ?? {};
  return tidy({
    name: s.studio_name, phone: s.studio_phone, weekly_off: s.weekly_off == null ? null : DAYS[s.weekly_off], last_backup: s.last_backup_at,
    largest_staff_discount_percent: s.staff_discount_limit, coming_holidays: holidays, class_times: slots.map((x) => ({ from: hhmm(x.start_time), to: hhmm(x.end_time), seats: x.seats })),
  });
}

/** Who changed what: the History screen. */
async function changes({ from, to, name }: Asked) {
  const [team, rows] = await Promise.all([
    people(),
    all((a, b) => supabase.from('audit_log').select('*').gte('at', `${from}T00:00:00+05:30`).lt('at', `${addDays(to, 1)}T00:00:00+05:30`)
      .order('at', { ascending: false }).order('id').range(a, b)),
  ]);
  const who = namer(team);
  const plain = (k: string, v: unknown) => !/(^|_)(id|ids|by|at)$/.test(k) && k !== 'shared_with' && k !== 'id_last4' && (v === null || typeof v !== 'object');
  const hits = rows.filter((r) => !name || sameName(name, who(r.actor)));
  return {
    from, to,
    ...listed(hits.map((r) => {
      const before = (r.old_data ?? {}) as Row;
      const after = (r.new_data ?? {}) as Row;
      const keys = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k] && plain(k, after[k] ?? before[k]));
      return { when: r.at, who: who(r.actor), what: r.table_name, action: r.action, changed: Object.fromEntries(keys.slice(0, 8).map((k) => [k, r.old_data && r.new_data ? `${before[k]} -> ${after[k]}` : after[k] ?? before[k]])) };
    }), 'changes'),
  };
}

/** One look at the whole day, for "aaj kya hai?". */
async function today(a: Asked) {
  const day = { ...a, name: '', from: a.today, to: a.today };
  const [b, s, f, c, u, due, cl] = await Promise.all([bookings(day), sales(day), fees({ ...day, dated: false }), classes(day), udhaar(day), callBack(day), clients(day)]);
  return {
    day: a.today, weekday: DAYS[weekdayOf(a.today)], bookings: b, income_so_far: { total: s.total_income, salon: s.salon, academy_fees: s.academy_fees },
    classes: { closed: c.closed, expected: c.expected, not_marked: c.not_marked, present: c.present, absent: c.absent },
    fees_overdue: { students: f.overdue_students, amount: f.overdue_total, most: (f as Row).students_who_owe.filter((x: Row) => x.overdue).slice(0, 3).map((x: Row) => ({ student: x.student, overdue: x.overdue })) }, udhaar_left: { people: u.people, amount: u.total_left, oldest: (u as Row).udhaar.slice(0, 3).map((x: Row) => ({ client: x.client, left: x.left, since: x.since })) },
    clients_to_remind: { count: due.count, first: ((due as Row).clients_due_for_a_visit as Row[]).slice(0, 4).map((x) => ({ client: x.client, due_for: x.due_for })) }, birthdays_in_7_days: (cl as Row).birthdays_in_7_days,
  };
}

/** Offers with something still going on: who is on them, what is done and what is left. */
async function offers({ name }: Asked) {
  const rows = (await offersBoard()).filter(isOpen);
  const going = rows.flatMap((o) => o.clients.filter(isCurrent).map((c) => ({
    client: c.name, offer: o.name, price: c.price, paid: c.paid, still_to_pay: c.due, rules: c.details, joined: c.joined_on, use_before: c.valid_till,
    includes: c.items.map((i) => ({ what: i.name_en, times: i.qty, done: i.used, left: i.qty - i.used })),
  })));
  return {
    offers: rows.map((o) => ({ offer: o.name, price: o.price, how_clients_pay: o.price ? { start: 'all at the start', visits: 'a part at each visit', other: 'another way, see rules' }[o.pay] : null, rules: o.details, last_day_to_join: o.ends_on, days_to_use: o.valid_days, clients_can_join: o.live, includes: o.items.map((i) => ({ what: i.name_en, times: i.qty })) })),
    ...listed(going.filter((c) => !name || sameName(name, c.client) || c.offer.toLowerCase().includes(name.toLowerCase())), 'clients_on_offers'),
  };
}

/** Kinds of membership card, and who holds one. */
async function memberships({ name, today }: Asked) {
  const cards = await membershipsBoard();
  const digits = name.replace(/\D/g, '');
  const members = cards.flatMap((c) => c.members.filter((m) => cardCurrent(m)
    && (!name || sameName(name, m.name) || m.card_no.toLowerCase() === name.toLowerCase() || (digits.length >= 4 && m.phone?.includes(digits)) || c.name.toLowerCase().includes(name.toLowerCase())))
    .map((m) => ({ client: m.name, card: c.name, card_no: m.card_no, status: m.state, starts: m.starts_on, valid_till: m.ends_on, discount_percent: m.discount_percent, benefits: m.benefits })));
  const soon = addDays(today, 30);
  return {
    cards: cards.filter((c) => c.active).map((c) => ({ card: c.name, price: c.price, valid_days: c.valid_days, discount_percent: c.discount_percent, benefits: c.benefits, members_now: c.members.filter((m) => m.state === 'active').length })),
    ending_in_30_days: members.filter((m) => m.status === 'active' && m.valid_till && m.valid_till <= soon).map((m) => ({ client: m.client, valid_till: m.valid_till })),
    ...listed(members, 'members'),
  };
}

/** The evening check: where the notebook and the bills differ. */
async function notebook({ from }: Asked) {
  const [d, team] = await Promise.all([notebookDay(from), supabase.from('profiles').select('id, display_name')]);
  const names = new Map((must(team) as { id: string; display_name: string }[]).map((p) => [p.id, p.display_name]));
  const who = (ids: string[]) => ids.map((id) => names.get(id) ?? '?');
  return {
    day: from, photos: d.pages.length, photos_not_read_yet: d.pages.filter((p) => p.status === 'waiting').length,
    matching: d.items.filter((i) => i.state === 'match').length,
    ...listed(d.items.filter((i) => i.state !== 'match').map((i) => ({
      problem: { only_book: 'in the notebook, not in the app', only_app: 'in the app, not in the notebook', different: 'different', unsure: 'hard to read', match: '' }[i.state],
      client: i.client, services: i.services, staff: who(i.staff), amount: i.amount,
      differences: i.diffs.map((x) => (x.what === 'staff' ? { what: 'staff', notebook: who(x.book), app: who(x.app) } : x)),
    })), 'to_look_at'),
  };
}

/** People who asked. Open ones always; with dates, everyone who asked between them. */
async function enquiries({ from, to, name, dated }: Asked) {
  const [open, booked, lost] = await Promise.all([enquiryRows('open'), enquiryRows('booked'), enquiryRows('lost')]);
  const every = [...open, ...booked, ...lost.filter((e) => e.lost_reason !== 'mistake')];
  const hits = every.filter((e) => (name ? sameName(name, e.name) : dated || e.status === 'open') && (!dated || (e.asked_on >= from && e.asked_on <= to)));
  return {
    still_open: open.length,
    ...listed(hits.map((e) => ({
      name: e.name, phone: e.phone, wants: e.wants, event_day: e.event_day, price_told: e.price_told, heard_about_us_from: e.heard_from, note: e.note,
      asked_on: e.asked_on, state: { open: 'open', booked: 'booked', lost: 'not coming' }[e.status], why_not: e.lost_reason,
    })), 'enquiries'),
    ...(name && !hits.length && { similar_names: closestNames(name, every.map((e) => e.name)) }),
  };
}

/** What she has asked the person who looks after the app for. */
async function help() {
  const all = await helpRequests();
  return { waiting: all.filter((r) => !r.done_at).length, ...listed(all.map((r) => ({ asked_for: r.text, on: r.created_at.slice(0, 10), done: Boolean(r.done_at) })), 'requests') };
}

/** WhatsApp messages from clients: who is waiting for an answer, or one whole chat. */
async function whatsappChats({ name }: Asked) {
  const every = await chats();
  if (!name) {
    const waiting = every.filter((c) => c.waiting.length);
    return {
      waiting_for_an_answer: waiting.length,
      ...listed(waiting.map((c) => ({ client: c.name, phone: c.phone, messages: c.waiting.slice(-6).map(forHer), can_reply_from_here: c.canReply })), 'chats'),
      ...(!waiting.length && { last_messages_from: every.slice(0, 5).map((c) => c.name) }),
      note: 'Only messages since WhatsApp was connected, from the last 14 days.',
    };
  }
  const hits = chatsOf(name, every);
  if (!hits.length) return { found: 0, similar_names: closestNames(name, every.map((c) => c.name)) };
  if (hits.length > 1) return { found: hits.length, ask: 'Several match. Ask her which one.', ...listed(hits.map((c) => ({ client: c.name, phone: c.phone })), 'chats') };
  const c = hits[0]!;
  return { client: c.name, phone: c.phone, waiting_for_an_answer: c.waiting.length, can_reply_from_here: c.canReply, messages: c.messages.slice(-20).map(forHer) };
}

export const LOOKUPS = {
  today, bookings, sales, bills, staff, clients, call_back: callBack, udhaar, day_closing: dayClosing,
  students, fees, classes, prices, studio, changes, offers, memberships, enquiries, notebook, help, whatsapp_chats: whatsappChats,
} satisfies Record<string, (a: Asked) => Promise<Row>>;

export const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s);

export async function lookUp(topic: unknown, args: LookupArgs): Promise<Row> {
  if (typeof topic !== 'string' || !Object.hasOwn(LOOKUPS, topic)) return { error: 'No such topic.' };
  for (const d of [args.from, args.to]) if (d && !isDay(d)) return { error: 'Dates must look like 2026-12-31.' };
  const now = todayIST();
  const from = args.from || args.to || now;
  const to = args.to || args.from || now;
  if (to < from) return { error: '"to" is before "from".' };
  return LOOKUPS[topic as keyof typeof LOOKUPS]({ from, to, name: String(args.name ?? '').trim(), today: now, dated: Boolean(args.from || args.to) });
}
