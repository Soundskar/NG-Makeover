import { describe, expect, it } from 'vitest';
import type { Service } from '../../lib/types';
import { dueMessage, type DueService } from '../salon/due';
import { en } from '../../i18n/en';
import { readBill } from './oneline';

const s = (id: string, price: number, price_min: number | null = null, price_max: number | null = null, is_variable = false) =>
  ({ id, name_en: id, price, price_min, price_max, is_variable }) as Service;
const gold = s('gold', 750), hydra = s('hydra', 3000), korean = s('korean', 750);
const brows = s('brows', 30, 30, 50), lip = s('lip', 30, 30, 50), arms = s('arms', 350), spa = s('spa', 1550, null, null, true);
const say = (...o: (Service | Service[])[]) => o.map((x) => ({ options: [x].flat(), price: null as number | null }));
const got = (r: ReturnType<typeof readBill>) => (r.ok ? r.lines.map((l) => `${l.service.id} ${l.price}`) : `${r.item} ${r.why}`);

describe('a bill in one line', () => {
  it('finds the services that add up to what she said', () => {
    expect(got(readBill(say([gold, hydra], brows), 800, []))).toEqual(['gold 750', 'brows 50']);
    expect(got(readBill(say(arms), 350, []))).toEqual(['arms 350']);
  });
  it('uses what the client had before when the money fits more than one', () => {
    expect(got(readBill(say([gold, korean], brows), 800, []))).toBe('0 which');
    expect(got(readBill(say([gold, korean], brows), 800, ['korean', 'gold']))).toEqual(['korean 750', 'brows 50']);
  });
  it('keeps to her usual threading when the money could also mean full face', () => {
    const everyday = s('everyday', 450, 450, 1150), diamond = s('diamond', 1250, 1250, 1850), face = s('face', 200);
    const said = say([everyday, diamond, hydra], [brows, face]);
    // Only the everyday facial fits 800; how the 800 splits is hers to say, and then the rest follows.
    expect(got(readBill(said, 800, ['brows', 'diamond']))).toBe('0 price');
    said[0]!.price = 750;
    expect(got(readBill(said, 800, ['brows', 'diamond']))).toEqual(['everyday 750', 'brows 50']);
  });
  it('uses the last one when no amount is said, and asks if there is none', () => {
    expect(got(readBill(say([gold, hydra]), null, ['hydra']))).toEqual(['hydra 3000']);
    expect(got(readBill(say([gold, hydra]), null, []))).toBe('0 which');
  });
  it('never guesses a price', () => {
    expect(got(readBill(say(brows), null, []))).toBe('0 price');
    expect(got(readBill(say(brows, lip), 80, []))).toBe('0 price');
    expect(got(readBill(say(brows, arms), 500, []))).toBe('0 price'); // 150 for eyebrows is not on the menu
    expect(got(readBill(say(spa, arms), 2150, []))).toEqual(['spa 1800', 'arms 350']);
  });
  it('leaves a lower amount for the bill to ask about', () => {
    expect(got(readBill(say(arms, gold), 1000, []))).toEqual(['arms 350', 'gold 750']);
  });
});

describe('the reminder message', () => {
  const t = ((k: keyof typeof en, o?: Record<string, unknown>) => Object.entries(o ?? {}).reduce((m, [a, b]) => m.replaceAll(`{${a}}`, String(b)), en[k] as string)) as Parameters<typeof dueMessage>[0]['t'];
  const d = (name_en: string, done_on: string) => ({ name_en, name_hi: null, done_on }) as unknown as DueService;
  it('names each service, and the days since the latest', () => {
    const text = dueMessage({ t, lang: 'en', studio: 'NGM', today: '2026-12-28', client: { client_name: 'Priya Rai', due: [d('Threading · Eyebrows', '2026-12-18'), d('Hydra facial', '2026-11-20')] } });
    expect(text).toContain("Hello Priya! It's been 10 days since your Eyebrows threading and Hydra facial at NGM");
  });
  it('reads well without a name', () => {
    expect(dueMessage({ t, lang: 'en', studio: 'NGM', today: '2026-12-28', client: { client_name: null, due: [d('Hydra facial', '2026-11-20')] } })).toMatch(/^Hello! /);
  });
});
