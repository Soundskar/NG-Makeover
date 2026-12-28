import { errorText } from '../i18n/i18n';
import { supabase } from './supabase';

const told = new Set<string>();

/**
 * Tells the dashboard about a problem nobody meant to happen. Lost internet and
 * ordinary refusals ("choose how it was paid") are not problems. The server
 * takes out numbers and names before keeping it.
 */
export function reportProblem(err: unknown, always = false): void {
  const text = err instanceof Error ? err.message : String(err ?? '');
  if (!text || told.has(text) || /abort/i.test(text)) return;
  if (!always && errorText(err, (key) => key) !== 'err_generic') return;
  told.add(text);
  void supabase.rpc('report_problem', { p_text: text, p_place: window.location.pathname }).then(() => undefined, () => undefined);
}
