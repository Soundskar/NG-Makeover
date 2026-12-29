import { expect, it } from 'vitest';
import { chatsOf, group, type ChatMessage } from './chats';

const now = Date.parse('2026-12-29T18:00:00Z');
const m = (phone: string, hoursAgo: number, body: string, p: Partial<ChatMessage> = {}): ChatMessage => ({ phone, name: null, incoming: true, kind: 'text', body, at: new Date(now - hoursAgo * 3_600_000).toISOString(), status: 'received', problem: null, ...p });
const out = { incoming: false, status: 'sent' };

it('finds who is waiting, and what they wrote since the last answer', () => {
  const [a, b] = group([m('919811100001', 1, 'And a trial?'), m('919811100001', 2, 'Hello'), m('919811100001', 3, 'Old', out), m('919811100001', 4, 'Older', { name: 'neha💄' }), m('919811100002', 5, 'Thanks', out), m('919811100002', 6, 'Price?')], new Map([['9811100001', 'Neha Singh']]), now);
  expect(a!.name).toBe('Neha Singh');
  expect(a!.waiting.map((x) => x.body)).toEqual(['Hello', 'And a trial?']);
  expect(b!.waiting).toEqual([]);
});
it('still counts a client as waiting when the reply failed', () => {
  expect(group([m('919811100001', 2, 'Price?'), m('919811100001', 1, 'x', { ...out, status: 'failed' })], new Map(), now)[0]!.waiting).toHaveLength(1);
});
it('allows a reply for 24 hours after the client wrote, not after the salon did', () => {
  const c = (h: number) => group([m('919811100001', h, 'Hi'), m('919811100001', 0.1, 'x', out)], new Map(), now)[0]!.canReply;
  expect(c(23.9)).toBe(true);
  expect(c(24.1)).toBe(false);
});
it('finds a chat by saved name, WhatsApp name or number', () => {
  const list = group([m('919811100001', 1, 'Hi', { name: 'Priya' }), m('447700900123', 1, 'Hi', { name: 'Anjali' })], new Map([['9811100001', 'Neha Singh']]), now);
  for (const s of ['neha', 'Priya', '98111 00001', '+91 9811100001']) expect(chatsOf(s, list).map((x) => x.phone), s).toEqual(['919811100001']);
  expect(chatsOf('447700900123', list)).toHaveLength(1);
});
