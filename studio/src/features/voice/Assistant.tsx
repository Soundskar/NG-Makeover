import { Mic, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useToast } from '../../components/ui';
import { errorText, useI18n, type TKey } from '../../i18n/i18n';
import { todayIST, weekdayOf } from '../../lib/dates';
import { haptic } from '../../lib/haptics';
import { VoiceAgent, type VoiceState } from './agent';
import { lookUp } from './lookup';

const stateText: Record<VoiceState, TKey> = {
  off: 'ask_title', connecting: 'voice_connecting', listening: 'voice_listening', thinking: 'voice_thinking', speaking: 'voice_speaking',
};
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const EXAMPLES: TKey[] = ['ask_eg_bookings', 'ask_eg_income', 'ask_eg_fees'];

/** The first thing on Home: she taps the mic, asks anything in Hindi, and it answers from the app's data. */
export function Assistant() {
  const { t } = useI18n();
  const toast = useToast();
  const [state, setState] = useState<VoiceState>('off');
  const [heard, setHeard] = useState('');
  const [said, setSaid] = useState('');
  const agent = useRef<VoiceAgent | null>(null);
  const on = state !== 'off';

  const start = (question?: string) => {
    if (agent.current) return;
    haptic();
    setHeard(question ?? '');
    setSaid('');
    const today = todayIST();
    const a = new VoiceAgent({
      onState: setState,
      onHeard: (words) => { setHeard(words); setSaid(''); },
      onSaid: setSaid,
      lookUp: ({ topic, from, to, name }) => lookUp(topic, { from: from as string, to: to as string, name: name as string }),
      opening: `(From the app: today is ${DAYS[weekdayOf(today)]}, ${today}. ${question
        ? `She tapped this question, answer it now: "${question}")`
        : 'She just tapped the mic. Say namaste and ask what she would like to know, in one short sentence. Do not look anything up yet.)'}`,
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

  // Hang up when she leaves Home or puts the phone away.
  useEffect(() => {
    const hide = () => document.hidden && agent.current?.stop();
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      agent.current?.stop();
    };
  }, []);

  return (
    <section className="ask" data-state={state} aria-label={t('ask_title')}>
      <button className="ask-main" onClick={() => (on ? agent.current?.stop() : start())}>
        <span className="ask-mic">{on ? <Square /> : <Mic />}</span>
        <span className="grow">
          <span className="ask-title" role="status">{t(stateText[state])}</span>
          <span className="ask-sub">{t(on ? 'ask_stop' : 'ask_sub')}</span>
        </span>
      </button>
      {on ? (heard || said) && (
        <div className="ask-words" lang="hi">
          {heard && <p className="ask-heard">{heard}</p>}
          {said && <p>{said}</p>}
        </div>
      ) : (
        <div className="ask-examples">
          {EXAMPLES.map((k) => <button key={k} onClick={() => start(t(k))}>{t(k)}</button>)}
        </div>
      )}
    </section>
  );
}
