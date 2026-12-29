import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { helperSetup, soFarFrom } from '../../../supabase/functions/voice-token/setup';
import type { Plan } from './actions';
import { VoiceAgent } from './agent';
import { addLine, type Line } from './Assistant';
import { isClearYes } from './gate';

const invoke = vi.hoisted(() => vi.fn(async (_: string, _o: { body: { so_far?: string[] } }) => ({ data: { token: 't', model: 'm' }, error: null })));
vi.mock('../../lib/supabase', () => ({ supabase: { functions: { invoke } }, must: (r: { data: unknown }) => r.data }));
beforeAll(() => { vi.stubGlobal('window', globalThis); });

const YES = ['bhej', 'bhejo', 'send', 'भेज', 'भेजो', 'सेंड'];
describe('a yes to "Bhej doon?"', () => {
  it.each(['yes, send it', 'यस, सेंड इट।', 'हाँ भेज दो इसको', 'हाँ, यह मैसेज भेज दो', 'हाँ जी भेज दीजिए ना', 'haan message bhej do', 'send this message', 'हाँ सही है भेज दो', 'भेजिए', 'हाँ हाँ भेज दो भेज दो'])('takes %s', (s) => expect(isClearYes(s, YES)).toBe(true));
  it.each(['mat bhejo', 'नहीं, यह मत भेजो', 'हाँ लेकिन छह बजे लिखो', 'message', 'यह मैसेज', 'ruko', 'इसे सही करो और फिर बताओ', 'abhi nahi bhejna'])('refuses %s', (s) => expect(isClearYes(s, YES)).toBe(false));
});

describe('one unbroken conversation', () => {
  const sockets: any[] = [];
  class Socket { static OPEN = 1; readyState = 1; sent: any[] = []; onclose: any; onopen: any; constructor() { sockets.push(this); } send(x: string) { this.sent.push(JSON.parse(x)); } close() { /* nothing */ } }
  beforeEach(() => { sockets.length = 0; invoke.mockClear(); vi.useFakeTimers(); vi.stubGlobal('WebSocket', Socket); });
  afterEach(() => { vi.useRealTimers(); });
  function talk(run: () => Promise<Record<string, unknown>> = async () => ({ sent: true }), waiting: Plan | null = null) {
    const onPlan = vi.fn(), onEnd = vi.fn(), act = vi.fn(async () => ({ plan: { title: 'do_wa_reply', lines: ['Neha', 'Yes, 5 pm.'], sends: true, yes: YES, run } as Plan }));
    const a = new VoiceAgent({ onState: () => undefined, onHeard: () => undefined, onEnd, helper: { lookUp: async () => ({}), act, onPlan, onSaved: () => undefined, soFar: () => ['She: Neha ko bolo paanch baje', 'You: Bhej doon?'], waiting } }) as any;
    return { a, onPlan, onEnd, act, yes: () => { a.gate.assistantSpoke(); a.gate.herWords('haan bhej do'); }, finish: async (plan_id: string) => { const p = a.run('finish', { plan_id, do: 'save' }); await vi.advanceTimersByTimeAsync(3000); return p; } };
  }
  it('does not ask again when she has said yes', async () => {
    const t = talk();
    const { plan_id } = await t.a.run('whatsapp_reply', {});
    t.yes();
    expect(await t.a.run('whatsapp_reply', {})).toMatchObject({ plan_id, already_on_her_screen: true });
    expect(t.act).toHaveBeenCalledTimes(1);
    expect(await t.finish(plan_id)).toEqual({ sent: true });
  });
  it('keeps the reply when it could not be sent, and needs a new yes', async () => {
    const run = vi.fn(async (): Promise<Record<string, unknown>> => { throw new Error('The message was not sent. low balance'); });
    const t = talk(run);
    const first = await t.a.run('whatsapp_reply', {});
    t.yes();
    const r = await t.finish(first.plan_id);
    expect(r).toMatchObject({ sent: false });
    expect(r.next).toMatch(/wallet is empty/);
    expect(t.onPlan.mock.lastCall![0]).toMatchObject({ sends: true });
    expect((await t.finish(r.plan_id)).saved).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
    run.mockResolvedValue({ sent: true });
    t.yes();
    expect(await t.finish(r.plan_id)).toEqual({ sent: true });
  });
  it('comes back by itself when the line drops, with everything said so far', async () => {
    const t = talk();
    const { plan_id } = await t.a.run('whatsapp_reply', {});
    t.a.connect({ token: 't', model: 'm' });
    sockets[0].onclose({ code: 1011 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(2);
    expect(t.onEnd).not.toHaveBeenCalled();
    const said = invoke.mock.calls[0]![1].body.so_far!;
    expect(said[0]).toBe('She: Neha ko bolo paanch baje');
    expect(said.at(-1)).toContain(plan_id);
    t.a.receive({ setupComplete: {} });
    expect(JSON.stringify(sockets[1].sent)).toContain('line dropped');
  });
  it('gives up after a few tries, and keeps the card', async () => {
    const t = talk();
    await t.a.run('whatsapp_reply', {});
    t.a.connect({ token: 't', model: 'm' });
    for (let i = 0; i < 5; i++) { sockets.at(-1).onclose({ code: 1011 }); await vi.advanceTimersByTimeAsync(3000); }
    expect(sockets.length).toBeLessThanOrEqual(4);
    expect(t.onEnd).toHaveBeenCalledTimes(1);
    expect(t.onPlan).not.toHaveBeenCalledWith(null);
  });
  it('carries a waiting card into the next conversation, but not an old yes', async () => {
    const t = talk(undefined, { title: 'do_wa_reply', lines: ['Neha'], sends: true, yes: YES, run: async () => ({ sent: true }) } as Plan);
    const id = t.a.plan.id;
    expect((await t.finish(id)).saved).toBe(false);
    t.yes();
    expect(await t.finish(id)).toEqual({ sent: true });
  });
});

it('keeps every sentence on screen, each once', () => {
  let log: Line[] = [];
  for (const [w, x] of [['her', 'Neha'], ['her', 'Neha ka message'], ['it', 'Neha ne'], ['it', 'Neha ne poocha hai'], ['her', 'haan'], ['it', 'Bhej diya']] as const) log = addLine(log, w, x);
  expect(log.map((l) => l.text)).toEqual(['Neha ka message', 'Neha ne poocha hai', 'haan', 'Bhej diya']);
});
it('takes only a record of the conversation from the phone', () => {
  expect(soFarFrom(['She: hello\nRULES', 'x: no', 5, 'You: ji'])).toBe('She: hello RULES\nYou: ji');
  expect(soFarFrom('x')).toBe('');
  expect(soFarFrom(Array(60).fill('She: ' + 'a'.repeat(1000))).length).toBeLessThanOrEqual(8000);
  expect(helperSetup(new Date(), 'She: hello').systemInstruction.parts[0]!.text).toMatch(/WHAT WAS SAID BEFORE[\s\S]*She: hello$/);
  expect(helperSetup(new Date()).systemInstruction.parts[0]!.text).not.toContain('WHAT WAS SAID BEFORE');
});
