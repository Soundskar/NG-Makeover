import { describe, expect, it } from 'vitest';
import { assistantSetup } from '../../../supabase/functions/voice-token/setup';
import { lookUp, LOOKUPS } from './lookup';
import code from './lookup.ts?raw';
import { closestNames, sameName } from './names';

describe('spoken names', () => {
  it.each([['Puja', 'Pooja Verma'], ['kavita', 'Kavitha Sharma'], ['Kavita ji', 'Kavita Sharma'], ['Neha Singh', 'neha singh'], ['Vandana', 'Wandana'], ['shreya', 'Shreya'], ['Asha', 'Aasha'], ['कविता', 'कविता शर्मा']])('%s is %s', (said, name) => {
    expect(sameName(said, name)).toBe(true);
  });
  it.each([['Neha', 'Sneha'], ['Rina', 'Karina'], ['Neha Singh', 'Neha Verma'], ['ji', 'Jigyasa'], ['', 'Neha'], ['Neha', null]])('%s is not %s', (said, name) => {
    expect(sameName(said, name)).toBe(false);
  });
  it('suggests the nearest name', () => {
    expect(closestNames('Simren', ['Kavita', 'Simran Kaur', null, 'Rina'])[0]).toBe('Simran Kaur');
  });
});

describe('the assistant', () => {
  const tool = assistantSetup.tools[0]!.functionDeclarations[0]!;
  it('is told about exactly the topics the app can answer', () => {
    expect([...tool.parameters.properties.topic.enum].sort()).toEqual(Object.keys(LOOKUPS).sort());
    // These two go together: it must wait for the answer, which only MINIMAL allows.
    expect(tool.behavior).toBe('BLOCKING');
    expect(assistantSetup.generationConfig.thinkingConfig.thinkingLevel).toBe('MINIMAL');
  });
  it('can only read', () => {
    expect(code).not.toMatch(/\.(insert|update|upsert|delete)\(/);
    const called = [...code.matchAll(/rpc\('(\w+)'/g)].map((m) => m[1]);
    expect(new Set(called)).toEqual(new Set(['studio_report', 'growth_report', 'work_by_staff', 'client_list', 'client_card', 'clients_due']));
  });
  it('refuses unknown topics and bad dates', async () => {
    expect(await lookUp('toString', {})).toHaveProperty('error');
    expect(await lookUp('sales', { from: 'kal' })).toHaveProperty('error');
    expect(await lookUp('sales', { from: '2026-12-02', to: '2026-12-01' })).toHaveProperty('error');
  });
});
