import { useQuery } from '@tanstack/react-query';
import { must, supabase } from '../../lib/supabase';
import { normalizePhone } from '../../lib/whatsapp';

interface CardGives {
  discount_percent: number | null;
  benefits: string | null;
}
export interface Member extends CardGives {
  id: string;
  card_no: string;
  name: string;
  /** Only the owner gets the whole number. */
  phone: string | null;
  phone_end: string;
  price: number;
  starts_on: string;
  /** Null = never ends. */
  ends_on: string | null;
  state: 'active' | 'upcoming' | 'expired' | 'cancelled';
  /** She has a later card, so this one is history. */
  renewed: boolean;
}
export interface CardType extends CardGives {
  id: string;
  name: string;
  price: number;
  valid_days: number | null;
  active: boolean;
  members: Member[];
}
export interface ClientMembership extends CardGives { card_type: string; card_no: string; ends_on: string | null }

export const membershipsBoard = async () => must(await supabase.rpc('memberships_board')) as CardType[];
export function useMemberships() {
  return useQuery({ queryKey: ['memberships'], queryFn: membershipsBoard });
}

/** The card a client can use today, by her phone number. */
export function useClientMembership(phone: string) {
  const ten = normalizePhone(phone);
  return useQuery({
    queryKey: ['memberships', 'client', ten],
    enabled: !!ten,
    queryFn: async () => must(await supabase.rpc('client_membership', { p_phone: ten })) as ClientMembership | null,
  });
}

/** Can use it now, will soon, or ended and never renewed. */
export const isCurrent = (m: Member) => m.state === 'active' || m.state === 'upcoming' || (m.state === 'expired' && !m.renewed);

/** One row for each card, for Excel. */
export const memberRows = (types: CardType[]): Record<string, unknown>[] => types.flatMap((c) => c.members.map((m) => ({
  'Card number': m.card_no, Client: m.name, Phone: m.phone, Card: c.name, Price: m.price, Starts: m.starts_on, 'Valid till': m.ends_on,
  Status: { active: 'Active', upcoming: 'Starts later', expired: m.renewed ? 'Renewed' : 'Ended', cancelled: 'Cancelled' }[m.state],
  'Discount %': m.discount_percent, Benefits: m.benefits,
})));
