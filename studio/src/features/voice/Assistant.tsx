import { useQueryClient } from '@tanstack/react-query';
import { Check, MessageCircle, Mic, Send, Square, X } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth/auth';
import { useChooseLanguage } from '../../components/LanguageButton';
import { useToast } from '../../components/ui';
import { errorText, useI18n, type TKey } from '../../i18n/i18n';
import { haptic } from '../../lib/haptics';
import type { Plan } from './actions';
import { VoiceAgent, type VoiceState } from './agent';

const stateText: Record<VoiceState, TKey> = {
  off: 'ask_title', connecting: 'voice_connecting', listening: 'voice_listening', thinking: 'voice_thinking', speaking: 'voice_speaking',
};
const EXAMPLES: TKey[] = ['ask_eg_day', 'ask_eg_income', 'ask_eg_fees'];

interface Conversation {
  state: VoiceState;
  heard: string;
  said: string;
  plan: Plan | null;
  start: (question?: string) => void;
  stop: () => void;
  save: () => void;
  drop: () => void;
}
const Ctx = createContext<Conversation | null>(null);

// These load after the app has opened, and are ready by the time she needs them.
const tools = () => Promise.all([import('./lookup'), import('./actions')]);

/** Holds the conversation above the screens, so it carries on when a screen opens. */
export function AssistantProvider({ children }: { children: ReactNode }) {
  const { t, lang } = useI18n();
  const { profile } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [state, setState] = useState<VoiceState>('off');
  const [heard, setHeard] = useState('');
  const [said, setSaid] = useState('');
  const [plan, setPlan] = useState<Plan | null>(null);
  const agent = useRef<VoiceAgent | null>(null);
  // The language can be changed, and screens opened, in the middle of a conversation.
  const chooseLang = useChooseLanguage();
  const now = useRef({ t, lang, navigate, chooseLang, me: profile?.id ?? '' });
  now.current = { t, lang, navigate, chooseLang, me: profile?.id ?? '' };

  const start = (question?: string) => {
    if (agent.current) return;
    haptic();
    setHeard(question ?? '');
    setSaid('');
    const ready = tools();
    ready.catch(() => undefined); // a failed load is reported when a tool is used
    const a = new VoiceAgent({
      onState: setState,
      onHeard: (words) => { setHeard(words); setSaid(''); },
      onSaid: setSaid,
      helper: {
        lookUp: async (x) => (await ready)[0].lookUp(x.topic, { from: x.from as string, to: x.to as string, name: x.name as string }),
        act: async (name, x) => {
          const { t: words, lang: l, me } = now.current;
          return (await ready)[1].act(name, x, { t: words, lang: l, me, go: (path) => now.current.navigate(path), setLang: (x) => now.current.chooseLang(x) });
        },
        onPlan: (p) => { setPlan(p); if (p) haptic(); },
        onSaved: (p, error) => {
          void qc.invalidateQueries();
          if (p.link && !error) return;
          haptic(error ? 'tap' : 'success');
          const { t: words } = now.current;
          toast(error ? { kind: 'error', text: `${p.sends ? '' : `${words('do_failed')}: `}${errorText(error, words)}` } : { kind: 'success', text: `${words(p.title)}: ${words(p.sends ? 'do_sent' : 'do_saved')}` });
        },
      },
      ...(question && { opening: `(From the app: she tapped this question, answer it now: "${question}")` }),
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

  // Hang up when she puts the phone away.
  useEffect(() => {
    const hide = () => document.hidden && agent.current?.stop();
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      agent.current?.stop();
    };
  }, []);

  const value = {
    state, heard, said, plan, start,
    stop: () => agent.current?.stop(),
    save: () => void agent.current?.saveByTap(),
    drop: () => agent.current?.dropByTap(),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useConversation(): Conversation {
  const v = useContext(Ctx);
  if (!v) throw new Error('useConversation outside AssistantProvider');
  return v;
}

/** What it is about to do. It waits for "haan", or a tap. */
function PlanCard({ plan, save, drop }: { plan: Plan; save: () => void; drop: () => void }) {
  const { t } = useI18n();
  return (
    <div className="ask-plan" role="group" aria-label={t(plan.title)}>
      <div className="row-between">
        <strong>{t(plan.title)}</strong>
        <button className="icon-btn" aria-label={t('close')} onClick={drop}><X /></button>
      </div>
      <ul>{plan.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      {plan.link ? (
        <a className="btn btn-whatsapp btn-lg btn-block" href={plan.link} target="_blank" rel="noopener" onClick={save}>
          <MessageCircle /> {t('do_open_whatsapp')}
        </a>
      ) : (
        <>
          <button className="btn btn-primary btn-lg btn-block" onClick={save}>{plan.sends ? <Send /> : <Check />} {t(plan.sends ? 'voice_send' : 'save')}</button>
          <span className="ask-or">{t(plan.sends ? 'do_or_say_send' : 'do_or_say')}</span>
        </>
      )}
    </div>
  );
}

function Words({ heard, said }: { heard: string; said: string }) {
  if (!heard && !said) return null;
  return (
    <div className="ask-words" lang="hi">
      {heard && <p className="ask-heard">{heard}</p>}
      {said && <p>{said}</p>}
    </div>
  );
}

function MicButton({ c }: { c: Conversation }) {
  const { t } = useI18n();
  const on = c.state !== 'off';
  return (
    <button className="ask-main" onClick={() => (on ? c.stop() : c.start())}>
      <span className="ask-mic">{on ? <Square /> : <Mic />}</span>
      <span className="grow">
        <span className="ask-title" role="status">{t(stateText[c.state])}</span>
        <span className="ask-sub">{t(on ? 'ask_stop' : 'ask_sub')}</span>
      </span>
    </button>
  );
}

/** The first thing on Home: she taps the mic and says what she wants, in Hindi. */
export function Assistant() {
  const { t } = useI18n();
  const c = useConversation();
  useEffect(() => { void tools().catch(() => undefined); }, []);
  return (
    <section className="ask" data-state={c.state} aria-label={t('ask_title')}>
      <MicButton c={c} />
      {c.state !== 'off' ? (
        <>
          <Words heard={c.heard} said={c.said} />
          {c.plan && <PlanCard plan={c.plan} save={c.save} drop={c.drop} />}
        </>
      ) : (
        <div className="ask-examples">
          {EXAMPLES.map((k) => <button key={k} onClick={() => c.start(t(k))}>{t(k)}</button>)}
        </div>
      )}
    </section>
  );
}

/** On every other screen, only while a conversation is on. */
export function AssistantBar() {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const c = useConversation();
  if (c.state === 'off' || pathname === '/') return null;
  return (
    <>
      <div className="ask-space" />
      <section className="ask ask-bar" data-state={c.state} aria-label={t('ask_title')}>
        <MicButton c={c} />
        {c.plan ? <PlanCard plan={c.plan} save={c.save} drop={c.drop} /> : <Words heard={c.said ? '' : c.heard} said={c.said} />}
      </section>
    </>
  );
}
