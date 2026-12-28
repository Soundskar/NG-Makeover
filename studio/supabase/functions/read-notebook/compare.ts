// Compares what the notebook says with the day's bills. Plain rules, no AI, so
// the same page and the same bills always give the same answer.

export type Paid = 'cash' | 'upi' | 'card' | 'udhaar';
/** One row of the notebook, as read from the photo. */
export interface Entry {
  page: string;
  client: string | null;
  /** service is null when it is not on the menu, or could not be told apart. */
  services: { service: string | null; written: string }[];
  staff: string[];
  amount: number | null;
  paid: Paid | null;
  /** The reader was not certain of something in this row. */
  unsure: boolean;
}
export interface Bill {
  id: string; client: string | null; total: number; by: string;
  cash: number; upi: number; card: number; udhaar: number; advance: number;
  lines: { service: string | null; name: string; amount: number; staff: string[] }[];
}
export type Diff =
  | { what: 'amount'; book: number; app: number }
  | { what: 'client'; book: string; app: string }
  | { what: 'service_missing_in_app' | 'service_missing_in_book'; names: string[] }
  | { what: 'staff'; book: string[]; app: string[] }
  | { what: 'paid'; book: Paid };
export interface Item {
  state: 'match' | 'different' | 'unsure' | 'only_book' | 'only_app';
  bill: string | null;
  client: string | null;
  services: string[];
  staff: string[];
  amount: number | null;
  diffs: Diff[];
  pages: string[];
  by: string | null;
}

const plain = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{M}\p{N} ]/gu, '')
  .replace(/\b(mrs|mr|ms|miss|ji|didi|mam|maam|madam|aunty|bhabhi)\b/g, '').replace(/\s+/g, ' ').trim();

/** Letters to add, drop, change or swap to get from one to the other. */
function distance(a: string, b: string): number {
  const d = [Array.from({ length: b.length + 1 }, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    d[i] = [i];
    for (let j = 1; j <= b.length; j++) {
      d[i]![j] = Math.min(d[i]![j - 1]! + 1, d[i - 1]![j]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  }
  return d[a.length]![b.length]!;
}

/** null = one of them has no name, so it says nothing. */
export function sameName(a: string | null, b: string | null): boolean | null {
  const x = plain(a ?? ''), y = plain(b ?? '');
  // Pages are read in English letters, so a name saved in Hindi can't be compared.
  if (!x || !y || /\p{Script=Devanagari}/u.test(x) !== /\p{Script=Devanagari}/u.test(y)) return null;
  const close = (p: string, q: string) => distance(p, q) <= Math.floor(Math.max(p.length, q.length) / 3);
  return close(x, y) || close(x.split(' ')[0]!, y.split(' ')[0]!);
}

const sum = (n: number[]) => n.reduce((a, b) => a + b, 0);

/** Which of the bill's remaining lines this row stands for. */
function linesFor(e: Entry, b: Bill, free: number[]): { lines: number[]; found: number; known: number } {
  const left = [...free];
  const lines: number[] = [];
  const known = e.services.filter((s) => s.service);
  for (const s of known) {
    const same = left.filter((i) => b.lines[i]!.service === s.service);
    const i = same.find((n) => b.lines[n]!.amount === e.amount) ?? same[0];
    if (i !== undefined) { lines.push(i); left.splice(left.indexOf(i), 1); }
  }
  const found = lines.length;
  // Something on the row is not on the menu list: go by the money instead.
  if (known.length < e.services.length || !e.services.length) {
    if (e.amount != null && sum([...lines, ...left].map((i) => b.lines[i]!.amount)) === e.amount) lines.push(...left);
    else if (!lines.length) {
      const one = left.find((i) => b.lines[i]!.amount === e.amount);
      lines.push(...(one !== undefined ? [one] : left));
    }
  }
  return { lines, found, known: known.length };
}

function score(e: Entry, b: Bill, free: number[]): number {
  if (!free.length) return -9;
  const { lines, found, known } = linesFor(e, b, free);
  const name = sameName(e.client, b.client);
  let s = name === null ? 0 : name ? 3 : -3;
  if (known) s += found ? (3 * found) / known : -1;
  if (e.amount != null && [sum(lines.map((i) => b.lines[i]!.amount)), sum(free.map((i) => b.lines[i]!.amount))].includes(e.amount)) s += 3;
  if (e.staff.length) s += b.lines.some((l) => l.staff.some((p) => e.staff.includes(p))) ? 1 : -1;
  return s;
}

export function compare(entries: Entry[], bills: Bill[]): Item[] {
  const free = new Map(bills.map((b) => [b.id, b.lines.map((_, i) => i)]));
  const rows = new Map<string, Entry[]>(bills.map((b) => [b.id, []]));
  let open = [...entries];
  // Surest pair first, so a doubtful row never takes a bill that clearly belongs to another.
  while (open.length) {
    let best: { e: Entry; b: Bill; s: number } | null = null;
    for (const e of open) for (const b of bills) {
      const s = score(e, b, free.get(b.id)!);
      if (s >= 2 && (!best || s > best.s)) best = { e, b, s };
    }
    if (!best) break;
    const { e, b } = best;
    const took = linesFor(e, b, free.get(b.id)!).lines;
    // It is this bill, but none of its services: the whole bill is what differs.
    free.set(b.id, took.length ? free.get(b.id)!.filter((i) => !took.includes(i)) : []);
    if (!took.length) (b as Bill & { odd?: boolean }).odd = true;
    rows.get(b.id)!.push(e);
    open = open.filter((x) => x !== e);
  }

  const items: Item[] = bills.map((b) => {
    const mine = rows.get(b.id)!;
    const appStaff = [...new Set(b.lines.flatMap((l) => l.staff))];
    const base = { bill: b.id, client: b.client, services: b.lines.map((l) => l.name), staff: appStaff, amount: b.total, by: b.by };
    if (!mine.length) return { ...base, state: 'only_app', diffs: [], pages: [] };
    const diffs: Diff[] = [];
    const amounts = mine.map((e) => e.amount);
    const book = amounts.includes(null) ? null : sum(amounts as number[]);
    if (book != null && book !== b.total) diffs.push({ what: 'amount', book, app: b.total });
    const wrong = mine.find((e) => sameName(e.client, b.client) === false);
    if (wrong) diffs.push({ what: 'client', book: wrong.client!, app: b.client! });

    const have = b.lines.map((l) => l.service);
    const extra = mine.flatMap((e) => e.services).filter((s) => {
      const i = s.service ? have.indexOf(s.service) : 0;
      if (s.service && i >= 0) have.splice(i, 1);
      return i < 0;
    }).map((s) => s.written);
    if (extra.length) diffs.push({ what: 'service_missing_in_app', names: extra });
    const odd = (b as Bill & { odd?: boolean }).odd;
    const unnamed = mine.some((e) => !e.services.length || e.services.some((s) => !s.service));
    const missing = (odd ? b.lines.map((_, i) => i) : free.get(b.id)!).map((i) => b.lines[i]!.name);
    if (missing.length && !(unnamed && book === b.total)) diffs.push({ what: 'service_missing_in_book', names: missing });

    const staff = [...new Set(mine.flatMap((e) => e.staff))];
    if (staff.some((p) => !appStaff.includes(p))) diffs.push({ what: 'staff', book: staff, app: appStaff });
    const paid = mine.find((e) => e.paid && !b[e.paid] && b.total > b.advance)?.paid;
    if (paid) diffs.push({ what: 'paid', book: paid });

    const unsure = book == null || mine.some((e) => e.unsure);
    return { ...base, state: diffs.length ? 'different' : unsure ? 'unsure' : 'match', diffs, pages: [...new Set(mine.map((e) => e.page))] };
  });
  return [...items, ...open.map((e): Item => ({
    state: 'only_book', bill: null, client: e.client, services: e.services.map((s) => s.written), staff: e.staff,
    amount: e.amount, diffs: [], pages: [e.page], by: null,
  }))];
}

/** The same row, read from two photos. */
function sameRow(a: Entry, b: Entry): boolean {
  if (a.amount !== b.amount || sameName(a.client, b.client) === false) return false;
  return a.services.some((x) => b.services.some((y) => (x.service && x.service === y.service) || plain(x.written) === plain(y.written)));
}
/** Could be the same row, read differently: her name, or the service with no name to go by. */
const maybeSameRow = (a: Entry, b: Entry) => {
  const name = sameName(a.client, b.client);
  return name ?? a.services.some((x) => b.services.some((y) => x.service && x.service === y.service));
};

/**
 * A page is often photographed again: clearer, or later in the day with more
 * rows. Such a page counts once, going by the newest photo.
 */
export function withoutRepeats(pages: { id: string; rows: Entry[] }[]): { rows: Entry[]; repeats: string[] } {
  const kept: { id: string; rows: Entry[] }[] = [];
  const repeats: string[] = [];
  for (const page of pages) {
    for (let k = kept.length - 1; k >= 0; k--) {
      const old = kept[k]!;
      const restNew = [...page.rows];
      const restOld: Entry[] = [];
      const pairs: [Entry, Entry][] = [];
      for (const o of old.rows) {
        const i = restNew.findIndex((n) => sameRow(o, n));
        if (i < 0) restOld.push(o); else pairs.push([o, restNew.splice(i, 1)[0]!]);
      }
      const smaller = Math.min(old.rows.length, page.rows.length);
      const named = pairs.some(([o, n]) => sameName(o.client, n.client) === true);
      if (!pairs.length || pairs.length < smaller * 0.6 || !(named || pairs.length >= 3)) continue;
      // The same page. The newest reading stands, unless only the older one was sure of a row.
      const clearer = new Map(pairs.filter(([o, n]) => n.unsure && !o.unsure).map(([o, n]) => [n, o]));
      const rows = page.rows.map((n) => clearer.get(n) ?? n);
      for (const o of restOld) {
        const i = restNew.findIndex((n) => maybeSameRow(o, n));
        if (i >= 0) restNew.splice(i, 1); else rows.push(o);
      }
      kept.splice(k, 1);
      repeats.push(old.id);
      page.rows = rows;
      break;
    }
    kept.push(page);
  }
  return { rows: kept.flatMap((p) => p.rows), repeats };
}

/** Staff see only their own work and the rows of pages they photographed. */
export const visibleTo = (items: Item[], me: string, myPages: string[]) =>
  items.filter((i) => i.staff.includes(me) || i.by === me || i.pages.some((p) => myPages.includes(p)));
