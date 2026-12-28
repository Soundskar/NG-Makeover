import { supabase } from '../../lib/supabase';

/** Adds or changes a person. Also used by the voice assistant. */
export async function manage(body: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await supabase.functions.invoke('manage-staff', { body });
  if (error) {
    // The function explains refusals in its JSON body.
    const ctx = (error as { context?: Response }).context;
    const msg = ctx ? ((await ctx.json().catch(() => null)) as { error?: string } | null)?.error : null;
    throw new Error(msg ?? error.message);
  }
  return data;
}
