import { describe, expect, it } from 'vitest';
import { setup } from '../../../supabase/functions/voice-token/setup';
import { isClearYes, SendGate } from './gate';

describe('a clear yes', () => {
  it.each(['haan', 'Haan, bhej do.', 'haan ji bhej dijiye', 'theek hai bhej do', 'yes send it', 'हाँ', 'हां जी, भेज दो।', 'ठीक है', 'भेज दीजिए'])('accepts %s', (s) => {
    expect(isClearYes(s)).toBe(true);
  });
  it.each(['', 'hmm', 'nahi', 'mat bhej do', 'haan lekin atharah hazaar karo', 'haan ruko', 'theek nahi hai', 'Bhej doon?', 'भेज दूँ?',
    'भेज दूं', 'हाँ नहीं', 'नहीं, मत भेजो', 'haan 18000', 'bhej', 'ji'])('refuses %s', (s) => {
    expect(isClearYes(s)).toBe(false);
  });
});

describe('send gate', () => {
  const asked = () => {
    const g = new SendGate();
    g.newDraft('d1');
    g.assistantSpoke();
    return g;
  };
  it('opens after the draft is read out and she says yes', () => {
    const g = asked();
    expect(g.allows('d1')).toBe(false);
    g.herWords('haan ');
    g.herWords('bhej do');
    expect(g.allows('d1')).toBe(true);
    g.assistantSpoke(); // "Theek hai, bhej rahi hoon" before the request arrives
    expect(g.allows('d1')).toBe(true);
  });
  it('ignores a yes from before the draft was read out', () => {
    const g = new SendGate();
    g.newDraft('d1');
    g.herWords('haan');
    expect(g.allows('d1')).toBe(false);
  });
  it('closes if she changes her mind', () => {
    const g = asked();
    g.herWords('haan');
    g.herWords(' nahi ruko');
    expect(g.allows('d1')).toBe(false);
  });
  it('a yes covers only the draft she heard', () => {
    const g = asked();
    g.herWords('haan');
    g.newDraft('d2');
    expect(g.allows('d1')).toBe(false);
    expect(g.allows('d2')).toBe(false);
  });
});

it('every voice tool is NON_BLOCKING, which this model needs at HIGH thinking', () => {
  expect(setup.generationConfig.thinkingConfig.thinkingLevel).toBe('HIGH');
  expect(setup.tools[0]!.functionDeclarations.every((f) => f.behavior === 'NON_BLOCKING')).toBe(true);
});
