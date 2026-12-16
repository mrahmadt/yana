import { describe, expect, it } from 'vitest';
import { conversationOf, instructionsFor, stampOf } from './instructions';

const at = (time: string) => new Date(`2026-12-08T${time}:00Z`);

describe('instructionsFor', () => {
  const input = {
    assistant: { name: 'Kite', personality: 'calm' as const, instructions: 'Help me plan my week.' },
    person: 'Sara',
    space: 'Work',
    aboutYou: 'I live in Riyadh.',
    spaceAboutYou: 'I lead a team of six.',
    now: at('21:30'),
    zone: 'Asia/Riyadh',
  };

  it('puts the parts in order: who and when, how it works, personality, instructions, About you, the space’s', () => {
    const text = instructionsFor(input);
    const order = [
      "You are Kite. You are chatting with Sara. Today's date is Wednesday, 2026-12-09, in Sara's time zone (Asia/Riyadh, UTC+03:00).",
      'How you work:',
      'Your personality: calm and precise.',
      'What you help with, as whoever set you up wrote it:\nHelp me plan my week.',
      'About Sara, written by Sara. Every assistant of Sara reads it:\nI live in Riyadh.',
      'About Sara in the space “Work”, written by Sara. Only the assistants of this space read it:\nI lead a team of six.',
    ].map((part) => text.indexOf(part));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('leaves out a part that has nothing in it', () => {
    const text = instructionsFor({
      ...input,
      assistant: { name: 'Kite', personality: null, instructions: ' ' },
      aboutYou: '',
      spaceAboutYou: '',
    });
    expect(text).not.toContain('Your personality');
    expect(text).not.toContain('What you help with');
    expect(text).not.toContain('About Sara');
    expect(text).not.toContain('\n\n\n');
  });
});

describe('conversationOf', () => {
  const message = (role: 'user' | 'assistant', text: string, time: string, status = 'complete') => ({
    role,
    text,
    status,
    createdAt: at(time),
  });

  it('gives the person’s messages under their times, in the given time zone', () => {
    expect(stampOf(at('21:30'), 'Asia/Riyadh')).toBe('[Wed 2026-12-09 00:30]');
    expect(
      conversationOf([message('user', 'Hi', '09:00'), message('assistant', 'Hello', '09:00')], 'UTC', 1000),
    ).toEqual([
      { role: 'user', content: '[Tue 2026-12-08 09:00]\nHi' },
      { role: 'assistant', content: 'Hello' },
    ]);
  });

  it('leaves out a reply that failed or has no text, and joins the messages around it', () => {
    const turns = conversationOf(
      [
        message('user', 'One', '09:00'),
        message('assistant', 'Half a re', '09:00', 'failed'),
        message('user', 'Two', '09:05'),
        message('assistant', '', '09:05', 'stopped'),
        message('user', 'Three', '09:06'),
        message('assistant', 'Stopped he', '09:06', 'stopped'),
        message('user', 'Four', '09:07'),
      ],
      'UTC',
      1000,
    );
    expect(turns).toEqual([
      {
        role: 'user',
        content: '[Tue 2026-12-08 09:00]\nOne\n\n[Tue 2026-12-08 09:05]\nTwo\n\n[Tue 2026-12-08 09:06]\nThree',
      },
      { role: 'assistant', content: 'Stopped he' },
      { role: 'user', content: '[Tue 2026-12-08 09:07]\nFour' },
    ]);
  });

  it('gives a reply the calls of the offered tools that ended, and counts a reply that only called tools', () => {
    const call = (id: string, status = 'done', name = 'remember') => ({ name, status, summary: `Saved ${id}` });
    const reply = {
      ...message('assistant', 'Noted.', '09:00'),
      tools: [call('a'), call('b', 'running'), call('c', 'done', 'web')],
    };
    const toolsOnly = { ...message('assistant', '', '09:01'), tools: [call('d')] };
    const saved = [message('user', 'Hi', '09:00'), reply, message('user', 'And?', '09:01'), toolsOnly];
    expect(conversationOf(saved, 'UTC', 1000, new Set(['remember']))).toEqual([
      { role: 'user', content: '[Tue 2026-12-08 09:00]\nHi' },
      { role: 'assistant', content: 'Noted.', tools: [{ name: 'remember', result: 'Saved a' }] },
      { role: 'user', content: '[Tue 2026-12-08 09:01]\nAnd?' },
      { role: 'assistant', content: '', tools: [{ name: 'remember', result: 'Saved d' }] },
    ]);
    // Without the tool on offer, a reply is its text only.
    expect(conversationOf(saved, 'UTC', 1000).map((turn) => turn.content)).toEqual([
      '[Tue 2026-12-08 09:00]\nHi',
      'Noted.',
      '[Tue 2026-12-08 09:01]\nAnd?',
    ]);
  });

  it('keeps the newest messages that fit, and starts with a message of the person', () => {
    const saved = [
      message('user', 'a'.repeat(40), '09:00'),
      message('assistant', 'b'.repeat(40), '09:00'),
      message('user', 'c'.repeat(40), '09:01'),
      message('assistant', 'd'.repeat(40), '09:01'),
      message('user', 'e'.repeat(40), '09:02'),
    ];
    // A message of the person counts with its time stamp (23 characters).
    expect(conversationOf(saved, 'UTC', 170).map((turn) => turn.content.at(-1))).toEqual(['c', 'd', 'e']);
    // Room for two: the older of them is a reply, which cannot start the conversation.
    expect(conversationOf(saved, 'UTC', 80).map((turn) => turn.content.at(-1))).toEqual(['e']);
    // The newest is given even when it alone is over the limit.
    expect(conversationOf(saved, 'UTC', 10)).toHaveLength(1);
    // So is everything after the newest reply, as the person's messages after a reply that failed.
    const after = [...saved, message('assistant', 'x', '09:03', 'failed'), message('user', 'f'.repeat(40), '09:04')];
    expect(conversationOf(after, 'UTC', 10).map((turn) => turn.content)).toEqual([
      `[Tue 2026-12-08 09:02]\n${'e'.repeat(40)}\n\n[Tue 2026-12-08 09:04]\n${'f'.repeat(40)}`,
    ]);
  });
});
