// Sends one WhatsApp message from the salon's number, through Gupshup, after she
// has said yes to it in the app. Only the owner can. The Gupshup key stays here
// as a Supabase secret (GUPSHUP_API_KEY).
//
// WhatsApp lets a business write freely only within 24 hours of the client's
// last message. After that it must be a wording Meta has approved.
//
// Gupshup stops these keys on 31 March 2027: move to its app tokens before then.

import { createClient } from 'npm:@supabase/supabase-js@2';

const APP = 'NamitaGargMakeover';
const FROM = '919235112453';
const DAY = 24 * 3_600_000;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UNSURE = 'It is not certain whether the message went. Check the chat in WhatsApp before sending it again.';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Not allowed.' }, 405);
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: auth } = await admin.auth.getUser(token);
    if (!auth.user) return json({ error: 'Please log in again.' }, 401);
    const { data: caller } = await admin.from('profiles').select('is_owner, active').eq('id', auth.user.id).maybeSingle();
    if (!caller?.is_owner || !caller.active) return json({ error: 'Not allowed.' }, 403);

    const { phone, text, request } = await req.json().catch(() => ({})) as Record<string, unknown>;
    const body = typeof text === 'string' ? text.trim() : '';
    if (typeof phone !== 'string' || !/^\d{8,15}$/.test(phone) || !body || body.length > 1000 || typeof request !== 'string' || !/^[0-9a-f-]{36}$/i.test(request)) {
      return json({ error: 'The message is not complete.' }, 400);
    }
    const key = Deno.env.get('GUPSHUP_API_KEY');
    if (!key) return json({ error: 'WhatsApp is not connected to the app yet.' }, 503);

    const { data: last, error: noLast } = await admin.from('wa_messages').select('at, name').eq('phone', phone).eq('incoming', true).order('at', { ascending: false }).limit(1).maybeSingle();
    if (noLast) throw noLast;
    if (!last || Date.now() - Date.parse(last.at) > DAY) return json({ error: 'Her last message is more than 24 hours old, so WhatsApp does not allow a reply from here. Write to her in the WhatsApp app.' }, 409);

    // Noted before it goes, under the id the phone chose, so a second try can't send it twice.
    const { error: twice } = await admin.from('wa_messages').insert({ id: request, phone, name: last.name, incoming: false, body, status: 'sending', sent_by: auth.user.id });
    if (twice?.code === '23505') return json({ error: UNSURE }, 409);
    if (twice) throw twice;
    const note = (row: Record<string, unknown>) => admin.from('wa_messages').update(row).eq('id', request);

    let res: Response;
    try {
      res = await fetch('https://api.gupshup.io/wa/api/v1/msg', {
        method: 'POST',
        headers: { apikey: key, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ channel: 'whatsapp', source: FROM, destination: phone, 'src.name': APP, message: JSON.stringify({ type: 'text', text: body }) }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      await note({ status: 'unsure' });
      return json({ error: UNSURE }, 502);
    }
    const answer = await res.json().catch(() => null) as { messageId?: string } | null;
    if (!res.ok) {
      console.error('Gupshup refused a message', res.status);
      await note(res.status >= 500 ? { status: 'unsure' } : { status: 'failed', problem: `Gupshup ${res.status}` });
      return json({ error: res.status >= 500 ? UNSURE : 'WhatsApp did not accept the message, so it was not sent.' }, 502);
    }
    if (!answer?.messageId) {
      await note({ status: 'unsure' });
      return json({ error: UNSURE }, 502);
    }
    await note({ gs_id: answer.messageId });

    // "Accepted" is not "sent": an empty wallet, for one, is only reported a moment later.
    for (let i = 0; i < 8; i++) {
      await wait(500);
      const { data } = await admin.from('wa_messages').select('status, problem').eq('id', request).single();
      if (data?.status === 'failed') return json({ error: `The message was not sent. ${data.problem ?? ''}`.trim() }, 502);
      if (data && data.status !== 'sending') return json({ sent: true });
    }
    return json({ sent: true, not_confirmed_yet: true });
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'whatsapp-send failed');
    return json({ error: 'Something went wrong. Check the chat in WhatsApp before sending it again.' }, 500);
  }
});
