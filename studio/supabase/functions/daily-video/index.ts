// Takes in the salon's video of the day from the family computer. The computer
// can't log in, so it sends a long secret key. It gets back a one-time address
// to put that day's file at, and nothing else: it can't read or list anything.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { realDay, tooOld } from './names.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function sameKey(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

Deno.serve(async (req) => {
  const secret = Deno.env.get('DAILY_VIDEO_KEY') ?? '';
  if (secret.length < 32 || !sameKey(req.headers.get('x-video-key') ?? '', secret)) return json({ error: 'Not allowed.' }, 401);
  if (req.method !== 'POST') return json({ error: 'Not allowed.' }, 405);
  const body = await req.json().catch(() => null) as { day?: unknown; caption?: unknown } | null;
  const day = realDay(body?.day);
  if (!day) return json({ error: 'Which day is the video for?' }, 400);
  const caption = typeof body?.caption === 'string' ? body.caption.trim().slice(0, 2200) : '';

  const files = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } }).storage.from('videos');
  try {
    if (caption) {
      const up = await files.upload(`${day}.txt`, new Blob([caption], { type: 'text/plain;charset=utf-8' }), { contentType: 'text/plain;charset=utf-8', upsert: true });
      if (up.error) throw up.error;
    }
    const { data: list, error } = await files.list('', { limit: 200 });
    if (error) throw error;
    const old = tooOld([...list.map((f) => f.name), `${day}.mp4`]).filter((n) => !n.startsWith(day));
    if (old.length) await files.remove(old);
    const put = await files.createSignedUploadUrl(`${day}.mp4`, { upsert: true });
    if (put.error) throw put.error;
    return json({ put: put.data.signedUrl });
  } catch (e) {
    console.error(e);
    return json({ error: 'Something went wrong.' }, 500);
  }
});
