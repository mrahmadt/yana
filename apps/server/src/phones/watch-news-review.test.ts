import type { ToolCall } from '@app/contracts';
import { expect, it } from 'vitest';
import { practiceTools } from '../chat/practice-tool';
import { watchRequest } from './watch-news-review';

const saved = {
  id: 'request',
  callId: 'call',
  tool: 'practice_action',
  action: 'run a practice action',
  detail: 'It does nothing. It is here to try approvals.',
  sensitive: false,
};
const call: ToolCall = {
  id: 'call',
  name: 'practice_action',
  status: 'waiting',
  offset: 0,
  summary: 'Waiting',
  approval: { id: saved.id, action: saved.action, detail: saved.detail },
};

it('shows the whole request of a known action, including the details', () => {
  const ask = practiceTools().practice_action?.approval?.({});
  if (!ask) throw new Error('Missing practice action');
  expect(watchRequest([{ ...call, approval: { id: saved.id, ...ask } }], saved)).toEqual({
    id: 'request',
    text: 'Run a practice action\nIt does nothing. It is here to try approvals.',
  });
  const place = { id: saved.id, action: 'delete your saved place “Gym”' };
  expect(
    watchRequest([{ ...call, name: 'place_delete', approval: place }], {
      ...saved,
      tool: 'place_delete',
      action: place.action,
      detail: null,
    }),
  ).toEqual({ id: 'request', text: 'Delete your saved place “Gym”' });
});

it('withholds both the text and the approval ID of sensitive or ambiguous requests', () => {
  for (const flag of [
    { vaultUse: 'login' },
    { again: true },
    { unsure: true },
    { needsYou: true },
    { codeAsk: { host: 'mail.example' } },
    { certAsk: { host: 'mail.example' } },
    { payAsk: { host: 'shop.example', button: 'Buy', total: '25', reason: 'Book' } },
  ] as const) {
    const approval = { id: saved.id, action: saved.action, detail: saved.detail, ...flag };
    expect(watchRequest([{ ...call, approval }], saved)).toBeNull();
  }
  for (const name of ['vault_contact', 'browser_act', 'bank__pay', 'server_tool_use', 'unknown']) {
    expect(watchRequest([{ ...call, name }], { ...saved, tool: name })).toBeNull();
  }
  expect(watchRequest([call], { ...saved, sensitive: true })).toBeNull();
  expect(watchRequest([call, { ...call, id: 'second' }], saved)).toBeNull();
});

it('never offers a partial request or one exposing a credential', () => {
  for (const detail of ['x'.repeat(250), '1\n2\n3\n4\n5\n6', 'PIN: 4728']) {
    const approval = { id: saved.id, action: saved.action, detail };
    expect(watchRequest([{ ...call, approval }], { ...saved, detail })).toBeNull();
  }
});

it('requires a waiting card for this exact saved request, call and action', () => {
  expect(watchRequest([{ ...call, status: 'done' }], saved)).toBeNull();
  for (const changed of [
    { id: 'next' },
    { callId: 'another' },
    { tool: 'place_delete' },
    { action: 'different action' },
    { detail: 'different details' },
    { detail: null },
  ]) {
    expect(watchRequest([call], { ...saved, ...changed })).toBeNull();
  }
});
