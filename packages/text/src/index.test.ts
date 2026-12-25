import { describe, expect, it } from 'vitest';
import { problem, saidOf, say, text } from '.';

describe('the texts that the server writes', () => {
  it('writes the English and keeps the key and the values beside it', () => {
    expect(say('spaces.gone')).toEqual({ message: 'This space no longer exists', textKey: 'spaces.gone' });
    expect(say('places.nameTaken', { name: 'Home' })).toEqual({
      message: 'You already have a place named “Home”. Choose another name.',
      textKey: 'places.nameTaken',
      textValues: { name: 'Home' },
    });
  });

  it('takes a sentence as a value of another one', () => {
    const reason = say('computers.unreachable');
    expect(say('toolLines.commandNotRun', { command: 'ls', reason })).toEqual({
      message: '`ls` did not run: The computer service does not answer',
      textKey: 'toolLines.commandNotRun',
      textValues: { command: 'ls', reason },
    });
  });

  it('picks the plural form by count', () => {
    expect(text('places.full', { count: 1 })).toBe('You can save up to 1 place. Delete one first.');
    expect(text('places.full', { count: 50 })).toBe('You can save up to 50 places. Delete one first.');
  });

  it('finds the key of a schema’s message again', () => {
    expect(saidOf(problem('validation.enterName'))).toEqual(say('validation.enterName'));
    expect(saidOf('Expected string')).toEqual({ message: 'Expected string' });
  });
});
