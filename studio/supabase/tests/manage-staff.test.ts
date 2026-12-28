import { beforeEach, expect, it, vi } from 'vitest';

// The real function, with Supabase played by hand: who may add and change people.
type U = { id: string; app_metadata: Record<string, unknown>; [k: string]: unknown };
const db = vi.hoisted(() => ({ users: [] as any[], profiles: [] as any[], caller: '' }));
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
    from: () => ({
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
  return { status: r.status, ...(await r.json()) as { error?: string; id: string; no_login?: boolean } };
};
const user = (id: string) => db.users.find((u) => u.id === id) as U;
beforeEach(async () => {
  vi.stubGlobal('Deno', { serve: (h: typeof handler) => { handler = h; }, env: { get: () => 'x' } });
  vi.resetModules();
  await import(/* @vite-ignore */ '../functions/manage-staff/index.ts' as string);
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
    { action: 'update', user_id: 'rina', display_name: 'X' }, { action: 'update', user_id: 'mom', active: false }, { action: 'delete', user_id: 'rina' },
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
it('refuses staff', async () => { expect((await call('rina', reena)).status).toBe(403); });
