// Keeps a copy of every table in private storage, one a day for 30 days. The app
// asks for it the first time anyone opens it each day; asking again does nothing.
// PINs are never in it. No one can download a copy through this function.

import { createClient } from 'npm:@supabase/supabase-js@2';

const BUCKET = 'backups';
const KEEP = 30;
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Not allowed.' }, 405);
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  try {
    const { data: auth } = await admin.auth.getUser((req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, ''));
    if (!auth.user) return json({ error: 'Please log in again.' }, 401);
    const { data: who } = await admin.from('profiles').select('active').eq('id', auth.user.id).maybeSingle();
    if (!who?.active) return json({ error: 'Not allowed.' }, 403);

    const files = admin.storage.from(BUCKET);
    const { data: list, error: bad } = await files.list('', { limit: 100, sortBy: { column: 'name', order: 'desc' } });
    if (bad) throw bad;
    const names = list.map((f) => f.name).filter((n) => n.endsWith('.json.gz'));
    const name = `${new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)}.json.gz`;
    if (!names.includes(name)) {
      const { data, error } = await admin.rpc('backup_all');
      if (error) throw error;
      const zipped = await new Response(new Blob([JSON.stringify(data)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
      const up = await files.upload(name, zipped, { contentType: 'application/gzip' });
      // Two phones at the same moment: the other one saved it.
      if (up.error && !/exists/i.test(up.error.message)) throw up.error;
      names.unshift(name);
      const old = names.slice(KEEP);
      if (old.length) await files.remove(old);
    }
    return json({ last: names[0]!.slice(0, 10), copies: Math.min(names.length, KEEP) });
  } catch (e) {
    console.error(e);
    return json({ error: 'Something went wrong.' }, 500);
  }
});
