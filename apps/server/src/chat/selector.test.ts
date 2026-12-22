import { describe, expect, it } from 'vitest';
import { chosenIn, selectorRequest } from './selector';

describe('chosenIn', () => {
  const labels = ['Travel', 'Money', 'Travel (2)', 'Rock and Roll'];

  it('reads the members’ names, in order, each once, in any case', () => {
    expect(chosenIn('Money', labels)).toEqual([1]);
    expect(chosenIn('travel, Money', labels)).toEqual([0, 1]);
    expect(chosenIn('Travel (2) and Money, travel (2).\n', labels)).toEqual([2, 1]);
    expect(chosenIn('**Money**', labels)).toEqual([1]);
    expect(chosenIn('- Rock and Roll, Travel', labels)).toEqual([3, 0]);
    expect(chosenIn('["Travel", "Money"]', labels)).toEqual([0, 1]);
    expect(chosenIn('“Money” / (Travel)!', labels)).toEqual([1, 0]);
  });

  it('reads names on lines of their own, and names in another script with its comma', () => {
    expect(chosenIn('Money\nTravel', labels)).toEqual([1, 0]);
    expect(chosenIn('- Money\n- Travel (2)\n', labels)).toEqual([1, 2]);
    expect(chosenIn('مها، سفر', ['سفر', 'مها'])).toEqual([1, 0]);
    expect(chosenIn('\u200fسفر', ['سفر', 'مها'])).toEqual([0]);
  });

  it('takes the last line that is only names, whatever is said around it', () => {
    expect(
      chosenIn('It is only a thank-you, so it goes to the one that answered last: Travel.\n\nTravel', labels),
    ).toEqual([0]);
    expect(chosenIn('Money\n\nMoney knows the budget, and Travel the flights.', labels)).toEqual([1]);
  });

  it('reads no choice in an answer that has no such line', () => {
    expect(chosenIn('', labels)).toEqual([]);
    expect(chosenIn('I would ask Money.', labels)).toEqual([]);
    expect(chosenIn('Money: this is about the budget.', labels)).toEqual([]);
    expect(chosenIn('2', labels)).toEqual([]);
    expect(chosenIn('Money, Chef', labels)).toEqual([]);
    expect(chosenIn('Travelling', labels)).toEqual([]);
    expect(chosenIn('Moneyed and Travel', labels)).toEqual([]);
  });
});

describe('selectorRequest', () => {
  const members = [
    { name: 'Travel', about: 'Plans trips:\nflights and hotels.' },
    { name: 'Money', about: '  ' },
  ];

  it('lists the members with their About, in one line each, and says who answers what is no one’s', () => {
    const first = selectorRequest({
      person: 'Omar',
      members,
      history: [],
      message: 'Hello',
      otherwise: 'Travel',
      answeredLast: false,
    });
    expect(first.system).toContain(
      'between Omar and these assistants:\n- Travel: Plans trips: flights and hotels.\n- Money\n',
    );
    expect(first.system).toContain('such as a greeting or a thank-you, is for Travel.');
    expect(first.system).toContain('Your whole answer is the name of each assistant you choose');
    expect(first.prompt).toBe('The newest message, from Omar:\nHello');
    const later = selectorRequest({
      person: 'Omar',
      members,
      history: [],
      message: 'Hello',
      otherwise: 'Money',
      answeredLast: true,
    });
    expect(later.system).toContain('is for Money, who answered last.');
  });

  it('gives the chat so far in short lines, and the start of a long message', () => {
    const { prompt } = selectorRequest({
      person: 'Omar',
      members,
      history: [
        { who: 'Omar', text: 'Where\nto?' },
        { who: 'Travel', text: 'x'.repeat(400) },
      ],
      message: 'y'.repeat(2500),
      otherwise: 'Travel',
      answeredLast: true,
    });
    expect(prompt).toBe(
      `The conversation so far:\nOmar: Where to?\nTravel: ${'x'.repeat(300)}…\n\nThe newest message, from Omar:\n${'y'.repeat(2000)}…`,
    );
  });
});
