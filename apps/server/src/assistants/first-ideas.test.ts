import { describe, expect, it } from 'vitest';
import { parseIdeas } from './first-ideas';

const idea = (n: number, text = `Do ${n}.`) => ({ title: `Task ${n}`, hint: `Hint ${n}`, text });

describe('parseIdeas', () => {
  it('reads three ideas, also inside a code fence, and leaves room after a colon', () => {
    const answer = `\`\`\`json\n${JSON.stringify({
      ideas: [idea(1, 'Compare flights for this trip: '), idea(2), idea(3), idea(4)],
    })}\n\`\`\``;
    expect(parseIdeas(answer)).toEqual([idea(1, 'Compare flights for this trip: '), idea(2), idea(3)]);
  });

  it('ends a text at a gap that the model left, and leaves whole sentences as they are', () => {
    const texts = ['Plan a trip to: . For this many days: .', 'Quiz me on', 'ما الذي ينقصنا؟'];
    const answer = JSON.stringify({ ideas: texts.map((text, n) => idea(n, text)) });
    expect(parseIdeas(answer)?.map(({ text }) => text)).toEqual(['Plan a trip to: ', 'Quiz me on ', 'ما الذي ينقصنا؟']);
  });

  it('refuses an answer without enough ideas or JSON', () => {
    expect(parseIdeas('I cannot help with that.')).toBeNull();
    expect(parseIdeas(JSON.stringify({ ideas: [idea(1), idea(2), idea(3, ' ')] }))).toBeNull();
  });
});
