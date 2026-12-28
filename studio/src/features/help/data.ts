import { useQuery } from '@tanstack/react-query';
import type { TFn } from '../../i18n/i18n';
import { must, supabase } from '../../lib/supabase';
import { waLink, waShareLink } from '../../lib/whatsapp';

export interface HelpRequest { id: string; text: string; created_at: string; done_at: string | null }

/** What she has asked for, newest first. */
export const helpRequests = async () => must(await supabase.from('help_requests').select('id, text, created_at, done_at')
  .eq('kind', 'ask').order('created_at', { ascending: false }).limit(50)) as HelpRequest[];
export const useHelpRequests = () => useQuery({ queryKey: ['help'], queryFn: helpRequests });

/** Opens WhatsApp with the request written. With no helper's number saved, she picks the chat. */
export const helpLink = (t: TFn, text: string, phone: string | null | undefined) => {
  const message = t('help_message', { text });
  return (phone && waLink(phone, message)) || waShareLink(message);
};
