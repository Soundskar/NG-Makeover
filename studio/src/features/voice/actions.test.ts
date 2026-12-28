import { beforeAll, describe, expect, it, vi } from 'vitest';
import { assistantSetup, helperSetup } from '../../../supabase/functions/voice-token/setup';
import { ACTIONS, SCREENS, type Plan } from './actions';
import { VoiceAgent } from './agent';
import { isClearYes } from './gate';
import { Nearby } from './nearby';

beforeAll(() => { vi.stubGlobal('window', globalThis); });

describe('the assistant that does things', () => {
  const setup = helperSetup(new Date('2026-12-28T20:00:00Z'));
  const tools = setup.tools[0]!.functionDeclarations as { name: string; behavior: string; parameters: { properties: Record<string, { enum?: string[] }> } }[];
  it('has exactly the tools the app can carry out', () => {
    expect(tools.map((t) => t.name).sort()).toEqual(['look_up', 'open_screen', 'finish', ...Object.keys(ACTIONS)].sort());
    expect(new Set(tools.map((t) => t.behavior))).toEqual(new Set(['BLOCKING']));
    expect(tools.find((t) => t.name === 'open_screen')!.parameters.properties.screen!.enum).toEqual(Object.keys(SCREENS));
  });
  it('has the new instructions, and today in India', () => {
    const said = setup.systemInstruction.parts[0]!.text;
    expect(said).toContain('HOW YOU SAVE THINGS');
    expect(said).toContain('WHO IS TALKING');
    expect(said).toContain('2026-12-29');
    expect(said).not.toMatch(/only look|cannot change|can't change/i);
    expect(assistantSetup.systemInstruction.parts[0]!.text).not.toContain('HOW YOU SAVE THINGS');
  });
});

describe('a yes to "kar doon?"', () => {
  it.each(['haan', 'haan kar do', 'kar do', 'kar dijiye', 'save kar do', 'haan ji sahi hai kar do', 'कर दो', 'हाँ, सेव कर दो।', 'कर दीजिए', 'ठीक है'])('accepts %s', (s) => {
    expect(isClearYes(s, [])).toBe(true);
  });
  it.each(['kar doon?', 'कर दूँ?', 'mat karo', 'nahi', 'hmm', 'sahi', 'haan paanch baje kar do', 'cancel kar do', 'haan ruko'])('refuses %s', (s) => {
    expect(isClearYes(s, [])).toBe(false);
  });
  it('takes "cancel kar do" only when cancelling is what was asked', () => {
    for (const yes of ['हाँ बना दो', 'haan bana do', 'हाँ जोड़ दो', 'हाँ दे दो', 'हाँ लिख दो']) expect(isClearYes(yes, [])).toBe(true);
    expect(isClearYes('हाँ नया बना दो', [])).toBe(false);
    expect(isClearYes('haan bana do', ['cancel'])).toBe(false);
    expect(isClearYes('haan cancel kar do', ['cancel'])).toBe(true);
    expect(isClearYes('cancel', ['cancel'])).toBe(false);
    expect(isClearYes('kar do')).toBe(false); // sending a message still needs its own yes
  });
});

describe('saving', () => {
  // The parts of the conversation that Gemini and the phone play, by hand.
  function talk(plan: Partial<Plan> = {}) {
    const run = vi.fn(async () => ({ saved: true }));
    const onPlan = vi.fn();
    const a = new VoiceAgent({
      onState: () => undefined, onHeard: () => undefined, onEnd: () => undefined,
      helper: { lookUp: async () => ({}), act: async () => ({ plan: { title: 'do_bill_new', lines: ['Neha'], run, ...plan } }), onPlan, onSaved: () => undefined },
    }) as any;
    a.write = () => undefined;
    return {
      run, onPlan, a,
      ask: () => a.run('bill', {}) as Promise<{ plan_id: string }>,
      readsOut: () => a.gate.assistantSpoke(),
      hears: (w: string) => a.receive({ serverContent: { inputTranscription: { text: w } } }),
      finish: (plan_id: string, what = 'save') => a.run('finish', { plan_id, do: what }) as Promise<{ saved: boolean }>,
    };
  }
  it('saves once, after it is read out and she says yes', async () => {
    const t = talk();
    const { plan_id } = await t.ask();
    expect(t.run).not.toHaveBeenCalled();
    t.readsOut();
    t.hears('haan kar do');
    expect(await t.finish(plan_id)).toEqual({ saved: true });
    expect((await t.finish(plan_id)).saved).toBe(false);
    expect(t.run).toHaveBeenCalledTimes(1);
  });
  it('saves nothing without her yes, whatever the assistant claims', async () => {
    const t = talk();
    const { plan_id } = await t.ask();
    t.readsOut();
    expect((await t.finish(plan_id)).saved).toBe(false);
    expect(t.run).not.toHaveBeenCalled();
  });
  it('does not take an earlier yes, or a yes to an older version', async () => {
    const t = talk();
    t.hears('haan');
    const old = await t.ask();
    t.readsOut();
    t.hears('haan');
    const now = await t.ask();
    expect((await t.finish(old.plan_id)).saved).toBe(false);
    expect((await t.finish(now.plan_id)).saved).toBe(false);
    expect(t.run).not.toHaveBeenCalled();
  }, 8000);
  it('forgets when she says no, and never sends WhatsApp by itself', async () => {
    const t = talk();
    const p = await t.ask();
    await t.finish(p.plan_id, 'forget');
    expect(t.onPlan).toHaveBeenLastCalledWith(null);
    const w = talk({ link: 'https://wa.me/1' });
    const q = await w.ask();
    w.readsOut();
    w.hears('haan');
    expect((await w.finish(q.plan_id)).saved).toBe(false);
    expect(t.run).not.toHaveBeenCalled();
    expect(w.run).not.toHaveBeenCalled();
  });
  it('closes the card when she says no, but not for a "nahi" from before', async () => {
    const t = talk();
    await t.ask();
    t.hears('नहीं, कविता का');
    expect(t.onPlan).not.toHaveBeenCalledWith(null);
    t.a.plan.readOut = true;
    t.a.talking = true;
    t.hears('नहीं, रहने दो');
    expect(t.onPlan).toHaveBeenLastCalledWith(null);
    expect(t.run).not.toHaveBeenCalled();
  });
  it('a double tap on Save saves once', async () => {
    const t = talk();
    await t.ask();
    await Promise.all([t.a.saveByTap(), t.a.saveByTap()]);
    expect(t.run).toHaveBeenCalledTimes(1);
  });
});

describe('voices nearby', () => {
  const sound = (level: number) => new Int16Array(640).fill(level * 32768).buffer;
  const heard = (pieces: ArrayBuffer[]) => pieces.some((p) => new Int16Array(p).some((x) => x !== 0));
  const afterHer = () => { const n = new Nearby(); for (let i = 0; i < 20; i++) n.pass(sound(0.2), false); return n; };
  it('sends everything while the assistant is quiet', () => {
    expect(heard(new Nearby().pass(sound(0.005), false))).toBe(true);
  });
  it('a quieter voice, or a short bang, does not cut the assistant off', () => {
    const n = afterHer();
    for (let i = 0; i < 100; i++) expect(heard(n.pass(sound(0.03), true))).toBe(false);
    for (const loud of [0.5, 0.5, 0.01, 0.01, 0.01]) expect(heard(n.pass(sound(loud), true))).toBe(false);
  });
  it('she can still interrupt, and her first word is kept', () => {
    const n = afterHer();
    const sent = [0, 1, 2, 3].map(() => n.pass(sound(0.15), true));
    expect(sent.slice(0, 3).some(heard)).toBe(false);
    expect(sent[3]).toHaveLength(4);
    expect(heard(sent[3]!)).toBe(true);
  });
});
