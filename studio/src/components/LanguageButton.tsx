import { useI18n, errorText } from '../i18n/i18n';
import { supabase } from '../lib/supabase';
import type { Lang } from '../lib/types';
import { useToast } from './ui';

/** Changes the language now and remembers it on the account, so it follows her to another phone. */
export function useChooseLanguage() {
  const { t, setLang } = useI18n();
  const toast = useToast();
  return (l: Lang) => {
    setLang(l);
    // Supabase requests only go out once awaited or .then()'d, so this must not be a bare call.
    supabase.rpc('set_my_language', { p_lang: l }).then(({ error }) => {
      if (error) toast({ kind: 'error', text: errorText(error, t) });
    });
  };
}

/** One tap to the other language, written in that language, so anyone can find it. */
export function LanguageButton() {
  const { lang } = useI18n();
  const choose = useChooseLanguage();
  const other: Lang = lang === 'hi' ? 'en' : 'hi';
  return (
    <button className="lang-btn" lang={other} onClick={() => choose(other)}>{other === 'hi' ? 'हिंदी' : 'English'}</button>
  );
}
