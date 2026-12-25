import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type ReplyPart, streamReply } from './ai';
import { type Call, chunk, json, sse, stubFetch } from './test-helpers';

const call = (id: string, args: string) => ({
  tool_calls: [{ index: 0, id, type: 'function', function: { name: 'save', arguments: args } }],
});
const usage = (input: number, output: number) => ({
  choices: [],
  usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output },
});

async function reply(answers: (() => Response)[], goOn: number | undefined = 2) {
  const { fetch, calls } = stubFetch(() => answers.shift()?.() ?? json({ error: { message: 'No more.' } }, 400));
  const saved: unknown[] = [];
  const parts: ReplyPart[] = [];
  for await (const part of streamReply(
    { provider: 'openai-compatible', baseUrl: 'http://model.test/v1' } as never,
    'test-model',
    {
      system: 'Be kind.',
      messages: [{ role: 'user', content: 'Write it.' }],
      goOn,
      maxRetries: 0,
      tools: {
        save: {
          description: 'Saves a text.',
          input: z.object({ text: z.string() }),
          run: async (input: unknown) => {
            saved.push(input);
            return 'Saved.';
          },
        },
      },
    },
    { fetch },
  ))
    parts.push(part);
  const text = parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
  const usages = parts.filter((part) => part.type === 'usage');
  return { parts, text, usages, saved, sent: calls.map((each: Call) => JSON.parse(each.body).messages) };
}

describe('an answer that is cut at its length limit', () => {
  it('goes on where it stopped, as one answer', async () => {
    const { text, usages, sent } = await reply([
      () => sse([chunk({ content: 'One two th' }), chunk({}, 'length'), usage(10, 4)]),
      () => sse([chunk({ content: 'ree.' }), chunk({}, 'stop'), usage(20, 2)]),
    ]);
    expect(text).toBe('One two three.');
    expect(usages).toHaveLength(1);
    expect(usages[0]).toMatchObject({ step: 0, wentOn: true, usage: { input: 30, output: 6 } });
    expect(usages[0]).not.toHaveProperty('cut');
    expect(sent[1].at(-2)).toMatchObject({ role: 'assistant', content: 'One two th' });
    expect(sent[1].at(-1).content).toContain('Go on from exactly where it stopped');
  });

  it('does a tool call again that was cut, and never the cut one', async () => {
    const { parts, text, saved, sent } = await reply([
      () => sse([chunk(call('a', '{"text":"long')), chunk({}, 'length')]),
      () => sse([chunk(call('b', '{"text":"short"}')), chunk({}, 'tool_calls')]),
      () => sse([chunk({ content: 'Done.' }), chunk({}, 'stop')]),
    ]);
    expect(saved).toEqual([{ text: 'short' }]);
    expect(parts.filter((part) => part.type === 'tool-call')).toHaveLength(1);
    expect(text).toBe('Done.');
    expect(sent[1].at(-1).content).toContain('in smaller parts');
  });

  it('stops after two more askings, and says that it is cut', async () => {
    const cut = () => sse([chunk({ content: 'x' }), chunk({}, 'length')]);
    const { text, usages, sent } = await reply([cut, cut, cut, cut]);
    expect([text, sent.length]).toEqual(['xxx', 3]);
    expect(usages[0]).toMatchObject({ cut: true, incomplete: true });
  });

  it('keeps what came when the next asking fails', async () => {
    const { text, usages } = await reply([() => sse([chunk({ content: 'Half' }), chunk({}, 'length')])]);
    expect(text).toBe('Half');
    expect(usages[0]).toMatchObject({ cut: true });
  });

  it('does not go on when it is not asked to', async () => {
    const { text, usages, sent } = await reply([() => sse([chunk({ content: 'Half' }), chunk({}, 'length')])], 0);
    expect([text, sent.length]).toEqual(['Half', 1]);
    expect(usages[0]).toMatchObject({ cut: true });
  });
});
