import { useQuery } from '@tanstack/react-query';
import { must, supabase } from '../../lib/supabase';
import type { Source } from '../students/data';

export const WANTS = ['bridal', 'party', 'salon', 'course'] as const;
export type Wants = typeof WANTS[number];
export const LOST = ['price', 'date', 'elsewhere', 'no_reply', 'other', 'mistake'] as const;
export type Lost = typeof LOST[number];
export type EnquiryStatus = 'open' | 'booked' | 'lost';

export interface Enquiry {
  id: string;
  name: string;
  phone: string | null;
  wants: Wants;
  event_day: string | null;
  price_told: number | null;
  heard_from: Source | null;
  note: string | null;
  status: EnquiryStatus;
  lost_reason: Lost | null;
  asked_on: string;
  closed_on: string | null;
}

/** Newest first. The open ones are never cut off by the limit. */
export const enquiries = async (status: EnquiryStatus) => must(await supabase.from('enquiries').select('*').eq('status', status)
  .order('asked_on', { ascending: false }).order('created_at', { ascending: false }).limit(status === 'open' ? 1000 : 200)) as Enquiry[];
export const useEnquiries = (status: EnquiryStatus) => useQuery({ queryKey: ['enquiries', status], queryFn: () => enquiries(status) });

/** The enquiry a booking or an admission is made from. */
export const useEnquiry = (id: string | null) => useQuery({
  queryKey: ['enquiries', 'one', id], enabled: !!id,
  queryFn: async () => must(await supabase.from('enquiries').select('*').eq('id', id!).single()) as Enquiry,
});
export const enquiryBooked = async (id: string) => must(await supabase.from('enquiries').update({ status: 'booked', lost_reason: null }).eq('id', id));
