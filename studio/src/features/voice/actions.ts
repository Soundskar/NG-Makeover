import type { TFn, TKey } from '../../i18n/i18n';
import { addDays, addMonthsFractional, formatDate, formatTime, todayIST, weekdayName, weekdayOf, type ISODate, type Lang } from '../../lib/dates';
import { discountFrom, formatINR, makePlan, shareOut, sum } from '../../lib/money';
import { defaultDays, isScheduledOn, slotLoad, type Scheduled } from '../../lib/schedule';
import { must, supabase } from '../../lib/supabase';
import type { Booking, Service, Settings } from '../../lib/types';
import { formatPhone, normalizePhone, waLink } from '../../lib/whatsapp';
import { overlaps } from '../bookings/data';
import { birthdayMessage, bookingMessage, reviewMessage } from '../clients/data';
import { saveBackup } from '../settings/backup';
import { manage } from '../settings/team';
import { isCurrent, isOpen, offersBoard, type Offer, type OfferPay } from '../offers/data';
import { membershipsBoard } from '../memberships/data';
import { LOST, WANTS, enquiries, type EnquiryStatus } from '../enquiries/data';
import { needsPrice, priceLabel } from '../salon/data';
import { DISCOUNT_NOTES, DISCOUNT_REASONS } from '../salon/discounts';
import { dueMessage, type DueClient, type DueService } from '../salon/due';
import { helpLink } from '../help/data';
import { SOURCES } from '../students/data';
import { reminderMessage } from '../students/messages';
import { chats, chatsOf, sendReply } from './chats';
import { all, hhmm, isDay, people, type Row } from './lookup';
import { closestNames, sameName } from './names';
import { readBill } from './oneline';

// What the voice assistant can do in the app. Nothing in here saves by itself:
// each action checks what she asked for, by the same rules as the screen with the
// same job, and returns a plan. The plan's run() is called only after the app has
// heard her say yes, or she has tapped Save (see agent.ts).

export interface Plan {
  /** What will happen, as the heading on the card. */
  title: TKey;
  /** The details on the card, in her language. */
  lines: string[];
  /** Something she should know before saying yes. Told to the assistant. */
  careful?: string[];
  /** Other words that mean yes to this one: "cancel kar do". */
  yes?: string[];
  run: () => Promise<Row>;
  /** It goes to a client, so the button says Send and not Save. */
  sends?: boolean;
  /** A WhatsApp message. Phones only open it from a tap, and she sends it there herself. */
  link?: string;
}
export interface Ctx { t: TFn; lang: Lang; me: string; go: (path: string) => void; setLang: (lang: Lang) => void }

/** Something is missing or unclear, and the assistant should ask her. */
export class Ask extends Error {}

// ---------- reading what the assistant sent ----------

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === null || v === undefined || v === '' ? [] : [v]);
const given = (v: unknown) => v !== null && v !== undefined && v !== '';
function whole(v: unknown, what: string): number | null {
  if (!given(v)) return null;
  const n = Number(str(v).replace(/[₹,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new Ask(`${what} is not a clear amount.`);
  return Math.round(n);
}
function realDay(v: unknown, what = 'The date'): ISODate | null {
  if (!given(v)) return null;
  const s = str(v);
  if (!isDay(s) || new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) !== s) throw new Ask(`${what} must be a real date like 2026-12-31.`);
  return s;
}
function clock(v: unknown, what = 'The time'): string | null {
  if (!given(v)) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(str(v));
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Ask(`${what} must be 24-hour, like 16:30.`);
  return `${m[1]!.padStart(2, '0')}:${m[2]}`;
}
function phoneOf(v: unknown, what = 'The phone number'): string | null {
  if (!given(v)) return null;
  const ten = normalizePhone(str(v));
  if (!ten) throw new Ask(`${what} must be a 10-digit Indian mobile number. Ask her to say it again.`);
  return ten;
}
function oneOf<T extends string>(v: unknown, options: readonly T[], ask: string): T {
  const s = str(v).toLowerCase() as T;
  if (!options.includes(s)) throw new Ask(`${ask} Choices: ${options.join(', ')}.`);
  return s;
}
const need = <T,>(v: T | null | undefined, ask: string): T => {
  if (v === null || v === undefined || (v as unknown) === '') throw new Ask(ask);
  return v;
};
const WEEK = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
function weekdays(v: unknown): number[] | null {
  const said = list(v).map((d) => WEEK.findIndex((w) => w.startsWith(str(d).toLowerCase().slice(0, 3))));
  if (!said.length) return null;
  if (said.includes(-1)) throw new Ask('Send weekdays in English, like Monday.');
  return [...new Set(said)].sort();
}

// ---------- finding who and what she means ----------

/** Exactly one, or a question for her. */
function pick<T>(hits: T[], show: (x: T) => string, none: string): T {
  if (hits.length === 1) return hits[0]!;
  if (!hits.length) throw new Ask(none);
  throw new Ask(`Several match. Ask her which one: ${hits.slice(0, 8).map(show).join('; ')}.`);
}
const plainWords = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
/** Things with names, such as services, courses and topics: every word must be there; an exact name wins. */
function named<T>(said: string, items: T[], text: (x: T) => (string | null | undefined)[]): T[] {
  const words = plainWords(said);
  if (!words.length) return [];
  const exact = items.filter((x) => text(x).some((n) => n && plainWords(n).join(' ') === words.join(' ')));
  if (exact.length) return exact;
  return items.filter((x) => { const has = plainWords(text(x).join(' ')); return words.every((w) => has.some((h) => h === w || h === `${w}s` || `${h}s` === w)); });
}

interface Who { phone: string | null; name: string | null; known: boolean }
async function clientFrom(a: Row): Promise<Who> {
  const said = str(a.client);
  const phone = phoneOf(a.phone);
  const rows = await all((x, y) => supabase.rpc('client_list').order('phone').range(x, y));
  if (phone) {
    const hit = rows.find((c) => c.phone === phone);
    if (hit?.name && said && !sameName(said, hit.name) && !sameName(hit.name, said)) {
      throw new Ask(`That number is already saved for ${hit.name}. Ask her whether this is ${hit.name}, or the number is wrong.`);
    }
    return { phone, name: hit?.name ?? (said || null), known: Boolean(hit) };
  }
  if (!said) return { phone: null, name: null, known: false };
  const hits = rows.filter((c) => sameName(said, c.name));
  if (!hits.length) return { phone: null, name: said, known: false };
  const c = pick(hits, (x) => `${x.name} (number ending ${x.phone.slice(-4)})`, '');
  return { phone: c.phone, name: c.name, known: true };
}
async function knownClient(a: Row): Promise<{ phone: string; name: string }> {
  const c = await clientFrom(a);
  if (c.phone && (c.known || c.name)) return { phone: c.phone, name: c.name ?? formatPhone(c.phone) };
  const rows = await all((x, y) => supabase.rpc('client_list').order('phone').range(x, y));
  throw new Ask(c.name ? `No client called ${c.name}. Similar names: ${closestNames(c.name, rows.map((r) => r.name)).join(', ') || 'none'}. Ask her for the right name or the phone number.` : 'Ask her which client.');
}

async function helpers() {
  return (await people()).filter((p) => p.active && (p.is_staff || p.is_owner));
}
function person(said: unknown, team: Row[], me: string): Row {
  const s = str(said);
  const hits = team.filter((p) => sameName(s, p.display_name));
  if (!hits.length && /^(me|self|myself|owner|namita( ji| garg)?)$/i.test(s)) {
    const own = team.find((p) => p.id === me);
    if (own) return own;
  }
  return pick(hits, (p) => p.display_name, `Nobody called "${s}" is in the team. The team: ${team.map((p) => p.display_name).join(', ')}.`);
}

/** One of a student's courses. */
async function courseOfStudent(a: Row, prefer: (e: Row) => boolean = (e) => e.status === 'active' || e.status === 'paused') {
  const s = await studentFrom(a);
  const [enrollments, courses] = await Promise.all([
    supabase.from('enrollments').select('*').eq('student_id', s.id).order('start_date', { ascending: false }).then((r) => must(r) as Row[]),
    supabase.from('courses').select('*').order('sort').then((r) => must(r) as Row[]),
  ]);
  const nameOf = (e: Row) => courses.find((c) => c.id === e.course_id)?.name_en as string;
  let mine = enrollments;
  if (given(a.course)) mine = mine.filter((e) => named(str(a.course), courses, (c) => [c.name_en, c.name_hi]).some((c) => c.id === e.course_id));
  const liked = mine.filter(prefer);
  const e = pick(liked.length ? liked : mine.slice(0, 1), nameOf, `${s.full_name} has no such course. Courses: ${enrollments.map(nameOf).join(', ') || 'none'}.`);
  return { student: s, enrollment: e, enrollments, course: courses.find((c) => c.id === e.course_id)! };
}
async function studentFrom(a: Row): Promise<Row> {
  const said = need(str(a.student), 'Ask her which student.');
  const rows = await all((x, y) => supabase.from('students').select('*').order('full_name').order('id').range(x, y));
  const hits = rows.filter((s) => sameName(said, s.full_name));
  const active = hits.filter((s) => s.status === 'active');
  return pick(active.length ? active : hits, (s) => `${s.full_name}${s.phone ? ` (number ending ${s.phone.slice(-4)})` : ''}`,
    `No student called ${said}. Similar names: ${closestNames(said, rows.map((s) => s.full_name)).join(', ') || 'none'}.`);
}

const studio = async () => (must(await supabase.from('settings').select('*').eq('id', true).single())) as Settings;
const menu = async () => {
  const [services, categories] = await Promise.all([
    supabase.from('services').select('*').order('sort').then((r) => must(r) as Service[]),
    supabase.from('service_categories').select('*').order('sort').then((r) => must(r) as Row[]),
  ]);
  return { services, categories, catOf: (s: Service) => categories.find((c) => c.id === s.category_id)?.name_en as string | undefined };
};
function serviceFrom(said: unknown, m: Awaited<ReturnType<typeof menu>>, hiddenToo = false): Service {
  const s = str(said);
  const items = m.services.filter((x) => hiddenToo || x.active);
  const byName = named(s, items, (x) => [x.name_en]);
  const hits = byName.length ? byName : named(s, items, (x) => [x.name_en, x.name_hi, m.catOf(x)]);
  return pick(hits, (x) => `${x.name_en} (${priceLabel(x, 'from')})`, `"${s}" is not on the menu. Look up prices for the right name.`);
}
/** Everything on the menu the words could mean. */
function servicesLike(said: unknown, m: Awaited<ReturnType<typeof menu>>): Service[] {
  const s = need(str(said), 'Ask her which service was done.');
  const items = m.services.filter((x) => x.active);
  const byName = named(s, items, (x) => [x.name_en]);
  const hits = byName.length ? byName : named(s, items, (x) => [x.name_en, x.name_hi, m.catOf(x)]);
  if (!hits.length) throw new Ask(`"${s}" is not on the menu. Look up prices for the right name.`);
  return hits;
}

const PAY = ['cash', 'upi', 'card'] as const;
const PAY_FEES = ['cash', 'upi', 'card', 'bank'] as const;

// ---------- salon ----------

async function bookingFrom(a: Row, today: ISODate): Promise<Booking> {
  const who = need(str(a.client) || str(a.phone), 'Ask her whose booking it is.');
  const rows = must(await supabase.from('appointments').select('*').eq('status', 'booked').order('day').order('start_time')) as Booking[];
  const phone = given(a.phone) && !given(a.client) ? phoneOf(a.phone) : null;
  const day = realDay(a.on_day);
  const time = clock(a.on_time);
  let hits = rows.filter((b) => (phone ? b.client_phone === phone : sameName(who, b.client_name)));
  const mine = hits;
  if (day) hits = hits.filter((b) => b.day === day);
  if (time) hits = hits.filter((b) => hhmm(b.start_time) === time);
  // An old one she never closed should not get in the way of the one she means.
  if (!day && hits.some((b) => b.day >= today)) hits = hits.filter((b) => b.day >= today);
  const show = (b: Booking) => `${b.client_name}, ${b.day} ${hhmm(b.start_time)}, ${b.services_text ?? 'no service'}`;
  if (!hits.length && mine.length) throw new Ask(`No open booking then. Open bookings for this client: ${mine.map(show).join('; ')}.`);
  return pick(hits, show, `No open booking for ${who}. Clients with open bookings: ${[...new Set(rows.filter((b) => b.day >= today).map((b) => b.client_name))].slice(0, 12).join(', ') || 'none'}.`);
}
const when = (c: Ctx, day: ISODate, time: string) => `${formatDate(day, c.lang)}, ${formatTime(time, c.lang)}`;

async function booking(a: Row, c: Ctx): Promise<Plan> {
  const today = todayIST();
  const what = oneOf(a.do, ['new', 'change', 'cancel', 'no_show', 'add_advance', 'return_advance'], 'What should be done with the booking?');

  if (what === 'new' || what === 'change') {
    const old = what === 'change' ? await bookingFrom(a, today) : null;
    const who = old ? { phone: old.client_phone, name: old.client_name } : await clientFrom(a);
    const name = need((given(a.new_name) ? str(a.new_name) : null) ?? who.name, 'Ask her for the client\'s name.');
    const phone = need((given(a.new_phone) ? phoneOf(a.new_phone) : null) ?? who.phone, `${name} is not a saved client, so a booking needs a phone number. Ask her for it.`);
    const day = need(realDay(a.day) ?? old?.day, 'Ask her for the day.');
    const time = need(clock(a.time) ?? hhmm(old?.start_time), 'Ask her for the time.');
    if (day < today) throw new Ask('That day has already passed. Ask her which day.');
    const minutes = whole(a.minutes, 'The length') ?? old?.duration_minutes ?? 60;
    if (minutes < 15 || minutes > 720) throw new Ask('A booking is 15 minutes to 12 hours long.');
    const [m, team] = await Promise.all([menu(), helpers()]);
    const services = given(a.services) ? list(a.services).map((s) => serviceFrom(s, m))
      : (old?.service_ids ?? []).map((id) => m.services.find((s) => s.id === id)).filter((s): s is Service => Boolean(s));
    if (!services.length && !old) throw new Ask('Ask her which service it is for.');
    const staff = given(a.staff) ? person(a.staff, team, c.me) : team.find((p) => p.id === old?.staff_id) ?? null;
    const quoted = whole(a.price, 'The price') ?? (given(a.services) || !old ? sum(services.map((s) => s.price_min ?? s.price)) || null : old.quoted);
    const advance = old ? null : whole(a.amount, 'The advance');
    const mode = advance ? oneOf(a.mode, PAY, 'How was the advance paid?') : null;
    const row = {
      client_phone: phone, client_name: name, day, start_time: time, duration_minutes: minutes,
      service_ids: services.map((s) => s.id), services_text: services.map((s) => s.name_en).join(', ') || null,
      staff_id: staff?.id ?? null, quoted, note: given(a.note) ? str(a.note) : old?.note ?? null,
    };
    const others = (must(await supabase.from('appointments').select('*').eq('day', day)) as Booking[]).filter((b) => b.status === 'booked' && b.id !== old?.id);
    const same = others.find((b) => b.client_phone === phone);
    const clash = others.filter((b) => overlaps(b, { start_time: time, duration_minutes: minutes }) && (!staff || !b.staff_id || b.staff_id === staff.id));
    return {
      title: old ? 'do_booking_change' : 'do_booking_new',
      lines: [
        `${name} · ${formatPhone(phone)}`,
        old && (old.day !== day || hhmm(old.start_time) !== time) ? `${when(c, old.day, old.start_time)} → ${when(c, day, time)}` : when(c, day, time),
        ...(row.services_text ? [row.services_text] : []),
        ...(staff ? [staff.display_name as string] : []),
        ...(quoted ? [formatINR(quoted)] : []),
        ...(advance && mode ? [`${c.t('do_advance')}: ${formatINR(advance)} · ${c.t(mode)}`] : []),
        ...(row.note ? [row.note] : []),
      ],
      careful: [
        ...(same ? [`${name} already has another booking that day at ${hhmm(same.start_time)}.`] : []),
        ...clash.filter((b) => b !== same).map((b) => `At the same time: ${b.client_name} at ${hhmm(b.start_time)}.`),
      ],
      run: async () => {
        const b = (old
          ? must(await supabase.from('appointments').update(row).eq('id', old.id).eq('status', 'booked').select().single())
          : must(await supabase.from('appointments').insert(row).select().single())) as Booking;
        if (advance) {
          const r = await supabase.rpc('add_advance', { p_appointment: b.id, p_amount: advance, p_mode: mode });
          if (r.error) return { saved: true, but: `The booking is saved, but the advance is not: ${r.error.message}` };
        }
        return { saved: true };
      },
    };
  }

  const b = await bookingFrom(a, today);
  const lines = [`${b.client_name} · ${formatPhone(b.client_phone)}`, when(c, b.day, b.start_time), ...(b.services_text ? [b.services_text] : [])];
  const paid = (must(await supabase.from('appointment_advances').select('*').eq('appointment_id', b.id).eq('voided', false)) as Row[]);
  const held = sum(paid.map((x) => x.amount));
  if (what === 'add_advance') {
    const amount = need(whole(a.amount, 'The advance') || null, 'Ask her how much the advance is.');
    const mode = oneOf(a.mode, PAY, 'How was the advance paid?');
    return {
      title: 'do_advance_add', lines: [...lines, `${formatINR(amount)} · ${c.t(mode)}`],
      careful: held ? [`${formatINR(held)} was already paid in advance.`] : [],
      run: async () => { must(await supabase.rpc('add_advance', { p_appointment: b.id, p_amount: amount, p_mode: mode })); return { saved: true }; },
    };
  }
  if (what === 'return_advance') {
    const amount = whole(a.amount, 'The advance');
    const x = pick(paid.filter((p) => p.amount > 0 && (!amount || p.amount === amount)), (p) => `${p.amount} by ${p.mode} on ${p.paid_on}`, 'There is no such advance on this booking.');
    return {
      title: 'do_advance_return', lines: [...lines, `${formatINR(x.amount)} · ${c.t(x.mode as TKey)}`], yes: ['cancel', 'wapas', 'कैंसल', 'कैंसिल', 'वापस'],
      careful: ['This only notes in the app that it was given back. She gives the money back herself.'],
      run: async () => { must(await supabase.rpc('return_advance', { p_appointment: b.id, p_amount: x.amount, p_mode: x.mode })); return { saved: true }; },
    };
  }
  const status = what === 'cancel' ? 'cancelled' : 'no_show';
  const reason = what === 'cancel' ? need(str(a.reason), 'Ask her why it is being cancelled. A word or two is enough.') : null;
  return {
    title: what === 'cancel' ? 'do_booking_cancel' : 'do_booking_no_show', lines: [...lines, ...(reason ? [reason] : [])], yes: ['cancel', 'कैंसल', 'कैंसिल'],
    careful: held ? [`An advance of ${formatINR(held)} was paid. It stays in the app unless she returns it, which must be done before cancelling.`] : [],
    run: async () => {
      must(await supabase.from('appointments').update({ status, cancel_reason: reason }).eq('id', b.id).eq('status', 'booked').select().single());
      return { saved: true };
    },
  };
}

async function bill(a: Row, c: Ctx): Promise<Plan> {
  const today = todayIST();
  const what = oneOf(a.do, ['new', 'cancel'], 'Is this a new bill, or cancelling one?');
  const day = realDay(a.day) ?? today;
  if (day > today) throw new Ask('A bill cannot be for a day that has not come yet.');

  if (what === 'cancel') {
    const rows = (must(await supabase.from('visits').select('*, visit_lines(*)').eq('visit_date', day).eq('voided', false).order('created_at', { ascending: false })) as Row[]);
    const amount = whole(a.total, 'The total');
    const v = pick(rows.filter((x) => (!given(a.client) || sameName(str(a.client), x.client_name)) && (amount === null || x.total === amount)),
      (x) => `${x.client_name ?? 'no name'}, ${x.total}, ${(x.visit_lines as Row[]).map((l) => l.service_name).join(' + ')}`, `No such bill on ${day}. Look up the bills for that day.`);
    const reason = need(str(a.reason), 'Ask her why the bill is being cancelled.');
    return {
      title: 'do_bill_cancel', yes: ['cancel', 'कैंसल', 'कैंसिल'],
      lines: [v.client_name ?? c.t('client'), `${formatDate(v.visit_date, c.lang)} · ${formatINR(v.total)}`, (v.visit_lines as Row[]).map((l) => l.service_name).join(', '), reason],
      run: async () => { must(await supabase.rpc('void_visit', { p_id: v.id, p_reason: reason })); return { saved: true }; },
    };
  }

  const [m, team, who, open] = await Promise.all([
    menu(), helpers(), clientFrom(a),
    supabase.from('appointments').select('*').eq('status', 'booked').lte('day', day).order('day', { ascending: false }).then((r) => must(r) as Booking[]),
  ]);
  const theirs = open.filter((b) => (who.phone ? b.client_phone === who.phone : sameName(who.name ?? '', b.client_name)));
  const todays = theirs.filter((b) => b.day === day);
  if (todays.length > 1 && !given(a.from_booking)) {
    throw new Ask(`${todays[0]!.client_name} has ${todays.length} bookings that day. Ask her if this bill is for one of them, then send from_booking true or false.`);
  }
  // One booking that day is what she came for. It is said back, so she can say no.
  const from = todays.length === 1 && !given(a.from_booking) ? todays[0]!
    : a.from_booking === true || str(a.from_booking) === 'true'
    ? pick(todays.length ? todays : theirs, (b) => `${b.client_name}, ${b.day} ${hhmm(b.start_time)}`, 'No open booking for this client.') : null;
  const client = from ? { phone: from.client_phone, name: from.client_name } : who;

  const items = list(a.items) as Row[];
  const inParts = [a.cash, a.upi, a.card, a.udhaar].some(given);
  const less = given(a.discount) || given(a.discount_percent);
  // "800 cash" is also what the services come to, unless there is a discount. It is read back to her either way.
  const said = less ? null : whole(a.total, 'The total') ?? (inParts ? sum(['cash', 'upi', 'card', 'udhaar'].map((k) => whole(a[k], 'The payment') ?? 0)) : null);
  const nobody = items.length > 0 && items.every((i) => !list(i.staff).length) && !given(a.staff);
  const guesses: string[] = [];
  const read = items.length ? await (async () => {
    const wants = items.map((i) => ({ options: servicesLike(i.service, m), price: whole(i.price, 'The price') }));
    const had = client.phone && wants.some((w) => w.options.length > 1)
      ? (must(await supabase.from('visits').select('*, visit_lines(*)').eq('client_phone', client.phone).eq('voided', false)
        .order('visit_date', { ascending: false }).order('created_at', { ascending: false }).limit(20)) as Row[])
        .flatMap((v) => (v.visit_lines as Row[]).map((l) => l.service_id as string)) : [];
    const r = readBill(wants, said, had);
    if (r.ok) {
      for (const n of r.guessed) guesses.push(`"${str(items[n]!.service)}" was taken as ${r.lines[n]!.service.name_en}. Say that full name so she can correct it.`);
      return r.lines;
    }
    const word = str(items[r.item]!.service);
    if (r.why === 'which') throw new Ask(`"${word}" can be several things. Ask her which one: ${r.options.slice(0, 8).map((x) => `${x.name_en} (${priceLabel(x, 'from')})`).join('; ')}.`);
    throw new Ask(`${r.options[0]!.name_en} has no fixed price (${priceLabel(r.options[0]!, 'from')}). Ask her only this: how much ${said ? `of the ${said} ` : ''}was for the ${word}? Then send everything again, with that as its price.`);
  })() : [];
  const wanted: { service: Service; price: number; staff: Row[] }[] = items.length ? items.map((i, n) => {
    const own = list(i.staff).length ? list(i.staff) : list(a.staff);
    // Nobody named: the person from the booking, or Namita ji, as on the bill screen.
    const names = own.length ? own.map((p) => person(p, team, c.me)) : [team.find((p) => p.id === from?.staff_id) ?? person('me', team, c.me)];
    return { ...read[n]!, staff: names.filter((p, k) => names.findIndex((q) => q.id === p.id) === k) };
  }) : (from?.service_ids ?? []).map((id, n, ids) => {
    const service = m.services.find((s) => s.id === id)!;
    // An agreed price is for the whole booking, as on the bill screen.
    const agreed = from!.quoted == null ? null : shareOut(from!.quoted, ids.map((x) => m.services.find((s) => s.id === x)!.price))[n]!;
    if (agreed === null && needsPrice(service)) throw new Ask(`Ask her how much to charge for ${service.name_en}, then send all the items.`);
    const staff = team.find((p) => p.id === from!.staff_id);
    if (!staff) throw new Ask('Ask her who did the work, then send all the items.');
    return { service, price: agreed ?? service.price, staff: [staff] };
  });
  if (!wanted.length) throw new Ask('Ask her which services were done.');

  const subtotal = sum(wanted.map((l) => l.price));
  const rupees = whole(a.discount, 'The discount');
  if (rupees !== null && rupees > subtotal) throw new Ask('The discount is more than the bill.');
  const percent = given(a.discount_percent) ? Number(a.discount_percent) : null;
  if (percent !== null && !(percent >= 0 && percent <= 100)) throw new Ask('The discount percent must be 0 to 100.');
  const discount = percent ? discountFrom(subtotal, 'percent', percent) : rupees ?? 0;
  const reason = discount ? oneOf(a.discount_reason, DISCOUNT_REASONS, 'A discount needs a reason. Ask her why it was given.') : null;
  const why = reason === 'other' ? need(str(a.discount_note), 'Send her reason for the discount in discount_note, in a few words.') : reason && DISCOUNT_NOTES[reason];
  const total = subtotal - discount;

  const held = from ? sum((must(await supabase.from('appointment_advances').select('amount').eq('appointment_id', from.id).eq('voided', false)) as Row[]).map((x) => x.amount)) : 0;
  const advance = Math.min(held, total);
  const due = total - advance;
  const request = crypto.randomUUID();
  const parts = { cash: whole(a.cash, 'Cash') ?? 0, upi: whole(a.upi, 'UPI') ?? 0, card: whole(a.card, 'Card') ?? 0, udhaar: whole(a.udhaar, 'Udhaar') ?? 0 };
  if (given(a.all_by)) {
    const by = oneOf(a.all_by, [...PAY, 'udhaar'] as const, 'How was it paid?');
    Object.assign(parts, { cash: 0, upi: 0, card: 0, udhaar: 0, [by]: due });
  }
  const paid = parts.cash + parts.upi + parts.card + parts.udhaar;
  if (due && !paid) throw new Ask(`The bill comes to ${due}${advance ? ` after the advance of ${advance}` : ''}. Ask her how it was paid.`);
  if (said !== null && said < subtotal && !advance) {
    throw new Ask(`On the menu this comes to ${subtotal} (${wanted.map((l) => `${l.service.name_en} ${l.price}`).join(', ')}), but she said ${said}. Ask her: is ${subtotal - said} a discount, and why? Then send it as the discount with its reason.`);
  }
  if (paid !== due) throw new Ask(`The bill comes to ${due}${advance ? ` after the advance of ${advance}` : ''}, but the payment adds up to ${paid}. Ask her about the difference.`);
  if (parts.udhaar && !client.name) throw new Ask('Udhaar needs the client\'s name. Ask her.');
  if (parts.udhaar && !client.phone) throw new Ask('Udhaar needs the client\'s phone number. Ask her.');
  const owed = client.phone ? sum((must(await supabase.rpc('udhaar_for_phone', { p_phone: client.phone })) as Row[]).map((r) => r.outstanding)) : 0;
  // Asked once per client, as on the bill screen, and only with a number to keep it under.
  const before = given(a.first_time) ? !(a.first_time === true || str(a.first_time) === 'true') : null;
  const heard = given(a.heard_from) ? oneOf(a.heard_from, SOURCES, 'Where did she hear about the salon?') : null;
  const card = client.phone ? must(await supabase.rpc('client_card', { p_phone: client.phone })) as Row | null : null;
  const unknown = card?.visits === 0 && card.came_before == null && before === null;

  return {
    title: 'do_bill_new',
    lines: [
      ...(client.name || client.phone ? [[client.name, client.phone && formatPhone(client.phone)].filter(Boolean).join(' · ')] : []),
      ...(day !== today ? [formatDate(day, c.lang)] : []),
      ...wanted.map((l) => `${l.service.name_en} · ${formatINR(l.price)} · ${l.staff.map((p) => p.display_name).join(' + ')}`),
      ...(discount ? [`${c.t('discount')}: ${formatINR(discount)} (${reason === 'other' ? why : c.t(`discount_reason_${reason!}`)})`] : []),
      ...(client.phone && before !== null ? [c.t(before ? 'bill_before' : 'bill_first')] : []),
      ...(client.phone && heard ? [`${c.t('bill_heard')}: ${c.t(`source_${heard}`)}`] : []),
      `${c.t('total')}: ${formatINR(total)}`,
      [...(advance ? [`${c.t('do_advance')} ${formatINR(advance)}`] : []),
        ...(['cash', 'upi', 'card', 'udhaar'] as const).filter((k) => parts[k]).map((k) => `${c.t(k)} ${formatINR(parts[k])}`)].join(' + '),
    ].filter(Boolean),
    careful: [
      ...guesses,
      ...(nobody ? [`She did not say who did the work, so it is under ${[...new Set(wanted.flatMap((l) => l.staff.map((p) => p.display_name)))].join(', ')}. Say so.`] : []),
      ...(from && !given(a.from_booking) ? [`This closes ${from.client_name}'s ${hhmm(from.start_time)} booking today.`] : []),
      ...(held > advance ? [`${formatINR(held - advance)} of her advance is left over. She should be given it back: open the booking's screen for that after saving.`] : []),
      ...(!client.name && !client.phone ? ['No client name on this bill.'] : []),
      ...(client.name && !client.phone ? [`${client.name} has no phone number saved, so the app cannot remind her later. Say she can give the number now, but do not wait for it.`] : []),
      ...(owed ? [`${client.name} still owes ${formatINR(owed)} udhaar from before. Mention it.`] : []),
    ],
    run: async () => {
      must(await supabase.rpc('log_visit', { p: {
        request_id: request,
        paid_cash: parts.cash, paid_upi: parts.upi, paid_card: parts.card, paid_udhaar: parts.udhaar, paid_advance: advance,
        appointment_id: from?.id ?? null, discount, discount_note: why, came_before: before, heard_from: heard, visit_date: day, client_name: client.name, client_phone: client.phone,
        lines: wanted.map((l) => ({ service_id: l.service.id, price: l.price, staff_id: l.staff[0]!.id, shared_with: l.staff.slice(1).map((p) => p.id) })),
      } }));
      return { saved: true, total, ...(unknown && { ask_her_once: `This is ${client.name ?? 'her'}'s first bill in the app. Ask in one short question: did she come for the first time, and if so, where did she hear about the salon? Then save it with the client tool. If she does not know, leave it.` }) };
    },
  };
}

async function udhaarPayment(a: Row, c: Ctx): Promise<Plan> {
  const what = oneOf(a.do, ['received', 'cancel'], 'Did the client pay, or is a payment being cancelled?');
  const rows = (await all((x, y) => supabase.from('udhaar_status').select('*').order('visit_date').order('visit_id').range(x, y)));
  const said = need(str(a.client) || str(a.phone), 'Ask her which client.');
  const mine = rows.filter((u) => sameName(said, u.client_name) || u.client_phone === normalizePhone(said));
  if (what === 'cancel') {
    const paid = (must(await supabase.from('udhaar_collections').select('*').eq('voided', false).order('created_at', { ascending: false })) as Row[])
      .filter((x) => mine.some((u) => u.visit_id === x.visit_id));
    const amount = whole(a.amount, 'The amount');
    const x = pick(amount ? paid.filter((p) => p.amount === amount) : paid, (p) => `${p.amount} by ${p.mode} on ${p.collected_on}`, `No such udhaar payment from ${said}.`);
    const reason = need(str(a.reason), 'Ask her why it is being cancelled.');
    return {
      title: 'do_udhaar_cancel', yes: ['cancel', 'कैंसल', 'कैंसिल'],
      lines: [mine.find((u) => u.visit_id === x.visit_id)!.client_name, `${formatINR(x.amount)} · ${c.t(x.mode as TKey)} · ${formatDate(x.collected_on, c.lang)}`, reason],
      run: async () => { must(await supabase.rpc('void_udhaar_collection', { p_id: x.id, p_reason: reason })); return { saved: true }; },
    };
  }
  const open = mine.filter((u) => u.outstanding > 0);
  const phone = pick([...new Set(open.map((u) => u.client_phone as string))], (p) => `${open.find((u) => u.client_phone === p)!.client_name} (number ending ${p.slice(-4)})`,
    `${said} owes nothing. People who owe: ${[...new Set(rows.filter((u) => u.outstanding > 0).map((u) => u.client_name))].slice(0, 12).join(', ') || 'nobody'}.`);
  const left = sum(open.filter((u) => u.client_phone === phone).map((u) => u.outstanding));
  const amount = need(whole(a.amount, 'The amount') || null, `${formatINR(left)} is owed. Ask her how much was paid.`);
  if (amount > left) throw new Ask(`Only ${formatINR(left)} is owed. Ask her again.`);
  const mode = oneOf(a.mode, PAY, 'How was it paid?');
  return {
    title: 'do_udhaar_received',
    lines: [`${open.find((u) => u.client_phone === phone)!.client_name} · ${formatPhone(phone)}`, `${formatINR(amount)} · ${c.t(mode)}`, `${c.t('do_left')}: ${formatINR(left - amount)}`],
    run: async () => { must(await supabase.rpc('collect_udhaar_for_phone', { p_phone: phone, p_amount: amount, p_mode: mode })); return { saved: true, still_owed: left - amount }; },
  };
}

async function closeDay(a: Row, c: Ctx): Promise<Plan> {
  const today = todayIST();
  const day = realDay(a.day) ?? today;
  if (day > today) throw new Ask('That day has not come yet.');
  const [visits, back, advances, before] = await Promise.all([
    supabase.from('visits').select('*').eq('visit_date', day).eq('voided', false).then((r) => must(r) as Row[]),
    supabase.from('udhaar_collections').select('*').eq('collected_on', day).eq('voided', false).then((r) => must(r) as Row[]),
    supabase.from('appointment_advances').select('*').eq('paid_on', day).eq('voided', false).then((r) => must(r) as Row[]),
    supabase.from('day_closings').select('*').eq('day', day).then((r) => must(r) as Row[]),
  ]);
  const taken = (m: string, k: string) => sum(visits.map((v) => v[k])) + sum([...back, ...advances].filter((x) => x.mode === m).map((x) => x.amount));
  const cash = taken('cash', 'paid_cash');
  const upi = taken('upi', 'paid_upi');
  const counted = need(whole(a.cash_counted, 'The cash'), `The app expects ${formatINR(cash)} salon cash. Ask her how much she counted.`);
  if (!given(a.upi_checked)) throw new Ask(`The app expects ${formatINR(upi)} by UPI. Ask her if she has checked it in her bank or UPI app.`);
  const upiOk = a.upi_checked === true || str(a.upi_checked) === 'true';
  const off = counted - cash;
  return {
    title: 'do_close_day', yes: ['band', 'close', 'बंद', 'क्लोज'],
    lines: [formatDate(day, c.lang), `${c.t('cash')}: ${formatINR(counted)} / ${formatINR(cash)}`, `${c.t('upi')}: ${formatINR(upi)}${upiOk ? ' ✓' : ''}`, ...(given(a.note) ? [str(a.note)] : [])],
    careful: [
      ...(off ? [`The cash is ${formatINR(Math.abs(off))} ${off > 0 ? 'more' : 'less'} than expected.`] : []),
      ...(before.length ? ['This day was already closed. Saving replaces it.'] : []),
    ],
    run: async () => { must(await supabase.rpc('close_day', { p_day: day, p_counted_cash: counted, p_upi_checked: upiOk, p_note: str(a.note) || before[0]?.note || '' })); return { saved: true }; },
  };
}

async function client(a: Row, c: Ctx): Promise<Plan> {
  const what = oneOf(a.do, ['change', 'reminded', 'stop_reminders'], 'What should be done?');
  if (what === 'change' && given(a.phone) && !given(a.new_name) && given(a.client)) {
    // A new client can be added on her own, before any bill or booking.
    const w = await clientFrom(a);
    if (!w.known) a = { ...a, new_name: a.client };
  }
  const who = await knownClient(a);
  const head = `${who.name} · ${formatPhone(who.phone)}`;
  if (what !== 'change') {
    const kind = what === 'reminded' ? 'reminded' : 'stop';
    return {
      title: kind === 'stop' ? 'callback_stop' : 'callback_marked', lines: [head],
      run: async () => { must(await supabase.from('client_followups').insert({ client_phone: who.phone, kind })); return { saved: true }; },
    };
  }
  const old = (must(await supabase.from('clients').select('*').eq('phone', who.phone)) as Row[])[0];
  const row: Row = {};
  const lines = [head];
  if (given(a.new_name)) { row.name = str(a.new_name); lines.push(row.name); }
  if (given(a.note)) {
    row.notes = a.replace_notes === true || !old?.notes ? str(a.note) : `${old.notes}\n${str(a.note)}`;
    lines.push(row.notes);
  }
  if (given(a.birthday)) {
    const m = /^(\d{1,2})-(\d{1,2})$/.exec(str(a.birthday));
    if (!m || +m[1]! < 1 || +m[1]! > 31 || +m[2]! < 1 || +m[2]! > 12) throw new Ask('Send the birthday as day-month, like 25-12.');
    row.birth_day = +m[1]!; row.birth_month = +m[2]!;
    lines.push(`${c.t('client_birthday')}: ${formatDate(`2000-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`, c.lang, false)}`);
  }
  if (given(a.first_time)) {
    row.came_before = !(a.first_time === true || str(a.first_time) === 'true');
    lines.push(c.t(row.came_before ? 'bill_before' : 'bill_first'));
  }
  if (given(a.heard_from)) {
    row.heard_from = oneOf(a.heard_from, SOURCES, 'Where did she hear about the salon?');
    lines.push(`${c.t('bill_heard')}: ${c.t(`source_${row.heard_from as typeof SOURCES[number]}`)}`);
  }
  if (!Object.keys(row).length) throw new Ask('Ask her what to change: the name, a note, the birthday, or where she heard about the salon.');
  return {
    title: 'do_client_change', lines,
    run: async () => { must(await supabase.from('clients').upsert({ phone: who.phone, ...row, updated_at: new Date().toISOString() })); return { saved: true }; },
  };
}

// ---------- academy ----------

async function attendance(a: Row, c: Ctx): Promise<Plan> {
  const today = todayIST();
  const day = realDay(a.day) ?? today;
  if (day > today) throw new Ask('Attendance cannot be marked for a day that has not come.');
  const status = oneOf(a.status, ['present', 'absent', 'leave'], 'Present, absent or on leave?');
  const names = list(a.students).map(str).filter(Boolean);
  const [enrollments, students, marks] = await Promise.all([
    supabase.from('enrollments').select('*').eq('status', 'active').then((r) => must(r) as Row[]),
    all((x, y) => supabase.from('students').select('*').order('id').range(x, y)),
    supabase.from('attendance').select('*').eq('day', day).then((r) => must(r) as Row[]),
  ]);
  const studentOf = (e: Row) => students.find((s) => s.id === e.student_id)!;
  const due = enrollments.filter((e) => isScheduledOn(e as Scheduled, day));
  let rows: Row[];
  if (names.length) {
    rows = names.flatMap((n) => {
      const hits = enrollments.filter((e) => sameName(n, studentOf(e).full_name));
      const who = pick([...new Set(hits.map((e) => e.student_id as string))], (id) => students.find((s) => s.id === id)!.full_name,
        `No student called ${n} is studying now. Similar: ${closestNames(n, enrollments.map((e) => studentOf(e).full_name)).join(', ')}.`);
      const mine = hits.filter((e) => e.student_id === who);
      const expected = mine.filter((e) => due.includes(e));
      return expected.length ? expected : mine.slice(0, 1);
    });
  } else {
    if (a.everyone_left !== true && str(a.everyone_left) !== 'true') throw new Ask('Ask her which students, or whether it is everyone not marked yet.');
    rows = due.filter((e) => !marks.some((m) => m.enrollment_id === e.id));
    if (!rows.length) throw new Ask('Everyone expected that day is already marked.');
  }
  const changed = rows.filter((e) => marks.some((m) => m.enrollment_id === e.id && m.status !== status));
  return {
    title: 'do_attendance',
    lines: [`${formatDate(day, c.lang)} · ${c.t(status)}`, ...rows.map((e) => studentOf(e).full_name as string)],
    careful: changed.map((e) => `${studentOf(e).full_name} was marked ${marks.find((m) => m.enrollment_id === e.id)!.status} before. This changes it.`),
    run: async () => {
      must(await supabase.from('attendance').upsert(rows.map((e) => ({
        enrollment_id: e.id, day, status, extra: !(e.days_of_week as number[]).includes(weekdayOf(day)), marked_at: new Date().toISOString(),
      }))));
      return { saved: true, marked: rows.length };
    },
  };
}

function planRows(a: Row, agreed: number, first: ISODate): { due_date: ISODate; amount: number }[] {
  const items = list(a.installments) as Row[];
  if (!items.length) return makePlan(agreed, Math.min(12, Math.max(1, whole(a.parts, 'The number of parts') ?? 1)), first);
  const rows = items.map((i) => ({ due_date: need(realDay(i.due), 'Each installment needs a date.'), amount: need(whole(i.amount, 'The installment') || null, 'Each installment needs an amount.') }));
  const adds = sum(rows.map((r) => r.amount));
  if (adds !== agreed) throw new Ask(`The installments add up to ${adds}, but the fee is ${agreed}. Ask her.`);
  return rows;
}
const planLines = (rows: { due_date: ISODate; amount: number }[], c: Ctx) => rows.map((r) => `${formatDate(r.due_date, c.lang)} · ${formatINR(r.amount)}`);

async function fees(a: Row, c: Ctx): Promise<Plan> {
  const today = todayIST();
  const what = oneOf(a.do, ['receive', 'cancel_payment', 'change_plan'], 'What should be done with the fees?');
  const status = await all((x, y) => supabase.from('enrollment_fee_status').select('*').order('enrollment_id').range(x, y));
  const feeOf = (e: Row) => status.find((f) => f.enrollment_id === e.id);
  const { student, enrollment, course } = await courseOfStudent(a, what === 'receive' ? (e) => (feeOf(e)?.balance ?? 0) > 0 : undefined);
  const f = need(feeOf(enrollment), `No fee was set for ${student.full_name}.`);
  const head = `${student.full_name} · ${course.name_en}`;

  if (what === 'receive') {
    if (f.balance <= 0) throw new Ask(`${student.full_name} has paid everything.`);
    const amount = need(whole(a.amount, 'The amount') || null, `${formatINR(f.balance)} is left. Ask her how much was paid.`);
    if (amount > f.balance) throw new Ask(`Only ${formatINR(f.balance)} is left to pay. Ask her again.`);
    const mode = oneOf(a.mode, PAY_FEES, 'How was it paid?');
    const day = realDay(a.day) ?? today;
    if (day > today) throw new Ask('The payment date has not come yet.');
    return {
      title: 'do_fee_receive',
      lines: [head, `${formatINR(amount)} · ${c.t(mode)}${day !== today ? ` · ${formatDate(day, c.lang)}` : ''}`, `${c.t('do_left')}: ${formatINR(f.balance - amount)}`],
      careful: ['A fee payment cannot be edited later, only cancelled.'],
      run: async () => {
        const p = must(await supabase.from('payments').insert({ enrollment_id: enrollment.id, amount, paid_on: day, mode, note: str(a.note) || null }).select().single()) as Row;
        return { saved: true, receipt_no: p.receipt_no, left_to_pay: f.balance - amount };
      },
    };
  }
  if (what === 'cancel_payment') {
    const paid = must(await supabase.from('payments').select('*').eq('enrollment_id', enrollment.id).eq('voided', false).order('paid_on', { ascending: false })) as Row[];
    const amount = whole(a.amount, 'The amount');
    const day = realDay(a.day);
    const p = pick(paid.filter((x) => (amount === null || x.amount === amount) && (!day || x.paid_on === day)), (x) => `${x.amount} by ${x.mode} on ${x.paid_on}`, `No such payment from ${student.full_name}.`);
    const reason = need(str(a.reason), 'Ask her why the payment is being cancelled.');
    return {
      title: 'do_fee_cancel', lines: [head, `${formatINR(p.amount)} · ${c.t(p.mode as TKey)} · ${formatDate(p.paid_on, c.lang)}`, reason], yes: ['cancel', 'कैंसल', 'कैंसिल'],
      run: async () => { must(await supabase.from('payments').update({ voided: true, void_reason: reason }).eq('id', p.id).select().single()); return { saved: true }; },
    };
  }
  const old = must(await supabase.from('enrollment_fees').select('*').eq('enrollment_id', enrollment.id).single()) as Row;
  const agreed = whole(a.agreed_fee, 'The fee') ?? (old.agreed_fee as number);
  if (!list(a.installments).length && !given(a.parts)) throw new Ask(`The fee is ${old.agreed_fee} and ${f.paid} is paid. Ask her for the new installments, each with a date and an amount. They must add up to the whole fee, counting what is already paid.`);
  const rows = planRows(a, agreed, realDay(a.day) ?? enrollment.start_date);
  const note = given(a.discount_reason) ? str(a.discount_reason) : old.discount_note ?? '';
  return {
    title: 'do_fee_plan', lines: [head, `${c.t('agreed_fee')}: ${formatINR(agreed)}`, ...planLines(rows, c)],
    careful: [...(f.paid ? [`${formatINR(f.paid)} is already paid. It counts towards the earliest installments.`] : []), ...(agreed < f.paid ? ['The new fee is less than what was already paid.'] : [])],
    run: async () => { must(await supabase.rpc('update_fee_plan', { p_enrollment: enrollment.id, p_agreed_fee: agreed, p_discount_note: note, p_installments: rows })); return { saved: true }; },
  };
}

async function timing(a: Row, c: Ctx, now: { slot: string | null; days: number[]; trainers: string[]; except?: string }) {
  const [slots, team, active] = await Promise.all([
    supabase.from('time_slots').select('*').eq('active', true).order('start_time').then((r) => must(r) as Row[]),
    people(), supabase.from('enrollments').select('*').eq('status', 'active').then((r) => must(r) as Scheduled[]),
  ]);
  const span = (s: Row) => `${hhmm(s.start_time)}-${hhmm(s.end_time)}`;
  const at = clock(a.class_time, 'The class time');
  const slot = at ? pick(slots.filter((s) => hhmm(s.start_time) === at), span, `No class starts at ${at}. Class times: ${slots.map(span).join(', ')}.`) : slots.find((s) => s.id === now.slot) ?? null;
  const days = weekdays(a.days) ?? now.days;
  const trainers = team.filter((p) => p.active && p.is_trainer);
  const who = given(a.trainers) ? list(a.trainers).map((x) => person(x, trainers, c.me)) : now.trainers.map((id) => team.find((p) => p.id === id)).filter((p): p is Row => Boolean(p));
  const load = slot ? slotLoad(active, slot.id, days, now.except) : 0;
  return {
    slot, days, trainers: who, allTrainers: trainers, slots, span,
    lines: [
      ...(slot ? [`${formatTime(slot.start_time, c.lang)} – ${formatTime(slot.end_time, c.lang)}`] : []),
      days.map((d) => weekdayName(d, c.lang)).join(', '), ...(who.length ? [who.map((p) => p.display_name).join(', ')] : []),
    ],
    careful: slot && load >= slot.seats ? [`That class is already full: ${load} students for ${slot.seats} seats.`] : [],
  };
}

async function admission(a: Row, c: Ctx): Promise<Plan> {
  const today = todayIST();
  const again = a.already_a_student === true || str(a.already_a_student) === 'true';
  const old = again ? await studentFrom(a) : null;
  const name = old?.full_name ?? need(str(a.student), 'Ask her for the new student\'s full name.');
  const phone = old ? old.phone : need(phoneOf(a.phone), 'Ask her for the student\'s phone number.');
  if (!old) {
    const twin = (must(await supabase.from('students').select('*').eq('phone', phone)) as Row[])[0];
    if (twin) throw new Ask(`${twin.full_name} already has that number. Ask her if this is the same student. If so, send already_a_student true.`);
  }
  const [courses, s] = await Promise.all([supabase.from('courses').select('*').eq('active', true).order('sort').then((r) => must(r) as Row[]), studio()]);
  const course = pick(named(str(a.course), courses, (x) => [x.name_en, x.name_hi]), (x) => x.name_en, `Ask her which course. Courses: ${courses.map((x) => `${x.name_en} (${x.list_fee})`).join('; ')}.`);
  const start = realDay(a.start) ?? today;
  const end = realDay(a.end) ?? addMonthsFractional(start, Number(course.duration_months));
  if (end < start) throw new Ask('The course ends before it starts. Ask her.');
  const T = await timing(a, c, { slot: null, days: defaultDays(s.weekly_off ?? 0), trainers: [] });
  if (!T.slot && T.slots.length && a.no_fixed_time !== true) throw new Ask(`Ask her which class time: ${T.slots.map(T.span).join(', ')}. If there is no fixed time, send no_fixed_time true.`);
  const trainers = T.trainers.length ? T.trainers : T.allTrainers.length === 1 ? T.allTrainers : null;
  if (!trainers) throw new Ask(`Ask her who will teach. Trainers: ${T.allTrainers.map((p) => p.display_name).join(', ')}.`);
  const agreed = whole(a.agreed_fee, 'The fee') ?? (course.list_fee as number);
  const rows = planRows(a, agreed, start);
  const first = whole(a.first_payment, 'The first payment');
  if (first === null && agreed) throw new Ask(`The fee is ${agreed}. Ask her how much was paid now. Send first_payment 0 if nothing was.`);
  if ((first ?? 0) > agreed) throw new Ask('The first payment is more than the fee.');
  const mode = first ? oneOf(a.mode, PAY_FEES, 'How was the first payment made?') : null;
  const guardianPhone = phoneOf(a.guardian_phone, 'The guardian\'s number');
  const source = SOURCES.find((s) => s === str(a.source)) ?? null;
  return {
    title: old ? 'do_course_add' : 'do_admission',
    lines: [
      [name, phone && formatPhone(phone)].filter(Boolean).join(' · '), course.name_en, `${formatDate(start, c.lang)} – ${formatDate(end, c.lang)}`,
      ...T.lines, ...(T.trainers.length ? [] : [trainers.map((p) => p.display_name).join(', ')]),
      `${c.t('agreed_fee')}: ${formatINR(agreed)}`, ...(rows.length > 1 ? planLines(rows, c) : []),
      ...(first && mode ? [`${c.t('do_paid_now')}: ${formatINR(first)} · ${c.t(mode)}`] : []),
    ],
    careful: [...T.careful, ...(agreed !== course.list_fee ? [`The usual fee is ${formatINR(course.list_fee)}.`] : [])],
    run: async () => {
      const r = must(await supabase.rpc('create_admission', { p: {
        existing_student_id: old?.id ?? null,
        student: old ? null : { full_name: name, phone, whatsapp: phoneOf(a.whatsapp, 'The WhatsApp number') ?? phone, source, notes: str(a.note) || null },
        details: old ? null : { dob: realDay(a.dob, 'The birth date'), address: str(a.address) || null, guardian_name: str(a.guardian_name) || null, guardian_phone: guardianPhone, id_type: null, id_last4: null, emergency_contact: null },
        enrollment: { course_id: course.id, start_date: start, expected_end_date: end, trainer_ids: trainers.map((p) => p.id), slot_id: T.slot?.id ?? null, days_of_week: T.days },
        fees: { list_fee: course.list_fee, agreed_fee: agreed, discount_note: str(a.discount_reason), kit_included: a.kit_included === true },
        installments: rows, first_payment: first ? { amount: first, mode, paid_on: today } : null,
      } })) as Row;
      return { saved: true, receipt_no: r.receipt_no };
    },
  };
}

async function student(a: Row, c: Ctx): Promise<Plan> {
  const what = oneOf(a.do, ['change_details', 'change_timing', 'set_status'], 'What should be changed?');
  if (what === 'change_details') {
    const s = await studentFrom(a);
    const main: Row = {};
    const more: Row = {};
    if (given(a.new_name)) main.full_name = str(a.new_name);
    if (given(a.phone)) main.phone = phoneOf(a.phone);
    if (given(a.whatsapp)) main.whatsapp = phoneOf(a.whatsapp, 'The WhatsApp number');
    if (given(a.note)) main.notes = s.notes ? `${s.notes}\n${str(a.note)}` : str(a.note);
    if (given(a.dob)) more.dob = realDay(a.dob, 'The birth date');
    for (const k of ['address', 'guardian_name', 'emergency_contact']) if (given(a[k])) more[k] = str(a[k]);
    if (given(a.guardian_phone)) more.guardian_phone = phoneOf(a.guardian_phone, 'The guardian\'s number');
    const changed = { ...main, ...more };
    if (!Object.keys(changed).length) throw new Ask('Ask her what to change.');
    return {
      title: 'do_student_change', lines: [s.full_name, ...Object.values(changed).map(String)],
      run: async () => {
        if (Object.keys(main).length) must(await supabase.from('students').update(main).eq('id', s.id).select().single());
        if (Object.keys(more).length) must(await supabase.from('student_details').upsert({ student_id: s.id, ...more }));
        return { saved: true };
      },
    };
  }
  const { student: s, enrollment: e, enrollments, course } = await courseOfStudent(a);
  const head = `${s.full_name} · ${course.name_en}`;
  if (what === 'change_timing') {
    const end = realDay(a.end) ?? e.expected_end_date;
    if (![a.class_time, a.days, a.trainers, a.end].some(given)) throw new Ask('Ask her what to change: the class time, the days, the trainer or the end date.');
    const T = await timing(a, c, { slot: e.slot_id, days: e.days_of_week, trainers: e.trainer_ids, except: e.id });
    return {
      title: 'do_timing_change', lines: [head, ...T.lines, `${c.t('do_ends')}: ${formatDate(end, c.lang)}`], careful: T.careful,
      run: async () => {
        must(await supabase.from('enrollments').update({ slot_id: T.slot?.id ?? null, days_of_week: T.days, trainer_ids: T.trainers.map((p) => p.id), expected_end_date: end }).eq('id', e.id).select().single());
        return { saved: true };
      },
    };
  }
  const to = oneOf(a.status, ['active', 'paused', 'completed', 'left'], 'What is the new status?');
  if (to === e.status) throw new Ask(`${s.full_name} is already marked ${to}.`);
  const words: Record<typeof to, TKey> = { active: 'enr_status_active', paused: 'enr_status_paused', completed: 'enr_status_completed', left: 'enr_status_left' };
  const balance = (must(await supabase.from('enrollment_fee_status').select('*').eq('enrollment_id', e.id)) as Row[])[0]?.balance ?? 0;
  return {
    title: 'do_status_change', lines: [head, `${c.t(words[e.status as typeof to])} → ${c.t(words[to])}`],
    careful: balance > 0 && (to === 'left' || to === 'completed') ? [`${formatINR(balance)} of the fees is still unpaid.`] : [],
    run: async () => {
      must(await supabase.from('enrollments').update({ status: to, ...(to === 'completed' && { completed_on: todayIST() }) }).eq('id', e.id).select().single());
      const going = (x: string) => x === 'active' || x === 'paused';
      const any = going(to) || enrollments.some((x) => x.id !== e.id && going(x.status));
      must(await supabase.from('students').update({ status: any ? 'active' : to }).eq('id', s.id).select().single());
      return { saved: true };
    },
  };
}

async function progress(a: Row, c: Ctx): Promise<Plan> {
  const { student: s, enrollment: e, course } = await courseOfStudent(a);
  const modules = must(await supabase.from('course_modules').select('*').in('course_id', [course.id, ...(course.included_course_ids ?? [])]).order('sort')) as Row[];
  const m = pick(named(str(a.topic), modules, (x) => [x.title_en, x.title_hi]), (x) => x.title_en, `Ask her which topic. Topics: ${modules.map((x) => x.title_en).join('; ')}.`);
  const level = oneOf(a.level, ['learning', 'done', 'not_started'], 'How far is the student?');
  const rating = whole(a.rating, 'The rating');
  if (rating !== null && (rating < 1 || rating > 5)) throw new Ask('The rating is 1 to 5.');
  return {
    title: 'do_progress', lines: [`${s.full_name} · ${course.name_en}`, m.title_en, `${c.t(level === 'done' ? 'level_done' : level === 'learning' ? 'level_learning' : 'level_none')}${rating ? ` · ${rating}/5` : ''}`],
    run: async () => {
      if (level === 'not_started') must(await supabase.from('module_progress').delete().eq('enrollment_id', e.id).eq('module_id', m.id));
      else must(await supabase.from('module_progress').upsert({ enrollment_id: e.id, module_id: m.id, status: level, ...(rating && { rating }), updated_at: new Date().toISOString() }));
      return { saved: true };
    },
  };
}

// ---------- settings ----------

async function priceList(a: Row, c: Ctx): Promise<Plan> {
  const what = oneOf(a.do, ['add_service', 'change_service', 'add_category', 'change_course', 'add_topic', 'change_topic'], 'What should be changed?');
  const show = given(a.show) ? a.show === true || str(a.show) === 'true' : null;
  const shown = (v: boolean) => c.t(v ? 'do_shown' : 'do_hidden');

  if (what === 'add_category') {
    const name = need(str(a.new_name) || str(a.name), 'Ask her what the new group is called.');
    const m = await menu();
    if (named(name, m.categories, (x) => [x.name_en]).length) throw new Ask('There is already a group with that name.');
    return {
      title: 'do_category_add', lines: [name],
      run: async () => { must(await supabase.from('service_categories').insert({ name_en: name, name_hi: str(a.name_hindi) || null, sort: m.categories.length + 1 })); return { saved: true }; },
    };
  }
  if (what === 'add_service' || what === 'change_service') {
    const m = await menu();
    const old = what === 'change_service' ? serviceFrom(need(str(a.name), 'Ask her which service.'), m, true) : null;
    const name = need((given(a.new_name) ? str(a.new_name) : null) ?? old?.name_en ?? str(a.name), 'Ask her what the service is called, in English letters.');
    if (!old && m.services.some((s) => plainWords(s.name_en).join(' ') === plainWords(name).join(' '))) throw new Ask('That service is already on the menu. Use change_service.');
    const cat = given(a.category) || !old
      ? pick(named(str(a.category), m.categories, (x) => [x.name_en, x.name_hi]), (x) => x.name_en, `Ask her which group it goes in: ${m.categories.map((x) => x.name_en).join('; ')}.`)
      : m.categories.find((x) => x.id === old.category_id)!;
    const min = whole(a.price_from, 'The lowest price');
    const max = whole(a.price_to, 'The highest price');
    if ((min === null) !== (max === null) || (min !== null && min > max!)) throw new Ask('A price range needs the lowest and the highest price.');
    const price = whole(a.price, 'The price');
    if (!old && price === null && min === null) throw new Ask('Ask her for the price.');
    const back = whole(a.come_back_days, 'The days');
    const row: Row = {
      name_en: name, category_id: cat.id, ...(given(a.name_hindi) && { name_hi: str(a.name_hindi) }),
      ...(min !== null ? { price: min, price_min: min, price_max: max, is_variable: false }
        : price !== null && { price, price_min: null, price_max: null, is_variable: a.starting_price === true }),
      ...(show !== null && { active: show }), ...(back !== null && { rebook_days: back ? Math.min(365, back) : null }),
    };
    const next = { ...(old ?? { price: 0, price_min: null, price_max: null, is_variable: false }), ...row } as Service;
    const was = old && priceLabel(old, c.t('from'));
    const now = priceLabel(next, c.t('from'));
    if (old && Object.entries(row).every(([k, v]) => old[k as keyof Service] === v)) throw new Ask('Nothing would change. Ask her what to change.');
    return {
      title: old ? 'do_service_change' : 'do_service_add',
      lines: [old && old.name_en !== name ? `${old.name_en} → ${name}` : name, cat.name_en, was && was !== now ? `${was} → ${now}` : now,
        ...(show !== null ? [shown(show)] : []), ...(back !== null ? [c.t('do_come_back', { n: back })] : [])],
      run: async () => {
        if (old) must(await supabase.from('services').update(row).eq('id', old.id).select().single());
        else must(await supabase.from('services').insert({ ...row, sort: 999 }));
        return { saved: true };
      },
    };
  }

  const courses = must(await supabase.from('courses').select('*').order('sort')) as Row[];
  const course = pick(named(str(a.course), courses, (x) => [x.name_en, x.name_hi]), (x) => x.name_en, `Ask her which course: ${courses.map((x) => x.name_en).join('; ')}.`);
  if (what === 'change_course') {
    const fee = whole(a.price, 'The fee');
    const months = given(a.months) ? Number(a.months) : null;
    if (months !== null && !(months > 0 && months <= 60)) throw new Ask('The length must be in months.');
    const row: Row = { ...(given(a.new_name) && { name_en: str(a.new_name) }), ...(given(a.name_hindi) && { name_hi: str(a.name_hindi) }), ...(fee !== null && { list_fee: fee }), ...(months && { duration_months: months }), ...(show !== null && { active: show }) };
    if (!Object.keys(row).length) throw new Ask('Ask her what to change: the name, the fee, the months, or whether it is offered.');
    return {
      title: 'do_course_change',
      lines: [row.name_en ? `${course.name_en} → ${row.name_en}` : course.name_en, ...(fee !== null ? [`${formatINR(course.list_fee)} → ${formatINR(fee)}`] : []),
        ...(months ? [`${Number(course.duration_months)} → ${c.t('do_months', { n: months })}`] : []), ...(show !== null ? [shown(show)] : [])],
      careful: fee !== null ? ['Students who already joined keep their agreed fee.'] : [],
      run: async () => { must(await supabase.from('courses').update(row).eq('id', course.id).select().single()); return { saved: true }; },
    };
  }
  const modules = must(await supabase.from('course_modules').select('*').eq('course_id', course.id).order('sort')) as Row[];
  const old = what === 'change_topic' ? pick(named(str(a.name), modules, (x) => [x.title_en, x.title_hi]), (x) => x.title_en, `Ask her which topic: ${modules.map((x) => x.title_en).join('; ')}.`) : null;
  const title = need(str(a.new_name) || (old?.title_en as string | undefined) || str(a.name), 'Ask her what the topic is called.');
  const row = { title_en: title, ...(given(a.name_hindi) && { title_hi: str(a.name_hindi) }), ...(given(a.contents) && { topics: str(a.contents) }) };
  return {
    title: old ? 'do_topic_change' : 'do_topic_add', lines: [course.name_en, old && old.title_en !== title ? `${old.title_en} → ${title}` : title, ...(given(a.contents) ? [str(a.contents)] : [])],
    run: async () => {
      if (old) must(await supabase.from('course_modules').update(row).eq('id', old.id).select().single());
      else must(await supabase.from('course_modules').insert({ ...row, course_id: course.id, sort: Math.max(0, ...modules.map((x) => x.sort)) + 1 }));
      return { saved: true };
    },
  };
}

async function studioSettings(a: Row, c: Ctx): Promise<Plan> {
  const what = oneOf(a.do, ['weekly_off', 'add_holiday', 'remove_holiday', 'add_class_time', 'change_class_time', 'details'], 'What should be changed?');
  const save = async (row: Row) => { must(await supabase.from('settings').update(row).eq('id', true).select().single()); return { saved: true }; };
  const s = await studio();
  const dayName = (d: number | null) => (d === null ? c.t('do_no_day') : weekdayName(d, c.lang, 'long'));

  if (what === 'weekly_off') {
    const none = /^none$/i.test(str(a.weekday));
    const d = none ? null : need(weekdays(a.weekday)?.[0], 'Ask her which day is off. Send "none" for no weekly holiday.');
    return { title: 'do_weekly_off', lines: [`${dayName(s.weekly_off)} → ${dayName(d)}`], run: () => save({ weekly_off: d }) };
  }
  if (what === 'add_holiday' || what === 'remove_holiday') {
    const day = need(realDay(a.day), 'Ask her which date.');
    const old = (must(await supabase.from('holidays').select('*').eq('day', day)) as Row[])[0];
    if (what === 'remove_holiday') {
      if (!old) throw new Ask(`No holiday is set for ${day}.`);
      return {
        title: 'do_holiday_remove', lines: [`${formatDate(day, c.lang)} · ${old.name}`], yes: ['hata', 'हटा'],
        run: async () => { must(await supabase.from('holidays').delete().eq('day', day)); return { saved: true }; },
      };
    }
    const name = need(str(a.name), 'Ask her what the holiday is for.');
    const booked = must(await supabase.from('appointments').select('*').eq('day', day).eq('status', 'booked')) as Row[];
    return {
      title: 'do_holiday_add', lines: [formatDate(day, c.lang), name], careful: booked.length ? [`There are ${booked.length} bookings that day: ${booked.map((b) => b.client_name).join(', ')}.`] : [],
      run: async () => { must(await supabase.from('holidays').upsert({ day, name })); return { saved: true }; },
    };
  }
  if (what === 'details') {
    const limit = whole(a.discount_limit, 'The discount limit');
    if (limit !== null && limit > 100) throw new Ask('The discount limit is a percent, 0 to 100.');
    const link = str(a.review_link);
    if (link && !/^https:\/\/\S+$/.test(link)) throw new Ask('The review link must start with https://. It is easier to paste it on the screen: open "studio".');
    const row: Row = { ...(given(a.name) && { studio_name: str(a.name) }), ...(given(a.phone) && { studio_phone: phoneOf(a.phone) }), ...(limit !== null && { staff_discount_limit: limit }), ...(link && { google_review_url: link }) };
    if (!Object.keys(row).length) throw new Ask('Ask her what to change: the studio name, its phone, or the largest staff discount.');
    return { title: 'do_studio_change', lines: Object.entries(row).map(([k, v]) => (k === 'staff_discount_limit' ? c.t('do_discount_limit', { n: v }) : String(v))), run: () => save(row) };
  }
  const slots = must(await supabase.from('time_slots').select('*').order('start_time')) as Row[];
  const span = (x: Row) => `${formatTime(x.start_time, c.lang)} – ${formatTime(x.end_time, c.lang)}`;
  const at = clock(a.class_time, 'The class time');
  const old = what === 'change_class_time' ? pick(slots.filter((x) => hhmm(x.start_time) === at), span, `Ask her which class: ${slots.map((x) => `${hhmm(x.start_time)}-${hhmm(x.end_time)}`).join(', ')}.`) : null;
  const row = {
    start_time: need(clock(a.from) ?? hhmm(old?.start_time), 'Ask her when the class starts.'), end_time: need(clock(a.to) ?? hhmm(old?.end_time), 'Ask her when the class ends.'),
    seats: whole(a.seats, 'The seats') ?? old?.seats ?? 6, active: given(a.active) ? a.active === true || str(a.active) === 'true' : old?.active ?? true,
  };
  if (row.end_time <= row.start_time) throw new Ask('The class ends before it starts.');
  if (row.seats < 1) throw new Ask('A class needs at least one seat.');
  const here = old ? (must(await supabase.from('enrollments').select('*').eq('slot_id', old.id).eq('status', 'active')) as Row[]).length : 0;
  return {
    title: old ? 'do_class_change' : 'do_class_add', lines: [old && span(old) !== span(row) ? `${span(old)} → ${span(row)}` : span(row), c.t('do_seats', { n: row.seats }), ...(row.active ? [] : [c.t('do_hidden')])],
    careful: here ? [`${here} students come at this time.`] : [],
    run: async () => {
      if (old) must(await supabase.from('time_slots').update(row).eq('id', old.id).select().single());
      else must(await supabase.from('time_slots').insert(row));
      return { saved: true };
    },
  };
}

/** Adding someone here gives no login: an owner sets their first PIN on the Team screen, so no PIN is ever said aloud. */
async function teamMember(a: Row, c: Ctx): Promise<Plan> {
  const what = oneOf(a.do, ['add', 'change', 'stop', 'bring_back'], 'What should be done?');
  const team = await people();
  const jobs = [...new Set(list(a.jobs).map((j) => oneOf(j, ['salon_staff', 'trainer', 'owner'], 'What work do they do?')))];
  const roles = { is_staff: jobs.includes('salon_staff'), is_trainer: jobs.includes('trainer'), is_owner: jobs.includes('owner') };
  const jobText = (r: Row) => [r.is_owner && c.t('role_owner'), r.is_trainer && c.t('role_trainer'), r.is_staff && c.t('role_staff')].filter(Boolean).join(', ');
  const phone = phoneOf(a.phone);

  if (what === 'add') {
    const name = need(str(a.name), 'Ask her the new person\'s name.');
    const word = plainWords(name)[0] ?? '';
    if (!/^[a-z0-9]+$/.test(word)) throw new Ask('Send the name in English letters.');
    if (!jobs.length) throw new Ask('Ask her what work they will do: salon work, teaching in the academy, or both.');
    const same = team.find((p) => plainWords(p.display_name).join(' ') === plainWords(name).join(' '));
    if (same) throw new Ask(`${same.display_name} is already on the team${same.active ? '' : ', but switched off. Use bring_back'}. If this is someone else, ask her for the full name.`);
    const taken = new Set(team.map((p) => p.username));
    const base = word.slice(0, 16).padEnd(3, '0');
    let username = base;
    for (let n = 2; taken.has(username); n++) username = `${base}${n}`;
    return {
      title: 'do_team_add', lines: [name, jobText(roles), ...(phone ? [formatPhone(phone)] : [])],
      run: async () => {
        await manage({ action: 'create', no_login: true, username, display_name: name, phone, language: 'hi', ...roles });
        return { saved: true, note: 'They can be picked for bills and bookings now. They have no login of their own yet.' };
      },
    };
  }

  const p = person(need(str(a.name), 'Ask her who.'), team, c.me);
  if (what === 'stop' || what === 'bring_back') {
    const active = what === 'bring_back';
    if (p.active === active) throw new Ask(`${p.display_name} is already ${active ? 'working in the app' : 'switched off'}.`);
    return {
      title: active ? 'do_team_back' : 'do_team_stop', lines: [p.display_name],
      careful: active ? [] : ['They can no longer be picked for new work, and their login stops. Their old bills stay.'], yes: active ? [] : ['hata', 'हटा', 'band', 'बंद'],
      run: async () => { await manage({ action: 'update', user_id: p.id, active }); return { saved: true }; },
    };
  }
  const name = str(a.new_name);
  if (!name && !phone && !jobs.length) throw new Ask('Ask her what to change: the name, the phone, or the work they do. A PIN is set on the "team" screen, so it is never said aloud.');
  return {
    title: 'do_team_change',
    lines: [name ? `${p.display_name} → ${name}` : p.display_name, ...(phone ? [formatPhone(phone)] : []), ...(jobs.length ? [`${jobText(p)} → ${jobText(roles)}`] : [])],
    run: async () => {
      await manage({ action: 'update', user_id: p.id, ...(name && { display_name: name }), ...(phone && { phone }), ...(jobs.length && roles) });
      return { saved: true };
    },
  };
}

const OFFER_PAY: Record<string, OfferPay> = { all_at_start: 'start', part_each_visit: 'visits', another_way: 'other' };
interface OfferPart { service_id: string | null; label: string | null; qty: number; name: string }

/** What an offer includes: services on the menu, and anything else in her own words. */
async function offerParts(a: Row): Promise<OfferPart[]> {
  const said = list(a.includes) as Row[];
  if (!said.length) return [];
  const m = await menu();
  const parts = said.map((x): OfferPart => {
    const qty = whole(x.times, 'How many times') ?? 1;
    if (qty < 1 || qty > 100) throw new Ask('How many times must be 1 to 100.');
    if (str(x.service)) { const s = serviceFrom(x.service, m); return { service_id: s.id, label: null, qty, name: s.name_en }; }
    const label = need(str(x.own_words), 'Ask her what the offer includes.');
    if (label.length > 100) throw new Ask('Keep each included thing under 100 letters. Put the rest in rules.');
    return { service_id: null, label, qty, name: label };
  });
  if (new Set(parts.map((p) => p.name.toLowerCase())).size !== parts.length) throw new Ask('Send each included thing once, with how many times.');
  return parts;
}

async function offerAction(a: Row, c: Ctx): Promise<Plan> {
  const what = oneOf(a.do, ['new', 'change', 'close', 'open_again', 'add_client', 'service_done', 'undo_service', 'payment', 'undo_payment', 'remove_client'], 'What should be done?');
  const save = async (fn: string, args: Row) => { must(await supabase.rpc(fn, args)); return { saved: true }; };
  const board = await offersBoard();
  const offerFrom = (rows: Offer[], none = 'No offer is running now.') => (rows.length === 1 && !str(a.offer) ? rows[0]!
    : pick(named(str(a.offer), rows, (o) => [o.name]), (o) => o.name, rows.length ? `Ask her which offer: ${rows.map((o) => o.name).join('; ')}.` : none));
  const BILL = 'This only keeps note of the money. A bill still has to be made for it, with "Offer payment" as the service.';

  if (what === 'new' || what === 'change') {
    const old = what === 'change' ? offerFrom(board.filter(isOpen)) : null;
    const name = what === 'change' ? str(a.new_name) || old!.name : need(str(a.offer), 'Ask her what to call the offer.');
    if (board.some((o) => o.live && o.id !== old?.id && plainWords(o.name).join(' ') === plainWords(name).join(' '))) throw new Ask('An offer with that name is already running.');
    const said = await offerParts(a);
    const items = said.length ? said : (old?.items ?? []).map((i): OfferPart => ({ service_id: i.service_id, label: i.label, qty: i.qty, name: i.name_en }));
    if (!items.length) throw new Ask('Ask her what the offer includes, and how many times each.');
    const noPrice = a.no_fixed_price === true;
    const price = noPrice ? null : whole(a.price, 'The price') ?? old?.price ?? null;
    if (what === 'new' && price === null && !noPrice) throw new Ask('Ask her the price of the whole offer, or whether it has no fixed price, like a discount.');
    const pay = given(a.how_clients_pay) ? OFFER_PAY[oneOf(a.how_clients_pay, Object.keys(OFFER_PAY), 'How do clients pay?')]! : old?.pay ?? null;
    if (price && (!pay || (!old?.price && !given(a.how_clients_pay)))) throw new Ask('Ask her how clients pay for this offer: all at the start, a part at each visit, or another way.');
    const details = given(a.rules) ? str(a.rules) : old?.details ?? null;
    if (details && details.length > 1000) throw new Ask('The rules are too long. Make them shorter.');
    if (price && pay === 'other' && !details) throw new Ask('Ask her exactly how clients pay, and send it in rules.');
    const ends = a.no_last_day === true ? null : realDay(a.last_day) ?? old?.ends_on ?? null;
    if (given(a.last_day) && ends && ends < todayIST()) throw new Ask('The last day has already passed. Ask her for the right date.');
    const days = whole(a.days_to_use, 'The days') ?? old?.valid_days ?? null;
    if (days !== null && (days < 1 || days > 1000)) throw new Ask('The days to use it must be 1 to 1000.');
    return {
      title: old ? 'do_offer_change' : 'do_offer_new',
      lines: [name, ...items.map((i) => `${i.name} × ${i.qty}`), ...(price === null ? [] : [`${formatINR(price)}${price ? ` · ${c.t(`offer_pay_${pay ?? 'start'}`)}` : ''}`]),
        ...(ends ? [c.t('offer_till', { date: formatDate(ends, c.lang) })] : []), ...(days ? [`${c.t('offer_days')}: ${days}`] : []), ...(details ? [details] : [])],
      careful: old?.clients.some((x) => x.state === 'going') ? ['Clients already on it keep what they joined for. The change is for new clients.'] : undefined,
      run: () => save('save_offer', { p: { id: old?.id ?? null, name, price, pay: pay ?? 'start', details, ends_on: ends, valid_days: days, items: items.map(({ service_id, label, qty }) => ({ service_id, label, qty })) } }),
    };
  }
  if (what === 'close' || what === 'open_again') {
    const close = what === 'close';
    const o = offerFrom(board.filter((x) => (close ? x.live : !x.live)), close ? undefined : 'No offer is closed.');
    const past = !close && o.ends_on !== null && o.ends_on < todayIST();
    const ends = past && a.no_last_day === true ? null : past ? need(realDay(a.last_day), 'Its last day has passed. Ask her for a new last day, or whether it has none.') : o.ends_on;
    if (!close && ends && ends < todayIST()) throw new Ask('The last day has already passed. Ask her for the right date.');
    return {
      title: close ? 'do_offer_stop' : 'do_offer_change', lines: [o.name, ...(close ? [] : [c.t('offer_running')]), ...(!close && ends ? [c.t('offer_till', { date: formatDate(ends, c.lang) })] : [])], yes: close ? ['band', 'बंद'] : undefined,
      careful: close ? ['New clients cannot join. Those already on it can finish it.'] : undefined,
      run: () => save('save_offer', { p: { id: o.id, name: o.name, price: o.price, pay: o.pay, details: o.details, ends_on: ends, valid_days: o.valid_days, items: o.items, active: !close } }),
    };
  }
  if (what === 'add_client') {
    const o = offerFrom(board.filter((x) => x.live));
    const who = await clientFrom(a);
    const name = need(who.name, 'Ask her for the client\'s name.');
    const phone = need(who.phone, `Ask her for ${name}'s phone number.`);
    if (o.clients.some((x) => x.state === 'going' && x.phone === phone)) throw new Ask(`${name} is already on ${o.name}.`);
    const price = whole(a.price, 'The price') ?? o.price;
    const paid = need(whole(a.paid_now, 'What she paid') ?? (price === 0 ? 0 : null), `Ask her how much ${name} has paid now. Send 0 for nothing.`);
    if (price !== null && paid > price) throw new Ask(`That is more than the price, ${price} rupees. Ask her again.`);
    return {
      title: 'do_offer_join', lines: [`${name} · ${formatPhone(phone)}`, o.name, ...(price === null ? [] : [formatINR(price)]), c.t('offer_paid', { paid: formatINR(paid) })], careful: paid ? [BILL] : undefined,
      run: () => save('join_offer', { p_offer: o.id, p_phone: phone, p_name: name, p_price: price, p_paid: paid }),
    };
  }

  // The rest is about one client who is already on an offer.
  const said = need(str(a.client) || str(a.phone), 'Ask her which client.');
  const phone = phoneOf(a.phone);
  const fits = { service_done: (x: Offer['clients'][number]) => x.state === 'going' || x.state === 'expired', payment: isCurrent, undo_service: () => true, undo_payment: () => true, remove_client: isCurrent }[what];
  const mine = board.flatMap((o) => o.clients.filter((x) => x.state !== 'cancelled' && fits(x) && (phone ? x.phone === phone : sameName(said, x.name))).map((x) => ({ offer: o, client: x })));
  const going = mine.filter((x) => x.client.state === 'going');
  const cards = str(a.offer) ? mine.filter((x) => named(str(a.offer), [x.offer], (o) => [o.name]).length) : going.length ? going : mine;
  const card = pick(cards, (x) => `${x.client.name}, ${x.offer.name}, number ending ${x.client.phone_end}`, `${said} is not on ${str(a.offer) || 'any offer'}${mine.length ? `, only on: ${mine.map((x) => x.offer.name).join('; ')}` : ''}.`);
  const k = card.client;
  const first = (list(a.includes)[0] ?? {}) as Row;
  const service = str(first.service) || str(first.own_words);
  const one = (rows: typeof k.items, none: string) => (!service && rows.length === 1 ? rows[0]! : pick(named(service, rows, (i) => [i.name_en, i.name_hi]), (i) => i.name_en, rows.length ? `Ask her which one: ${rows.map((i) => i.name_en).join('; ')}.` : none));

  if (what === 'service_done') {
    const item = one(k.items.filter((i) => i.used < i.qty), `Everything in ${k.name}'s offer is already done.`);
    const team = await helpers();
    const by = need(given(a.staff) ? person(a.staff, team, c.me) : team.find((p) => p.id === c.me), 'Ask her who did it.');
    return {
      title: 'do_offer_use', lines: [k.name, card.offer.name, item.name_en, c.t('offer_left', { n: item.qty - item.used - 1 }), String(by.display_name)],
      careful: [...(k.state === 'expired' ? [`Her time to use it ended on ${k.valid_till}.`] : []), ...(k.due ? [`She still has ${k.due} rupees to pay on this offer.`] : [])],
      run: () => save('use_offer', { p_item: item.id, p_staff: by.id }),
    };
  }
  if (what === 'undo_service') {
    const item = one(k.items.filter((i) => i.used > 0), `Nothing is marked as done for ${k.name}.`);
    const last = item.uses.at(-1)!;
    return { title: 'do_offer_undo', lines: [k.name, card.offer.name, item.name_en, `${formatDate(last.done_on, c.lang)} · ${last.staff}`], run: () => save('undo_offer_use', { p_use: last.id }) };
  }
  if (what === 'payment') {
    const paid = need(whole(a.paid_now, 'What she paid'), 'Ask her how much was paid.');
    if (!paid) throw new Ask('Ask her how much was paid.');
    if (k.due !== null && paid > k.due) throw new Ask(`${k.name} has only ${k.due} rupees left to pay on ${card.offer.name}. Ask her again.`);
    return {
      title: 'do_offer_pay', lines: [k.name, card.offer.name, c.t('offer_paid', { paid: formatINR(paid) }), ...(k.due !== null ? [c.t('offer_due', { due: formatINR(k.due - paid) })] : [])], careful: [BILL],
      run: () => save('pay_offer', { p_id: k.id, p_amount: paid }),
    };
  }
  if (what === 'undo_payment') {
    const last = need(k.payments.at(-1), `No payment is noted for ${k.name}.`);
    return { title: 'do_offer_undo', lines: [k.name, card.offer.name, `${formatDate(last.paid_on, c.lang)} · ${formatINR(last.amount)}`], careful: ['If a bill was made for it, that bill stays.'], run: () => save('undo_offer_payment', { p_payment: last.id }) };
  }
  return {
    title: 'do_offer_off', lines: [k.name, card.offer.name], yes: ['hata', 'हटा'], careful: ['What she has had and paid so far stays in the records. This cannot be undone.'],
    run: () => save('cancel_client_offer', { p_id: k.id }),
  };
}

async function membership(a: Row, c: Ctx): Promise<Plan> {
  const what = oneOf(a.do, ['new_card', 'change_card', 'stop_card', 'bring_back_card', 'give', 'renew', 'cancel'], 'What should be done?');
  const save = async (fn: string, args: Row) => { must(await supabase.rpc(fn, args)); return { saved: true }; };
  const board = await membershipsBoard();
  const cardFrom = (rows: typeof board, said = str(a.card)) => (rows.length === 1 && !said ? rows[0]!
    : pick(named(said, rows, (x) => [x.name]), (x) => x.name, rows.length ? `Ask her which card: ${rows.map((x) => x.name).join('; ')}.` : 'There is no such kind of card yet. She can make one first.'));
  const gives = (x: { valid_days: number | null; discount_percent: number | null; benefits: string | null }) => [
    x.valid_days ? c.t('card_days_n', { n: x.valid_days }) : c.t('card_no_end'), ...(x.discount_percent ? [c.t('card_off', { n: x.discount_percent })] : []), ...(x.benefits ? [x.benefits] : [])];

  if (what === 'new_card' || what === 'change_card') {
    const old = what === 'change_card' ? cardFrom(board) : null;
    const name = old ? str(a.new_name) || old.name : need(str(a.card), 'Ask her the name of the card.');
    if (board.some((x) => x.id !== old?.id && x.active && plainWords(x.name).join(' ') === plainWords(name).join(' '))) throw new Ask('There is already a card with that name.');
    const price = need(whole(a.price, 'The price') ?? old?.price, 'Ask her the price of the card.');
    const days = a.never_ends === true ? null : whole(a.valid_days, 'The days') ?? old?.valid_days ?? null;
    if (!old && days === null && a.never_ends !== true) throw new Ask('Ask her how long the card is valid, such as one year (365 days), or whether it never ends.');
    if (days !== null && (days < 1 || days > 3650)) throw new Ask('The days must be 1 to 3650.');
    const off = given(a.discount_percent) ? whole(a.discount_percent, 'The discount') || null : old?.discount_percent ?? null;
    if (off !== null && off > 100) throw new Ask('The discount must be 1 to 100 percent.');
    const benefits = given(a.benefits) ? str(a.benefits) : old?.benefits ?? null;
    if (benefits && benefits.length > 1000) throw new Ask('The benefits are too long. Make them shorter.');
    if (!off && !benefits) throw new Ask('Ask her what the card gives: a discount on every visit, or something else.');
    return {
      title: old ? 'do_card_change' : 'do_card_new', lines: [name, formatINR(price), ...gives({ valid_days: days, discount_percent: off, benefits })],
      careful: old?.members.some((m) => m.state === 'active') ? ['Clients who already have this card keep what they took it for. The change is for new cards.'] : undefined,
      run: () => save('save_card_type', { p: { id: old?.id ?? null, name, price, valid_days: days, discount_percent: off, benefits } }),
    };
  }
  if (what === 'stop_card' || what === 'bring_back_card') {
    const stop = what === 'stop_card';
    const { members: _, ...x } = cardFrom(board.filter((y) => y.active === stop));
    return {
      title: 'do_card_change', lines: [x.name, c.t(stop ? 'card_stopped' : 'card_giving')], yes: stop ? ['band', 'बंद'] : undefined,
      careful: stop ? ['It will not be given to new clients. Those who have it can still use it.'] : undefined,
      run: () => save('save_card_type', { p: { ...x, active: !stop } }),
    };
  }
  const giving = board.filter((x) => x.active);
  if (what === 'give') {
    const x = cardFrom(giving);
    const who = await clientFrom(a);
    const name = need(who.name, 'Ask her for the client\'s name.');
    const phone = need(who.phone, `Ask her for ${name}'s phone number.`);
    if (board.some((y) => y.members.some((m) => m.phone === phone && (m.state === 'active' || m.state === 'upcoming')))) throw new Ask(`${name} already has a card. Ask her whether to renew it.`);
    const price = whole(a.price, 'The price') ?? x.price;
    const no = str(a.card_no) || null;
    return {
      title: 'do_card_give', lines: [`${name} · ${formatPhone(phone)}`, x.name, ...(no ? [no] : []), formatINR(price), ...gives(x)], careful: price ? ['A bill still has to be made for the money, with "Membership card" as the service.'] : undefined,
      run: () => save('give_membership', { p_type: x.id, p_phone: phone, p_name: name, p_price: price, p_card_no: no }),
    };
  }
  const phone = phoneOf(a.phone);
  const said = need(str(a.client) || str(a.card_no) || str(a.phone), 'Ask her which client.');
  const rows = board.flatMap((x) => x.members.filter((m) => !m.renewed && m.state !== 'cancelled' && (what === 'renew' || m.state !== 'expired')
    && (phone ? m.phone === phone : sameName(said, m.name) || m.card_no.toLowerCase() === said.toLowerCase())).map((m) => ({ card: x, member: m })));
  const { card, member } = pick(rows, (r) => `${r.member.name}, card ${r.member.card_no}`, `${said} has no card.`);
  if (what === 'cancel') {
    return {
      title: 'do_card_cancel', lines: [member.name, `${card.name} · ${member.card_no}`], yes: ['cancel', 'radd', 'रद्द', 'कैंसल', 'कैंसिल'], careful: ['She cannot use it any more, and this cannot be undone.'],
      run: () => save('cancel_membership', { p_id: member.id }),
    };
  }
  if (!member.ends_on) throw new Ask(`${member.name}'s card never ends, so there is nothing to renew.`);
  if (member.state === 'upcoming') throw new Ask(`${member.name}'s next card is already given. It starts on ${member.starts_on}.`);
  const x = str(a.card) ? cardFrom(giving) : card.active ? card : cardFrom(giving);
  const price = whole(a.price, 'The price') ?? x.price;
  const start = member.state === 'active' ? addDays(member.ends_on, 1) : todayIST();
  return {
    title: 'do_card_renew', lines: [member.name, `${x.name} · ${member.card_no}`, formatINR(price), c.t('card_from', { date: formatDate(start, c.lang) }), ...gives(x)],
    careful: price ? ['A bill still has to be made for the money, with "Membership card" as the service.'] : undefined,
    run: () => save('give_membership', { p_type: x.id, p_phone: member.phone, p_name: member.name, p_price: price, p_renew: true }),
  };
}

async function thisApp(a: Row, c: Ctx): Promise<Plan> {
  const what = oneOf(a.do, ['backup', 'language'], 'What should be done?');
  if (what === 'backup') return { title: 'backup_title', lines: [c.t('do_backup')], run: async () => { await saveBackup(); return { saved: true, note: 'The Excel file is in the downloads of this phone.' }; } };
  const to = oneOf(a.language, ['hindi', 'english'], 'Which language should the app be in?');
  return { title: 'language', lines: [to === 'hindi' ? 'हिंदी' : 'English'], run: async () => { c.setLang(to === 'hindi' ? 'hi' : 'en'); return { saved: true }; } };
}

/** Someone asked about a service or a course; or what became of it. */
async function enquiry(a: Row, c: Ctx): Promise<Plan> {
  const what = oneOf(a.do, ['new', 'change', 'booked', 'not_coming', 'open_again'], 'What should be done?');
  const said = need(str(a.name), 'Ask her who asked.');
  const phone = phoneOf(a.phone);
  let old: Row | null = null;
  if (what !== 'new') {
    const states: EnquiryStatus[] = what === 'open_again' ? ['booked', 'lost'] : what === 'change' ? ['open', 'booked', 'lost'] : ['open'];
    const rows = (await Promise.all(states.map(enquiries))).flat();
    const hits = rows.filter((e) => sameName(said, e.name));
    old = pick(hits, (e) => `${e.name}, ${e.wants}, asked on ${e.asked_on}`, `No such enquiry from ${said}. Names: ${closestNames(said, rows.map((e) => e.name)).join(', ') || 'none'}.`);
  }
  const wants = given(a.wants) ? oneOf(a.wants, WANTS, 'What does she want?') : old?.wants ?? need(null, `Ask her what ${said} wants: ${WANTS.join(', ')}.`);
  const day = realDay(a.event_day, 'The date of the event');
  const price = whole(a.price_told, 'The price');
  const heard = given(a.heard_from) ? oneOf(a.heard_from, SOURCES, 'Where did she hear about the salon?') : null;
  const lost = what === 'not_coming' ? oneOf(a.why_not, LOST, 'Ask her why she is not coming.') : null;
  const id = (old?.id as string | undefined) ?? crypto.randomUUID();
  const row: Row = {
    ...(what === 'new' && { name: said }), ...(given(a.new_name) && { name: str(a.new_name) }), ...(phone && { phone }),
    ...((what === 'new' || given(a.wants)) && { wants }), ...(day && { event_day: day }), ...(price !== null && { price_told: price }), ...(heard && { heard_from: heard }),
    ...(given(a.note) && { note: [old?.note, str(a.note)].filter(Boolean).join('\n').slice(0, 1000) }),
    ...(what === 'booked' && { status: 'booked', lost_reason: null }), ...(lost && { status: 'lost', lost_reason: lost }), ...(what === 'open_again' && { status: 'open', lost_reason: null }),
  };
  if (!Object.keys(row).length) throw new Ask('Ask her what to change.');
  return {
    title: what === 'new' ? 'enq_new' : 'enq_change',
    lines: [
      [row.name ?? old?.name, phone && formatPhone(phone)].filter(Boolean).join(' · '),
      [c.t(`enq_wants_${wants as typeof WANTS[number]}`), day && formatDate(day, c.lang)].filter(Boolean).join(' · '),
      ...(price !== null ? [c.t('enq_told', { amount: formatINR(price) })] : []),
      ...(heard ? [`${c.t('bill_heard')}: ${c.t(`source_${heard}`)}`] : []),
      ...(row.note ? [row.note as string] : []),
      ...(what === 'booked' ? [c.t('enq_booked')] : what === 'open_again' ? [c.t('enq_open')] : lost ? [`${c.t('enq_lost')}: ${c.t(`enq_lost_${lost}`)}`] : []),
    ],
    careful: what === 'new' && !phone ? ['There is no phone number, so nobody can call her back. Say she can give it now, but do not wait for it.'] : [],
    run: async () => {
      must(what === 'new' ? await supabase.from('enquiries').upsert({ id, ...row }) : await supabase.from('enquiries').update(row).eq('id', id));
      return { saved: true };
    },
  };
}

/** Something is broken, or she wants something made: it goes to whoever looks after the app. */
async function askForHelp(a: Row, c: Ctx): Promise<Plan> {
  const text = need(str(a.text), 'Ask her what she needs, or what is not working.').slice(0, 1000);
  const request = crypto.randomUUID();
  return {
    title: 'help_title', lines: [text], link: helpLink(c.t, text, (await studio()).helper_phone),
    run: async () => { must(await supabase.rpc('ask_help', { p_text: text, p_request: request })); return { opened: true }; },
  };
}

// ---------- WhatsApp and screens ----------

const first = (n: string | null | undefined) => (n ?? '').trim().split(/\s+/)[0] ?? '';
async function whatsapp(a: Row, c: Ctx): Promise<Plan> {
  const kind = oneOf(a.kind, ['booking_confirm', 'booking_reminder', 'fee_reminder', 'udhaar_reminder', 'come_back', 'birthday', 'review', 'own_words'], 'Which message?');
  const s = await studio();
  const name = s.studio_name;
  let phone: string | null;
  let who: string;
  let text: string;
  let after: () => PromiseLike<unknown> = async () => undefined;

  if (kind === 'booking_confirm' || kind === 'booking_reminder') {
    const b = await bookingFrom({ ...a, client: a.to, on_day: a.day }, todayIST());
    const held = sum((must(await supabase.from('appointment_advances').select('amount').eq('appointment_id', b.id).eq('voided', false)) as Row[]).map((x) => x.amount));
    text = bookingMessage({ t: c.t, lang: c.lang, studio: name, kind: kind === 'booking_confirm' ? 'confirm' : 'remind', name: b.client_name, day: b.day, time: b.start_time, services: b.services_text, advance: held });
    [phone, who] = [b.client_phone, b.client_name];
    if (kind === 'booking_reminder') after = () => supabase.from('appointments').update({ reminded_on: todayIST() }).eq('id', b.id);
  } else if (kind === 'fee_reminder') {
    const status = await all((x, y) => supabase.from('enrollment_fee_status').select('*').order('enrollment_id').range(x, y));
    const { student: st, enrollment: e, course } = await courseOfStudent({ student: a.to, course: a.course }, (x) => (status.find((f) => f.enrollment_id === x.id)?.balance ?? 0) > 0);
    const f = status.find((x) => x.enrollment_id === e.id);
    if (!f || !(f.overdue_amount > 0 || f.next_due_amount > 0)) throw new Ask(`${st.full_name} has no fees due.`);
    const late = f.overdue_amount > 0;
    text = reminderMessage({ t: c.t, lang: c.lang, studio: name, student: st.full_name, course: c.lang === 'hi' && course.name_hi ? course.name_hi : course.name_en, amount: late ? f.overdue_amount : f.next_due_amount, date: late ? f.oldest_overdue_date : f.next_due_date, overdue: late });
    [phone, who] = [st.whatsapp ?? st.phone, st.full_name];
  } else if (kind === 'udhaar_reminder') {
    const w = await knownClient({ client: a.to, phone: a.phone });
    const owed = (must(await supabase.rpc('udhaar_for_phone', { p_phone: w.phone })) as Row[]).filter((x) => x.outstanding > 0);
    if (!owed.length) throw new Ask(`${w.name} owes nothing.`);
    text = c.t('udhaar_remind_msg', { name: first(w.name), studio: name, amount: formatINR(sum(owed.map((x) => x.outstanding))), date: formatDate(owed.map((x) => x.visit_date as string).sort()[0]!, c.lang) });
    [phone, who] = [w.phone, w.name];
  } else if (kind === 'own_words' && given(a.to) && !given(a.phone)) {
    // Her own words can go to a client or a student.
    const w = await clientFrom({ client: a.to });
    const st = w.phone ? null : await studentFrom({ student: a.to });
    text = need(str(a.text), 'Ask her what the message should say.');
    [phone, who] = w.phone ? [w.phone, w.name ?? ''] : [st!.whatsapp ?? st!.phone, st!.full_name];
  } else {
    const w = await knownClient({ client: a.to, phone: a.phone });
    [phone, who] = [w.phone, w.name];
    if (kind === 'birthday') {
      text = birthdayMessage({ t: c.t, studio: name, name: w.name });
      after = () => supabase.from('client_followups').insert({ client_phone: w.phone, kind: 'birthday' });
    } else if (kind === 'review') {
      if (!s.google_review_url) throw new Ask('The Google review link is not in the app yet. It is added on the "studio" screen.');
      text = reviewMessage({ t: c.t, studio: name, name: w.name, link: s.google_review_url });
      after = () => supabase.rpc('mark_review_asked', { p_phone: w.phone });
    } else if (kind === 'come_back') {
      const [due, card] = await Promise.all([
        supabase.rpc('clients_due').then((r) => (must(r) as DueClient[]).find((x) => x.client_phone === w.phone)?.due),
        supabase.rpc('client_card', { p_phone: w.phone }).then((r) => must(r) as Row | null),
      ]);
      if (!due && card?.last_visit === todayIST()) throw new Ask(`${w.name} was here today, so a reminder would look odd. Ask her what the message should say, and use own_words.`);
      // Not due by the app's count, but she wants to write: go by the last visit.
      if (!due && !card?.last_visit) throw new Ask(`${w.name} has not been to the salon yet. Ask her what the message should say, and use own_words.`);
      const about = due ?? [{ name_en: (card!.last_services as string).split(', ')[0]!, name_hi: null, done_on: card!.last_visit } as unknown as DueService];
      text = dueMessage({ t: c.t, lang: c.lang, studio: name, client: { client_name: w.name, due: about }, today: todayIST() });
      after = () => supabase.from('client_followups').insert({ client_phone: w.phone, kind: 'reminded' });
    } else text = need(str(a.text), 'Ask her what the message should say.');
  }
  const link = phone ? waLink(phone, text) : null;
  if (!link) throw new Ask(`There is no phone number saved for ${who}.`);
  return { title: 'do_whatsapp', lines: [`${who} · ${formatPhone(phone!)}`, text], link, run: async () => { await after(); return { opened: true }; } };
}

/** An answer in a WhatsApp chat. The app sends it itself, after her yes. */
async function whatsappReply(a: Row): Promise<Plan> {
  const said = need(str(a.phone) || str(a.to), 'Ask her who the reply is for.');
  const text = need(str(a.text), 'Ask her what the reply should say.');
  const hindi = need(str(a.hindi), 'Send the same reply in Hindi too, in "hindi", so she can check it.');
  if (text.length > 1000) throw new Ask('That is too long for one message. Make it shorter.');
  const every = await chats();
  const chat = pick(chatsOf(said, every), (x) => `${x.name} (number ending ${x.phone.slice(-4)})`,
    `No WhatsApp chat with ${said}. Chats: ${every.slice(0, 8).map((x) => x.name).join(', ') || 'none'}. To write to someone first, use the whatsapp tool.`);
  if (!chat.canReply) throw new Ask(`${chat.name}'s last message is more than 24 hours old, so WhatsApp does not let the app reply. Tell her, and offer the whatsapp tool with own_words: she then taps send in WhatsApp herself.`);
  let request = crypto.randomUUID();
  return {
    title: 'do_wa_reply', lines: [`${chat.name} · ${formatPhone(chat.phone)}`, text, hindi], sends: true, yes: ['bhej', 'bhejo', 'send', 'भेज', 'भेजो', 'सेंड'],
    run: async () => {
      try {
        return { saved: true, ...(await sendReply(chat.phone, text, request)) };
      } catch (e) {
        // It surely did not go, so another try is a new message. If that is not certain, the old id stops a second copy.
        if (e instanceof Error && /not sent/i.test(e.message)) request = crypto.randomUUID();
        throw e;
      }
    },
  };
}

export const SCREENS: Record<string, string> = {
  home: '/', summary: '/morning', daily_video: '/videos', new_bill: '/salon/new', salon_today: '/salon', close_day: '/salon/close', udhaar: '/salon/udhaar', staff_work: '/salon/work', notebook_check: '/salon/notebook', offers: '/offers', memberships: '/memberships', call_back: '/salon/callback', enquiries: '/enquiries',
  bookings: '/bookings', new_booking: '/bookings/new', clients: '/clients', reports: '/reports', classes: '/classes', students: '/students', new_student: '/students/new', fees: '/fees',
  help: '/help', more: '/more', prices: '/more/catalog', courses: '/more/courses', team: '/more/team', class_times_and_holidays: '/more/slots', studio: '/more/studio', backup: '/more/backup', history: '/more/history', my_account: '/account',
};
async function openScreen(a: Row, c: Ctx): Promise<Row> {
  const screen = str(a.screen);
  if (!Object.hasOwn(SCREENS, screen)) throw new Ask(`No such screen. Screens: ${Object.keys(SCREENS).join(', ')}.`);
  let path = SCREENS[screen]!;
  if (screen === 'clients' && given(a.name)) path = `/clients/${(await knownClient({ client: a.name })).phone}`;
  if (screen === 'students' && given(a.name)) path = `/students/${(await studentFrom({ student: a.name })).id}`;
  const day = realDay(a.day);
  if (day && screen === 'bookings') path += `?d=${day}`;
  if (day && (screen === 'salon_today' || screen === 'close_day' || screen === 'notebook_check')) path += `?day=${day}`;
  c.go(path);
  return { opened: screen, note: 'She can see it now. Say so in a few words.' };
}

export const ACTIONS = {
  booking, bill, udhaar_payment: udhaarPayment, close_day: closeDay, client,
  attendance, fees, admission, student, progress,
  price_list: priceList, studio_settings: studioSettings, team_member: teamMember, this_app: thisApp, offer: offerAction, membership, enquiry, ask_for_help: askForHelp, whatsapp, whatsapp_reply: whatsappReply,
} satisfies Record<string, (a: Row, c: Ctx) => Promise<Plan>>;

/** A plan to say back to her, a finished answer, or a question to ask. */
export async function act(name: string, args: Row, ctx: Ctx): Promise<{ plan: Plan } | { answer: Row }> {
  try {
    if (name === 'open_screen') return { answer: await openScreen(args, ctx) };
    if (!Object.hasOwn(ACTIONS, name)) return { answer: { error: 'Unknown tool.' } };
    return { plan: await ACTIONS[name as keyof typeof ACTIONS](args, ctx) };
  } catch (e) {
    if (e instanceof Ask) return { answer: { nothing_saved: true, nothing_on_her_screen: true, ask_her: e.message } };
    throw e;
  }
}
