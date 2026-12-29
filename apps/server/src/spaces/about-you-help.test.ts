import { describe, expect, it } from 'vitest';
import { aboutYouHelpPrompt, parseAboutYouHelp } from './about-you-help';

const none = { notes: '', answers: [], finish: false };

describe('Help me write About you', () => {
  it('reads a question, and refuses one when the draft is due', () => {
    expect(parseAboutYouHelp('{"question": "What do you do for work?"}', none)).toEqual({
      kind: 'question',
      question: 'What do you do for work?',
    });
    expect(parseAboutYouHelp('{"question": "Anything else?"}', { ...none, finish: true })).toBeNull();
  });

  it('reads a draft with raw line breaks, but not before any answer', () => {
    const answered = { notes: '', answers: [{ question: 'Work?', answer: 'I teach.' }], finish: true };
    expect(parseAboutYouHelp('{"draft": "I teach.\nI have two kids."}', answered)).toEqual({
      kind: 'draft',
      content: 'I teach.\nI have two kids.',
    });
    expect(parseAboutYouHelp('{"draft": "I teach."}', none)).toBeNull();
    expect(parseAboutYouHelp('{"draft": "I teach."}', { ...answered, finish: false })).toBeNull();
  });

  it('keeps long notes word for word', () => {
    const notes = 'a '.repeat(3100);
    const input = { notes, answers: [{ question: 'More?', answer: 'Yes.' }], finish: true };
    expect(parseAboutYouHelp(JSON.stringify({ draft: 'Shortened.' }), input)).toBeNull();
    expect(parseAboutYouHelp(JSON.stringify({ draft: `${notes} Yes.` }), input)).toMatchObject({ kind: 'draft' });
    expect(aboutYouHelpPrompt(input, 'Robin')).toContain('keep them word for word');
  });
});
