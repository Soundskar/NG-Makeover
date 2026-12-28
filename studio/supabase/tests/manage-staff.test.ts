import { beforeEach, expect, it, vi } from 'vitest';

// The real function, with Supabase played by hand: who may add and change people.
type U = { id: string; app_metadata: Record<string, unknown>; [k: string]: unknown };
const db = vi.hoisted(() => ({ users: [] as any[], profiles: [] as any[], logins: [] as any[], caller: '' }));
vi.mock('npm:@supabase/supabase-js@2', () => ({
  createClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: db.users.find((u) => u.id === db.caller) } }),
      admin: {
        getUserById: async (id: string) => ({ data: { user: db.users.find((u) => u.id === id) ?? null } }),
        createUser: async (x: object) => { const user = { id: `u${db.users.length}`, app_metadata: {}, ...x }; db.users.push(user); return { data: { user }, error: null }; },
        updateUserById: async (id: string, x: any) => { const u = db.users.find((v) => v.id === id); Object.assign(u, x, { app_metadata: { ...u.app_metadata, ...x.app_metadata } }); return { error: null }; },
        deleteUser: async () => ({}),
      },
    },
    from: (table: string) => (table === 'staff_logins' ? {
      select: async () => ({ data: db.logins, error: null }),
      upsert: async (x: any) => { db.logins = [...db.logins.filter((l) => l.user_id !== x.user_id), x]; return { error: null }; },
      delete: () => ({ eq: async (_: string, id: string) => { db.logins = db.logins.filter((l) => l.user_id !== id); return { error: null }; } }),
    } : {
      select: () => ({ eq: (k: string, v: unknown) => ({ maybeSingle: async () => ({ data: db.profiles.find((p) => p[k] === v) ?? null }) }) }),
      insert: async (p: object) => { db.profiles.push({ active: true, ...p }); return { error: null }; },
      update: (x: object) => ({ eq: async (_: string, id: string) => { Object.assign(db.profiles.find((p) => p.id === id), x); return { error: null }; } }),
    }),
  }),
}));
let handler: (r: Request) => Promise<Response>;
const call = async (as: string, body: object) => {
  db.caller = as;
  const r = await handler(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));
  return { status: r.status, ...(await r.json()) as { error?: string; id: string; no_login?: boolean; logins?: { user_id: string; pin: string }[] } };
};
const user = (id: string) => db.users.find((u) => u.id === id) as U;
beforeEach(async () => {
  vi.stubGlobal('Deno', { serve: (h: typeof handler) => { handler = h; }, env: { get: () => 'x' } });
  vi.resetModules();
  await import(/* @vite-ignore */ '../functions/manage-staff/index.ts' as string);
  db.logins = [];
  db.users = [{ id: 'guest', app_metadata: { guest: true } }, { id: 'mom', app_metadata: {} }, { id: 'rina', app_metadata: {} }];
  db.profiles = db.users.map((u) => ({ id: u.id, username: u.id, display_name: u.id, is_owner: u.id !== 'rina', active: true }));
});
const reena = { action: 'create', username: 'reena', pin: '123456', display_name: 'Reena', is_staff: true };

it('lets the Guest add someone, but never with a working login', async () => {
  const r = await call('guest', reena);
  expect(r).toMatchObject({ status: 200, no_login: true });
  expect(user(r.id)).toMatchObject({ ban_duration: '876000h', app_metadata: { no_login: true } });
  expect(user(r.id).password).not.toBe('123456');
  expect((await call('guest', { action: 'update', user_id: r.id, active: false })).status).toBe(200);
  expect((await call('guest', { action: 'update', user_id: r.id, active: true })).status).toBe(200);
  expect(user(r.id).ban_duration).toBe('876000h');
});
it('keeps the Guest away from owners, PINs and real logins', async () => {
  const r = await call('guest', reena);
  for (const body of [
    { ...reena, username: 'boss', is_owner: true }, { action: 'update', user_id: r.id, is_owner: true },
    { action: 'reset_pin', user_id: r.id, pin: '123456' }, { action: 'reset_pin', user_id: 'mom', pin: '123456' },
    { action: 'update', user_id: 'rina', display_name: 'X' }, { action: 'update', user_id: 'mom', active: false }, { action: 'delete', user_id: 'rina' }, { action: 'logins' },
  ]) expect((await call('guest', body)).status, JSON.stringify(body)).toBe(403);
  expect(db.profiles.find((p) => p.id === 'rina').display_name).toBe('rina');
});
it('gives a login with the first PIN an owner sets', async () => {
  const r = await call('mom', { ...reena, pin: undefined, no_login: true });
  expect(r.no_login).toBe(true);
  expect((await call('mom', { action: 'reset_pin', user_id: r.id, pin: '654321' })).status).toBe(200);
  expect(user(r.id)).toMatchObject({ password: '654321', ban_duration: 'none', app_metadata: { no_login: false } });
  expect((await call('mom', { ...reena, username: 'reena2' })).no_login).toBe(false);
});
it('refuses staff', async () => {
  expect((await call('rina', reena)).status).toBe(403);
  expect((await call('rina', { action: 'logins' })).status).toBe(403);
});
it('keeps employee PINs for the owner, newest one only, and never an owner\'s', async () => {
  const r = await call('mom', reena);
  await call('mom', { ...reena, username: 'boss', is_owner: true });
  expect((await call('mom', { action: 'logins' })).logins).toMatchObject([{ user_id: r.id, pin: '123456' }]);
  await call('mom', { action: 'reset_pin', user_id: r.id, pin: '777777' });
  await call('mom', { action: 'reset_pin', user_id: 'mom', pin: '999999' });
  expect((await call('mom', { action: 'logins' })).logins).toMatchObject([{ user_id: r.id, pin: '777777' }]);
});
