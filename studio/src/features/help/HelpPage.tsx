import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { ErrorBox, Field, Loaded, Page, TopBar, useToast } from '../../components/ui';
import { useI18n } from '../../i18n/i18n';
import { formatDateTime } from '../../lib/dates';
import { must, supabase } from '../../lib/supabase';
import { useSettings } from '../students/data';
import { helpLink, useHelpRequests } from './data';

/** Mom says what she needs or what isn't working. One tap saves it for the dashboard and opens WhatsApp. */
export default function HelpPage() {
  const { t, lang } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useSettings();
  const list = useHelpRequests();
  const [text, setText] = useState('');
  const [id, setId] = useState(() => crypto.randomUUID());
  const ready = text.trim().length > 0;

  const send = useMutation({
    mutationFn: async (said: string) => must(await supabase.rpc('ask_help', { p_text: said, p_request: id })),
    onSuccess: () => {
      setText('');
      setId(crypto.randomUUID());
      qc.invalidateQueries({ queryKey: ['help'] });
      toast({ kind: 'success', text: t('help_saved') });
    },
  });
  const mark = useMutation({
    mutationFn: async (r: { id: string; done: boolean }) => must(await supabase.rpc('set_help_done', { p_id: r.id, p_done: r.done })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['help'] }),
  });

  return (
    <>
      <TopBar title={t('help_title')} back="/more" />
      <Page>
        <Field label={t('help_ask')} htmlFor="help-t" hint={t('help_example')}>
          <textarea id="help-t" className="input" rows={4} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        {send.error && <ErrorBox error={send.error} />}
        {ready ? (
          <a className="btn btn-whatsapp btn-lg btn-block" href={helpLink(t, text.trim(), settings.data?.settings.helper_phone)} target="_blank" rel="noopener"
            onClick={() => { if (!send.isPending) send.mutate(text.trim()); }}>
            <MessageCircle /> {t('help_send')}
          </a>
        ) : <button className="btn btn-whatsapp btn-lg btn-block" disabled><MessageCircle /> {t('help_send')}</button>}

        <Loaded q={list}>
          {(rows) => rows.length > 0 && (
            <section className="stack" style={{ gap: 8 }}>
              <h2 className="section-title">{t('help_before')}</h2>
              {mark.error && <ErrorBox error={mark.error} />}
              <div className="list">
                {rows.map((r) => (
                  <div key={r.id} className="list-item">
                    <div className="grow">
                      <div className="title" style={{ whiteSpace: 'pre-wrap' }}>{r.text}</div>
                      <div className="sub">{formatDateTime(r.created_at, lang)} · {t(r.done_at ? 'help_done' : 'help_open')}</div>
                    </div>
                    <button className="btn btn-secondary btn-sm" disabled={mark.isPending} onClick={() => mark.mutate({ id: r.id, done: !r.done_at })}>
                      {t(r.done_at ? 'help_reopen' : 'help_mark')}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </Loaded>
      </Page>
    </>
  );
}
