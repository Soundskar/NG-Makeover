// CLOSED since 29 Dec 2026: everyone logs in. While the app was being rebuilt with
// made-up data, this let anyone
// with the link in as a shared "Guest" owner, without typing a login.
//
// To close it: set OPEN to false and deploy this function. That also switches the
// Guest login off, which locks out phones that are already in. Do this BEFORE any
// real student or client goes into the app.

import { createClient } from 'npm:@supabase/supabase-js@2';

const OPEN = false;
const USERNAME = 'guest';
const EMAIL = 'guest@ngstudio.invalid';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Not allowed.' }, 405);

  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  try {
    // Found by a server-only mark, because a visitor could rename the profile.
    const { data: all, error: listErr } = await admin.auth.admin.listUsers({ perPage: 1000 });
    if (listErr) throw listErr;
    let guest = all.users.find((u) => u.app_metadata?.guest === true);

    if (!OPEN) {
      if (guest) {
        const { error } = await admin.from('profiles').update({ active: false }).eq('id', guest.id);
        if (error) throw error;
        await admin.auth.admin.updateUserById(guest.id, { ban_duration: '876000h' });
      }
      return json({ error: 'Please log in.' }, 403);
    }

    if (!guest) {
      // A random password nobody knows: this login only works through this function.
      const { data: made, error } = await admin.auth.admin.createUser({
        email: EMAIL, password: crypto.randomUUID(), email_confirm: true, app_metadata: { guest: true },
      });
      if (error || !made.user) throw error ?? new Error('No guest user');
      const { error: pErr } = await admin.from('profiles').insert({
        id: made.user.id, username: USERNAME, display_name: 'Guest', is_owner: true, is_trainer: true, is_staff: false, language: 'en',
      });
      if (pErr) {
        await admin.auth.admin.deleteUser(made.user.id);
        throw pErr;
      }
      guest = made.user;
    }

    // A single-use code the app swaps for a session. No email is sent.
    const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: guest.email! });
    if (error) throw error;
    return json({ token_hash: data.properties.hashed_token });
  } catch (e) {
    console.error(e);
    return json({ error: 'Something went wrong.' }, 500);
  }
});
