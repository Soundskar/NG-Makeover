import { CheckCircle2, Info, Mic, Send, Square } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Initials, Page, TopBar, useToast } from '../../components/ui';
import { errorText, useI18n, type TKey } from '../../i18n/i18n';
import { haptic } from '../../lib/haptics';
import { VoiceAgent, type VoiceState } from './agent';
import { practiceEnquiries, type Draft, type Enquiry } from './practice';

const stateText: Record<VoiceState, TKey> = {
  off: 'voice_off', connecting: 'voice_connecting', listening: 'voice_listening', thinking: 'voice_thinking', speaking: 'voice_speaking',
};

/** Owner: hear client messages in Hindi and answer them by speaking. Practice messages only, for now. */
export default function VoicePage() {
  const { t } = useI18n();
  const toast = useToast();
  const [enquiries, setEnquiries] = useState<Enquiry[]>(practiceEnquiries);
  const [state, setState] = useState<VoiceState>('off');
  const [heard, setHeard] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const agent = useRef<VoiceAgent | null>(null);
  const list = useRef(enquiries);
  const draftBox = useRef<HTMLElement>(null);

  // Practice: marks it as answered and nothing more. The WhatsApp call goes here later.
  const send = useCallback((d: Draft) => {
    list.current = list.current.map((q) => (q.id === d.enquiryId ? { ...q, reply: d.english } : q));
    setEnquiries(list.current);
    setDraft(null);
    toast({ text: t('voice_sent_practice'), kind: 'success' });
  }, [t, toast]);

  const start = () => {
    haptic();
    setHeard('');
    setDraft(null);
    const a = new VoiceAgent({
      onState: setState,
      onHeard: setHeard,
      practice: {
        enquiries: () => list.current,
        onDraft: setDraft,
        send: async (d) => {
          send(d);
          return true;
        },
      },
      opening: '(From the app: she just opened the assistant. Greet her in a few words and tell her about new enquiries.)',
      onEnd: (problem, error) => {
        agent.current = null;
        if (problem === 'mic') toast({ text: t('voice_err_mic'), kind: 'error' });
        else if (problem === 'quiet') toast({ text: t('voice_quiet'), kind: 'info' });
        else if (problem) toast({ text: error ? errorText(error, t) : t('voice_err_connection'), kind: 'error' });
      },
    });
    agent.current = a;
    void a.start();
  };

  // Hang up when she leaves the screen or puts the phone away.
  useEffect(() => {
    const hide = () => document.hidden && agent.current?.stop();
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      agent.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (draft) draftBox.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [draft]);

  const on = state !== 'off';
  const nameOf = (id: string) => enquiries.find((q) => q.id === id)?.name ?? '';

  return (
    <>
      <TopBar title={t('voice_title')} back="/more" />
      <Page>
        <div className="notice notice-info">
          <Info />
          <span>{t('voice_practice')}</span>
        </div>

        <section className="voice-stage" data-state={state}>
          <button className="voice-mic" aria-label={t(on ? 'voice_stop' : 'voice_start')} onClick={on ? () => agent.current?.stop() : start}>
            {on ? <Square /> : <Mic />}
          </button>
          <p className="voice-status" role="status">{t(stateText[state])}</p>
          <p className="muted center">{on ? (heard ? `“${heard}”` : t('voice_try')) : t('voice_off_sub')}</p>
        </section>

        {draft && (
          <section className="card stack" ref={draftBox} aria-live="polite">
            <h2 className="card-title">{t('voice_draft_title', { name: nameOf(draft.enquiryId) })}</h2>
            <p lang="en" className="voice-english">{draft.english}</p>
            <div>
              <span className="stat-label">{t('voice_draft_meaning')}</span>
              <p lang="hi">{draft.hindi}</p>
            </div>
            <button className="btn btn-block btn-lg btn-primary" onClick={() => { agent.current?.sentByTap(draft); send(draft); }}>
              <Send /> {t('voice_send')}
            </button>
            {on && <p className="muted small center">{t('voice_or_say')}</p>}
          </section>
        )}

        <section className="stack" style={{ gap: 8 }}>
          <h2 className="section-title">{t('voice_messages')}</h2>
          <div className="list">
            {enquiries.map((q) => (
              <div key={q.id} className="list-item" style={{ alignItems: 'flex-start' }}>
                <Initials name={q.name} />
                <span className="grow">
                  <span className="row-between">
                    <span className="title">{q.name}</span>
                    <span className={`badge ${q.reply ? 'badge-success' : 'badge-primary'}`}>
                      {q.reply && <CheckCircle2 size={14} />}{t(q.reply ? 'voice_replied' : 'voice_new')}
                    </span>
                  </span>
                  <span className="sub" lang="en" style={{ display: 'block' }}>{q.message}</span>
                  {q.reply && <span lang="en" style={{ display: 'block', marginTop: 6 }}>{q.reply}</span>}
                </span>
              </div>
            ))}
          </div>
          {enquiries.some((q) => q.reply) && !on && (
            <button className="btn btn-block btn-secondary" onClick={() => { list.current = practiceEnquiries; setEnquiries(practiceEnquiries); }}>
              {t('voice_reset')}
            </button>
          )}
        </section>
      </Page>
    </>
  );
}
