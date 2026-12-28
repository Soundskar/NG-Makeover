import { needsPrice } from '../salon/data';
import type { Service } from '../../lib/types';

// "Priya, facial and threading, 800 cash": which facial, which threading, and how
// the 800 splits, worked out from the menu and from what she had before.

export interface Said {
  /** What the words could mean on the menu. */
  options: Service[];
  /** A price she said for this one. */
  price: number | null;
}
export interface Picked { service: Service; price: number }
export type Reading =
  | { ok: true; lines: Picked[]; guessed: number[] }
  /** Item `item` could be several things, or has no fixed price. */
  | { ok: false; item: number; why: 'which' | 'price'; options: Service[] };

const TOO_MANY = 2000;
const low = (s: Service) => s.price_min ?? s.price;
const high = (s: Service) => s.price_max ?? (s.is_variable ? Infinity : s.price);

/** Could these services come to this total? */
function canBe(services: Service[], said: Said[], total: number): boolean {
  const add = (end: (s: Service) => number) => services.reduce((n, s, i) => n + (said[i]!.price ?? end(s)), 0);
  return add(low) <= total && total <= add(high);
}

/** `had` is what this client had before, latest first. */
export function readBill(heard: Said[], total: number | null, had: string[]): Reading {
  // A price she said rules out what doesn't cost that, if anything does.
  const said = heard.map((x) => {
    const near = x.price === null ? [] : x.options.filter((s) => x.price! >= low(s) && x.price! <= high(s));
    return near.length ? { ...x, options: near } : x;
  });
  const place = (s: Service) => { const i = had.indexOf(s.id); return i < 0 ? Infinity : i; };
  const guessed = heard.flatMap((x, i) => (x.options.length > 1 ? [i] : []));

  // Every way to read her words, kept only if the money can be right. If none can, there was a discount or a slip: the bill asks.
  let ways: Service[][] | null = null;
  if (total !== null && said.reduce((n, x) => n * x.options.length, 1) <= TOO_MANY) {
    ways = said.reduce<Service[][]>((all, x) => all.flatMap((c) => x.options.map((s) => [...c, s])), [[]]).filter((w) => canBe(w, said, total));
    if (!ways.length) ways = null;
  }

  const services: Service[] = [];
  for (const [i, x] of said.entries()) {
    const options = ways ? x.options.filter((s) => ways!.some((w) => w[i] === s)) : x.options;
    const service = options.length === 1 ? options[0]! : [...options].filter((s) => place(s) < Infinity).sort((a, b) => place(a) - place(b))[0];
    if (!service) return { ok: false, item: i, why: 'which', options };
    ways = ways && ways.filter((w) => w[i] === service);
    services.push(service);
  }

  const prices = services.map((s, i) => said[i]!.price ?? (needsPrice(s) ? null : s.price));
  const open = prices.flatMap((p, i) => (p === null ? [i] : []));
  if (open.length) {
    // The money left goes to the one thing without a fixed price. With two, only she knows.
    const s = services[open[0]!]!;
    const rest = (total ?? NaN) - prices.reduce<number>((n, p) => n + (p ?? 0), 0);
    if (open.length > 1 || !(rest >= low(s) && rest <= high(s))) return { ok: false, item: open[0]!, why: 'price', options: [s] };
    prices[open[0]!] = rest;
  }
  return { ok: true, lines: services.map((service, i) => ({ service, price: prices[i]! })), guessed };
}
