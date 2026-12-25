import { describe, expect, it } from 'vitest';
import { replyTitle, withoutNames } from './reply-title';

describe('saved reply titles', () => {
  it('skips sample headings and empty introductions in favor of a useful heading', () => {
    const text = '```sh\n# A comment\n```\n## Overview\n\n### **Switching plans**\nDetails';
    expect(replyTitle(text, 'How?')).toBe('Switching plans');
  });

  it('falls back to a real question or the first useful sentence, not a generic follow-up', () => {
    expect(replyTitle('Yes.', 'Can we deliver by **Friday**?')).toBe('Can we deliver by Friday?');
    expect(replyTitle('Of course! Here’s the answer:\n\nThe train leaves at noon. Bring your ticket.', 'Go on')).toBe(
      'The train leaves at noon.',
    );
    expect(replyTitle('الموعد غدًا. أخبرني إن تغير.')).toBe('الموعد غدًا.');
  });

  it('shortens long questions without breaking a character', () => {
    const question = `${'🎈'.repeat(90)} Is this too many?`;
    expect(replyTitle('Yes', question)).toBe(`${'🎈'.repeat(79)}…`);
  });

  it('keeps literal codes and identifiers when removing Markdown from a title', () => {
    expect(replyTitle('## Use `SUMMER_20_OFF`\n\nAt checkout.')).toBe('Use SUMMER_20_OFF');
    expect(replyTitle('The name is `__init__`.')).toBe('The name is __init__.');
    expect(replyTitle('Here it is.', 'What is order_line_id?')).toBe('What is order_line_id?');
  });
});

it('leaves out the names that a message to a group begins with', () => {
  const labels = ['Travel', 'Travel Pro', 'Money'];
  expect(withoutNames('@travel pro, @Money how much is it?', labels)).toBe('how much is it?');
  expect(withoutNames('@everyone ideas?', labels)).toBe('ideas?');
  expect(withoutNames('@Nobody ask @Money', labels)).toBe('@Nobody ask @Money');
  expect(withoutNames('@Travel', labels)).toBe('');
});
