// Gives the phone a short-lived pass to talk to Gemini. The real Gemini
// key stays here as a Supabase secret and never reaches the app. Each pass opens
// one conversation, must be used within a minute, and stops working after ten
// (thirty for the assistant on Home).

import { createClient } from 'npm:@supabase/supabase-js@2';
import { assistantSetup, helperSetup, MODEL, setup, soFarFrom } from './setup.ts';

// The practice screen works without a login; the assistant on Home never does. Set
// this to false, and deploy again, before a paid Gemini key or real client messages go in.
const OPEN_FOR_TESTING = false;
// Without a login, anyone with the link could use up the Gemini quota, so cap it.
const OPEN_PASSES_PER_HOUR = 30;
let recent: number[] = [];

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Not allowed.' }, 405);

  try {
    const { mode, so_far } = await req.json().catch(() => ({})) as { mode?: string; so_far?: unknown };
    // 'assistant' only looks things up: phones that haven't updated yet still ask for it.
    const helper = mode === 'helper';
    const assistant = helper || mode === 'assistant';
    if (OPEN_FOR_TESTING && !assistant) {
      const hourAgo = Date.now() - 3_600_000;
      recent = recent.filter((t) => t > hourAgo);
      if (recent.length >= OPEN_PASSES_PER_HOUR) return json({ error: 'The voice assistant is busy. Try again in a while.' }, 429);
      recent.push(Date.now());
    } else {
      const admin = createClient(
        Deno.env.get('SUPABASE_URL')!,
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
        { auth: { persistSession: false, autoRefreshToken: false } },
      );
      const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
      const { data: auth } = await admin.auth.getUser(token);
      if (!auth.user) return json({ error: 'Please log in again.' }, 401);
      const { data: caller } = await admin.from('profiles').select('is_owner, active').eq('id', auth.user.id).maybeSingle();
      if (!caller?.is_owner || !caller.active) return json({ error: 'Not allowed.' }, 403);
    }

    const key = Deno.env.get('GEMINI_API_KEY');
    if (!key) return json({ error: 'The voice assistant is not set up yet.' }, 503);

    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/auth_tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        uses: 1,
        newSessionExpireTime: inMinutes(1),
        expireTime: inMinutes(helper ? 30 : 10),
        // No fieldMask: everything in setup is locked, the phone can't override it.
        bidiGenerateContentSetup: helper ? helperSetup(new Date(), soFarFrom(so_far)) : assistant ? assistantSetup : setup,
      }),
    });
    if (!res.ok) {
      console.error('Gemini refused a pass', res.status, await res.text());
      return json({ error: res.status === 429 ? 'The voice assistant is busy. Try again in a minute.' : 'The voice assistant could not start.' }, 502);
    }
    const { name } = await res.json();
    return json({ token: name, model: MODEL });
  } catch (e) {
    console.error(e);
    return json({ error: 'Something went wrong.' }, 500);
  }
});
