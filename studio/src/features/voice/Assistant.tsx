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

/** One thing said. "app" is what the app did, such as a reply that was sent. */
export interface Line { who: 'her' | 'it' | 'app'; text: string }
const NAMES = { her: 'She', it: 'You', app: 'App' };
/** After this long, tapping the mic starts a new chat. */
const KEEP_MS = 30 * 60_000;
/** Coming back from another app within this time, the mic goes on again by itself. */
const BACK_MS = 5 * 60_000;

/** Words arrive piece by piece, each time with all of the sentence so far. */
export function addLine(log: Line[], who: Line['who'], text: string): Line[] {
  if (!text) return log;
  const last = log.at(-1);
  return last?.who === who && text.startsWith(last.text) ? [...log.slice(0, -1), { who, text }] : [...log, { who, text }].slice(-60);
}

interface Conversation {
  state: VoiceState;
  log: Line[];
  fresh: () => void;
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
  const [log, setLog] = useState<Line[]>([]);
  const [plan, setPlan] = useState<Plan | null>(null);
  // The same two, for the conversation itself: it can't wait for the screen to redraw.
  const chat = useRef<{ log: Line[]; plan: Plan | null; at: number }>({ log: [], plan: null, at: 0 });
  const add = (who: Line['who'], text: string) => {
    chat.current.log = addLine(chat.current.log, who, text);
    chat.current.at = Date.now();
    setLog(chat.current.log);
  };
  const show = (p: Plan | null) => { chat.current.plan = p; setPlan(p); };
  const fresh = () => {
    agent.current?.stop();
    chat.current = { log: [], plan: null, at: 0 };
    setLog([]);
    setPlan(null);
  };
  const agent = useRef<VoiceAgent | null>(null);
  // The language can be changed, and screens opened, in the middle of a conversation.
  const chooseLang = useChooseLanguage();
  const now = useRef({ t, lang, navigate, chooseLang, me: profile?.id ?? '' });
  now.current = { t, lang, navigate, chooseLang, me: profile?.id ?? '' };

  const done = (p: Plan, error?: unknown) => {
    void qc.invalidateQueries();
    const { t: words } = now.current;
    if (p.link && !error) return;
    haptic(error ? 'tap' : 'success');
    const text = error ? `${p.sends ? '' : `${words('do_failed')}: `}${errorText(error, words)}` : `${words(p.title)}: ${words(p.sends ? 'do_sent' : 'do_saved')}`;
    add('app', text);
    toast({ kind: error ? 'error' : 'success', text });
  };

  /** She taps the card after the conversation has stopped. */
  const saveAlone = async () => {
    const p = chat.current.plan;
    if (!p) return;
    show(null); // first, so a second tap can't do it twice
    try {
      await p.run();
      done(p);
    } catch (e) {
      if (p.sends && /not sent/i.test(e instanceof Error ? e.message : '')) show(p);
      done(p, e);
    }
  };

  const start = (question?: string) => {
    if (agent.current) return;
    haptic();
    if (Date.now() - chat.current.at > KEEP_MS) fresh();
    if (question) add('her', question);
    const ready = tools();
    ready.catch(() => undefined); // a failed load is reported when a tool is used
    const a = new VoiceAgent({
      onState: setState,
      onHeard: (words) => add('her', words),
      onSaid: (words) => add('it', words),
      helper: {
        lookUp: async (x) => (await ready)[0].lookUp(x.topic, { from: x.from as string, to: x.to as string, name: x.name as string }),
        act: async (name, x) => {
          const { t: words, lang: l, me } = now.current;
          return (await ready)[1].act(name, x, { t: words, lang: l, me, go: (path) => now.current.navigate(path), setLang: (x) => now.current.chooseLang(x) });
        },
        soFar: () => chat.current.log.map((l) => `${NAMES[l.who]}: ${l.text}`),
        waiting: chat.current.plan,
        onPlan: (p) => { show(p); if (p) haptic(); },
        onSaved: (p, error) => done(p, error),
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

  // The mic goes off when she opens another app, such as WhatsApp, and on again when she is back.
  const begin = useRef(start);
  begin.current = start;
  useEffect(() => {
    let left = 0;
    const change = () => {
      if (document.hidden) {
        left = agent.current ? Date.now() : 0;
        agent.current?.pause();
      } else if (left && Date.now() - left < BACK_MS) {
        left = 0;
        begin.current();
      }
    };
    document.addEventListener('visibilitychange', change);
    return () => {
      document.removeEventListener('visibilitychange', change);
      agent.current?.stop();
    };
  }, []);

  const value = {
    state, log, plan, start, fresh,
    stop: () => agent.current?.stop(),
    save: () => void (agent.current ? agent.current.saveByTap() : saveAlone()),
    drop: () => (agent.current ? agent.current.dropByTap() : show(null)),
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

/** Everything said so far, newest at the bottom. */
function Chat({ log, short }: { log: Line[]; short?: boolean }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (end.current) end.current.scrollTop = end.current.scrollHeight; }, [log, short]);
  if (!log.length) return null;
  return (
    <div className={short ? 'ask-chat short' : 'ask-chat'} ref={end} lang="hi" tabIndex={0}>
      {log.map((l, i) => <p key={i} data-who={l.who}>{l.text}</p>)}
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
        <span className="ask-sub">{t(on ? 'ask_stop' : c.log.length ? 'ask_carry_on' : 'ask_sub')}</span>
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
      <Chat log={c.log} short={Boolean(c.plan)} />
      {c.plan && <PlanCard plan={c.plan} save={c.save} drop={c.drop} />}
      {c.state === 'off' && (c.log.length ? (
        <button className="ask-new" onClick={c.fresh}>{t('ask_new_chat')}</button>
      ) : (
        <div className="ask-examples">
          {EXAMPLES.map((k) => <button key={k} onClick={() => c.start(t(k))}>{t(k)}</button>)}
        </div>
      ))}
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
        {c.plan ? <PlanCard plan={c.plan} save={c.save} drop={c.drop} /> : <Chat log={c.log.slice(-1)} />}
      </section>
    </>
  );
}
