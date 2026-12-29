// Gupshup calls this when a client writes to the salon's WhatsApp, and when a
// message we sent is delivered or fails. Gupshup can't sign its calls or send a
// header, so a long secret is the last part of the address:
//   …/functions/v1/whatsapp-in/<WHATSAPP_HOOK_KEY>
// Set a new key to shut the old address.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { readEvent } from './read.ts';

function sameKey(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
const nothing = (status = 200) => new Response(null, { status });

Deno.serve(async (req) => {
  const secret = Deno.env.get('WHATSAPP_HOOK_KEY') ?? '';
  const key = new URL(req.url).pathname.split('/').pop() ?? '';
  if (secret.length < 32 || !sameKey(key, secret)) return nothing(404);
  if (req.method !== 'POST') return nothing();

  const { messages, news } = readEvent(await req.json().catch(() => null));
  if (!messages.length && !news.length) return nothing();

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  if (messages.length) {
    const { error } = await admin.from('wa_messages').upsert(messages, { onConflict: 'wa_id', ignoreDuplicates: true });
    // Not saved: say so, and Gupshup sends it again. Never write the message itself to the log.
    if (error) { console.error('Message not saved', error.code); return nothing(500); }
  }
  for (const n of news) {
    const tell = () => admin.rpc('wa_news', { p_ids: n.ids, p_status: n.status, p_problem: n.problem });
    // The news can beat our own note of the message's id by a moment.
    if ((await tell()).data === false) { await new Promise((r) => setTimeout(r, 1500)); await tell(); }
  }
  return nothing();
});
