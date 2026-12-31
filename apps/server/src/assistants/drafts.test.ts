import { describe, expect, it } from 'vitest';
import { draftPrompt, draftSystem, parseDraft } from './drafts';

describe('draftSystem', () => {
  // An assistant decides open details itself in a chat, so a wish to be asked is the person's own and stays.
  it('keeps a person’s wish to be asked when unsure, and adds no such rule that nobody asked for', () => {
    expect(draftSystem('write')).toContain(
      '- Leave out tone, personality and honesty rules: the assistant already has them. Leave out an “ask when unsure” rule too, unless the person asked for one.',
    );
  });
});

describe('parseDraft', () => {
  it('reads a draft inside a code fence and trims what does not fit', () => {
    const answer = `Here it is:\n\`\`\`json\n${JSON.stringify({
      instructions: 'Help me plan my week.\n\n  Every Sunday, send me a plan.  ',
      ideas: [
        { label: 'Send a morning summary', line: 'Each morning, tell me what is due today.' },
        { label: 'Already there', line: 'Every Sunday, send me a plan.' },
        { label: '', line: 'empty label' },
      ],
      questions: [
        {
          question: 'When should the plan arrive?',
          options: [
            { label: 'Sunday at 6 pm', line: 'Every Sunday, send me a plan.' },
            { label: 'Monday at 7 am', line: 'Every Monday at 7 am, send me a plan.' },
          ],
          suggested: 0,
        },
        { question: 'One option only', options: [{ label: 'a', line: 'b' }], suggested: 0 },
      ],
      tips: [{ text: 'Your calendar is not connected yet.', fix: { label: '', line: '', replaces: '' } }],
      about: 'Plans the week. Send it: weekly plans, reminders.',
    })}\n\`\`\``;
    const draft = parseDraft('write', answer);
    expect(draft?.instructions).toBe('Help me plan my week.\nEvery Sunday, send me a plan.');
    expect(draft?.ideas).toEqual([
      { label: 'Send a morning summary', line: 'Each morning, tell me what is due today.' },
    ]);
    expect(draft?.questions).toHaveLength(1);
    expect(draft?.questions[0]?.suggested).toBe(0);
    expect(draft?.tips[0]?.fix.label).toBe('');
  });

  it('refuses an answer without an About or JSON', () => {
    expect(parseDraft('about', 'I cannot help with that.')).toBeNull();
    expect(parseDraft('about', '{"about": "  "}')).toBeNull();
    expect(parseDraft('about', '{"about": "Handles bills."}')?.about).toBe('Handles bills.');
  });

  it('puts the person’s words and the personality into the request', () => {
    const prompt = draftPrompt({ mode: 'write', goal: 'Plan trips', name: 'Nora', personality: 'warm' }, []);
    expect(prompt).toContain('Plan trips');
    expect(prompt).toContain('warm and encouraging');
    expect(prompt).toContain('no other assistants yet');
  });
});
