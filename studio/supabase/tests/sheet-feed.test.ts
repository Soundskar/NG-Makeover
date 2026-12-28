import { beforeAll, expect, it, vi } from 'vitest';

// The real function: which key opens which sheet.
const calls = vi.hoisted(() => [] as string[]);
vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => ({ rpc: async (f: string) => { calls.push(f); return { data: [['Name'], ['Pooja']], error: null }; } }) }));
let handler: (r: Request) => Promise<Response>;
const keys: Record<string, string> = { SHEET_FEED_KEY: 'b'.repeat(64), LOGIN_SHEET_KEY: 'c'.repeat(64) };
const get = async (tab: string, key = '') => (await handler(new Request(`http://x/?tab=${tab}&key=${key}`))).status;
beforeAll(async () => {
  vi.stubGlobal('Deno', { serve: (h: typeof handler) => { handler = h; }, env: { get: (k: string) => keys[k] ?? 'x' } });
  await import(/* @vite-ignore */ '../functions/sheet-feed/index.ts' as string);
});
it('opens the login list only with its own key', async () => {
  expect(await get('logins', keys.SHEET_FEED_KEY)).toBe(404);
  expect(await get('logins')).toBe(404);
  expect(calls).toEqual([]);
  expect(await get('logins', keys.LOGIN_SHEET_KEY)).toBe(200);
  expect(calls).toEqual(['sheet_logins']);
});
it('keeps the other tabs on the usual key', async () => {
  expect(await get('clients', keys.LOGIN_SHEET_KEY)).toBe(404);
  expect(await get('clients', keys.SHEET_FEED_KEY)).toBe(200);
  expect(await get('prices', keys.SHEET_FEED_KEY)).toBe(200);
  expect(await get('turnover', keys.SHEET_FEED_KEY)).toBe(200);
  expect(await get('nope', keys.SHEET_FEED_KEY)).toBe(400);
  expect(calls.slice(1)).toEqual(['sheet_feed', 'sheet_business', 'sheet_work']);
});
it('serves no logins before a key is set', async () => {
  delete keys.LOGIN_SHEET_KEY;
  expect(await get('logins', 'x')).toBe(404);
  expect(await get('logins')).toBe(404);
});
