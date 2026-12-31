import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Lang } from '../lib/types';
import { en, type TKey } from './en';
import { hi } from './hi';

export type { TKey };
type Vars = Record<string, string | number>;
export type TFn = (key: TKey, vars?: Vars) => string;

const dicts: Record<Lang, Record<TKey, string>> = { en, hi };
const STORE = 'ngstudio-lang';

function stored(): Lang {
  try {
    return localStorage.getItem(STORE) === 'hi' ? 'hi' : 'en';
  } catch {
    return 'en';
  }
}

interface I18n {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: TFn;
}

const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(stored);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem(STORE, l);
    } catch {
      // Private mode: the choice still applies until the app is closed.
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const t = useCallback<TFn>((key, vars) => {
    // "1 student", not "1 students": a key_one variant is used when n is 1.
    const one = vars?.n === 1 ? (`${key}_one` as TKey) : null;
    const k = one && one in en ? one : key;
    // A missing word shows its key rather than breaking the screen.
    let s: string = dicts[lang][k] ?? en[k] ?? key;
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
    return s;
  }, [lang]);

  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const v = useContext(Ctx);
  if (!v) throw new Error('useI18n outside I18nProvider');
  return v;
}

/** Turns database error text into something friendly, in the user's language. */
export function errorText(err: unknown, t: TFn): string {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/not certain whether|Check the chat in WhatsApp/i.test(msg)) return t('err_wa_unsure');
  if (/not sent.*balance/i.test(msg)) return t('err_wa_balance');
  if (/message was not sent|it was not sent/i.test(msg)) return t('err_wa_failed');
  if (/more than 24 hours old/i.test(msg)) return t('err_wa_late');
  if (/Failed to fetch|Load failed|NetworkError|network|Failed to send a request/i.test(msg)) return t('err_network');
  if (/Invalid login credentials/i.test(msg)) return t('login_failed');
  if (/only be added for today/i.test(msg)) return t('err_today_only');
  if (/changed on the same day/i.test(msg)) return t('err_change_window');
  if (/within 15 minutes/i.test(msg)) return t('err_cancel_window');
  if (/does not match the total/i.test(msg)) return t('err_split_mismatch');
  if (/must add up/i.test(msg)) return t('err_plan_mismatch');
  if (/offer is (over|not running)|offer no longer/i.test(msg)) return t('err_offer_closed');
  if (/already on this offer/i.test(msg)) return t('err_offer_twice');
  if (/already has a card/i.test(msg)) return t('err_card_twice');
  if (/card number belongs/i.test(msg)) return t('err_card_number');
  if (/more than what is left to pay on this offer/i.test(msg)) return t('err_offer_overpaid');
  if (/All of these are already done/i.test(msg)) return t('err_offer_used');
  if (/Not allowed|row-level security|permission denied/i.test(msg)) return t('err_not_allowed');
  if (/duplicate key.*username/i.test(msg) || /already been registered/i.test(msg)) return t('err_username_taken');
  if (/already cancelled/i.test(msg)) return t('err_already_cancelled');
  if (/can't be edited/i.test(msg)) return t('err_payment_locked');
  if (/already saved before you changed/i.test(msg)) return t('err_saved_already');
  if (/below the menu/i.test(msg)) return t('log_price_low_staff');
  if (/already given back/i.test(msg)) return t('err_given_back');
  if (/at least one service/i.test(msg)) return t('err_no_service');
  if (/log in again|JWT expired|refresh token/i.test(msg)) return t('err_session');
  // Messages written in the database functions are already plain English.
  if (/^[A-Z][^{}]{3,120}\.$/.test(msg) && !/^Something went wrong/.test(msg)) return msg;
  return t('err_generic');
}
