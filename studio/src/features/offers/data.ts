import { useQuery } from '@tanstack/react-query';
import { must, supabase } from '../../lib/supabase';
import type { Named } from '../../lib/types';

/** A service on the menu, or anything else in words (label). */
export interface OfferItem extends Named { service_id: string | null; label: string | null; qty: number }
export type OfferPay = 'start' | 'visits' | 'other';
export interface ClientItem extends Named {
  id: string; qty: number; used: number;
  uses: { id: string; done_on: string; staff: string }[];
}
export interface OfferClient {
  id: string;
  name: string;
  /** Only the owner gets the whole number. */
  phone: string | null;
  phone_end: string;
  // What she agreed, paid and owes reaches only the owner. Employees get just the payments they noted today.
  price: number | null;
  pay: OfferPay;
  details: string | null;
  paid: number | null;
  /** Null when the offer has no fixed price. */
  due: number | null;
  payments: { id: string; amount: number; paid_on: string }[];
  joined_on: string;
  valid_till: string | null;
  state: 'going' | 'finished' | 'expired' | 'cancelled';
  items: ClientItem[];
}
export interface Offer {
  id: string;
  name: string;
  /** Null when it has no fixed price, such as a discount. */
  price: number | null;
  pay: OfferPay;
  details: string | null;
  starts_on: string;
  ends_on: string | null;
  valid_days: number | null;
  active: boolean;
  /** Clients can join it today. */
  live: boolean;
  items: OfferItem[];
  clients: OfferClient[];
}

export const offersBoard = async () => must(await supabase.rpc('offers_board')) as Offer[];
export function useOffers() {
  return useQuery({ queryKey: ['offers'], queryFn: offersBoard });
}

export const leftOf = (c: OfferClient) => c.items.reduce((n, i) => n + i.qty - i.used, 0);
/** Still has a service left, or money to pay. */
export const isCurrent = (c: OfferClient) => c.state === 'going' || (c.state !== 'cancelled' && (c.due ?? 0) > 0);
/** An offer stays on the page while anyone still has something left in it. */
export const isOpen = (o: Offer) => o.live || o.clients.some(isCurrent);

/** One row for each service of each client, for Excel. Her money is on her first row only, so the column adds up. */
export function offerRows(offers: Offer[]): Record<string, unknown>[] {
  return offers.flatMap((o) => o.clients.flatMap((c) => c.items.map((i, n) => ({
    Offer: o.name, Client: c.name, Phone: c.phone, Joined: c.joined_on, 'Use before': c.valid_till,
    Price: n ? null : c.price, Paid: n ? null : c.paid, 'To pay': n || c.state === 'cancelled' ? null : c.due,
    Status: { going: 'Going on', finished: 'Finished', expired: 'Time over', cancelled: 'Cancelled' }[c.state],
    Includes: i.name_en, Times: i.qty, Done: i.used, Left: i.qty - i.used,
    'Done on': i.uses.map((u) => u.done_on).join(', '), 'Done by': [...new Set(i.uses.map((u) => u.staff))].join(', '), Rules: c.details,
  }))));
}
