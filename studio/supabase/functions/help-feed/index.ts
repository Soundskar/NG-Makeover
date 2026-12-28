// Mom's help requests and the problems the app noticed, for the owner's private
// dashboard. It only reads, and only for whoever has DASHBOARD_KEY:
//   npx supabase secrets set DASHBOARD_KEY=…
// Set a new key to shut the dashboard out.

import { createClient } from 'npm:@supabase/supabase-js@2';

function sameKey(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

Deno.serve(async (req) => {
  const secret = Deno.env.get('DASHBOARD_KEY') ?? '';
  // The key comes in a header, never in the address, so it stays out of logs.
  if (secret.length < 32 || !sameKey(req.headers.get('x-dashboard-key') ?? '', secret)) return new Response('Not found', { status: 404 });
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await admin.rpc('help_feed');
  if (error) return new Response('Could not read the data', { status: 500 });
  return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
});
