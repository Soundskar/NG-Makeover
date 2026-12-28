import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOff, MessageCircle, Phone } from 'lucide-react';
import { useState } from 'react';
import { Confirm, Initials, useToast } from '../../components/ui';
import { errorText, useI18n } from '../../i18n/i18n';
import { daysBetween, todayIST } from '../../lib/dates';
import { haptic } from '../../lib/haptics';
import { must, supabase } from '../../lib/supabase';
import { nameOf } from '../../lib/types';
import { formatPhone, telLink, waLink } from '../../lib/whatsapp';
import { useSettings } from '../students/data';
import { dueMessage, type DueClient } from './due';

export function useClientsDue() {
  return useQuery({
    queryKey: ['clients-due'],
    queryFn: async () => must(await supabase.rpc('clients_due')) as DueClient[],
  });
}

/** Clients who are due, each with a message ready. Nothing goes out until the owner sends it herself. */
export function DueClients({ rows }: { rows: DueClient[] }) {
  const { t, lang } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useSettings();
  const studio = settings.data?.settings.studio_name ?? 'Namita Garg Makeover';
  const today = todayIST();
  const [stopping, setStopping] = useState<DueClient | null>(null);

  const note = useMutation({
    mutationFn: async ({ phone, kind }: { phone: string; kind: 'reminded' | 'stop' }) =>
      (must(await supabase.from('client_followups').insert({ client_phone: phone, kind }).select('id').single()) as { id: string }).id,
    onSuccess: (id, { kind }) => {
      qc.invalidateQueries({ queryKey: ['clients-due'] });
      toast({
        kind: 'success',
        text: kind === 'reminded' ? t('callback_marked') : t('callback_stopped'),
        action: {
          label: t('undo'),
          run: async () => {
            const { error } = await supabase.from('client_followups').delete().eq('id', id);
            if (error) toast({ kind: 'error', text: errorText(error, t) });
            qc.invalidateQueries({ queryKey: ['clients-due'] });
          },
        },
      });
      setStopping(null);
    },
    onError: (e) => toast({ kind: 'error', text: errorText(e, t) }),
  });

  return (
    <>
      <div className="list">
        {rows.map((c) => {
          const name = c.client_name ?? formatPhone(c.client_phone);
          const wa = waLink(c.client_phone, dueMessage({ t, lang, studio, client: c, today }));
          const call = telLink(c.client_phone);
          return (
            <div key={c.client_phone} className="list-item" style={{ flexWrap: 'wrap', rowGap: 8, alignItems: 'flex-start' }}>
              <Initials name={name} />
              <span className="grow">
                <span className="title" style={{ display: 'block' }}>{name}</span>
                {c.due.map((d) => (
                  <span key={d.name_en} className="sub num" style={{ display: 'block' }}>
                    {nameOf(d, lang)} · {t('due_ago', { n: daysBetween(d.done_on, today) })}
                    {' '}({t(d.own_gap ? 'due_gap_hers' : 'due_gap_usual', { n: d.days })})
                  </span>
                ))}
              </span>
              <div className="row" style={{ gap: 6, width: '100%', paddingLeft: 52 }}>
                {call && <a className="icon-btn icon-btn-sm icon-btn-fill" href={call} aria-label={t('call')}><Phone /></a>}
                <button className="icon-btn icon-btn-sm icon-btn-fill" aria-label={t('callback_stop')} onClick={() => setStopping(c)}>
                  <BellOff />
                </button>
                {wa && (
                  <a className="btn btn-sm btn-whatsapp" style={{ marginLeft: 'auto' }} href={wa} target="_blank" rel="noopener"
                    onClick={() => { haptic(); note.mutate({ phone: c.client_phone, kind: 'reminded' }); }}>
                    <MessageCircle /> {t('callback_remind')}
                  </a>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <Confirm open={stopping != null} onClose={() => setStopping(null)} busy={note.isPending}
        title={t('callback_stop_confirm', { name: stopping?.client_name ?? formatPhone(stopping?.client_phone ?? '') })}
        body={t('callback_stop_body')} confirmLabel={t('callback_stop')}
        onConfirm={() => stopping && note.mutate({ phone: stopping.client_phone, kind: 'stop' })} />
    </>
  );
}
