import { describe, expect, it } from 'vitest';
import { settleTail } from './stream-tail';

describe('settleTail', () => {
  it('leaves finished text as it is', () => {
    expect(settleTail('A **plain** answer with `code`.')).toBe('A **plain** answer with `code`.');
  });

  it('closes strong, strikethrough and inline code that are still open', () => {
    expect(settleTail('This is **important')).toBe('This is **important**');
    expect(settleTail('It was ~~cheap')).toBe('It was ~~cheap~~');
    expect(settleTail('Run `rsync -a')).toBe('Run `rsync -a`');
  });

  it('closes the inner mark first', () => {
    expect(settleTail('**Use `rsync')).toBe('**Use `rsync`**');
    expect(settleTail('`a **b')).toBe('`a **b**`');
  });

  it('counts pairs only in the piece after the last blank line', () => {
    expect(settleTail('An odd ` alone.\n\nThen **bold')).toBe('An odd ` alone.\n\nThen **bold**');
  });

  it('holds back a table until the line under its header is whole', () => {
    expect(settleTail('Compare:\n\n| Gym | Price |')).toBe('Compare:');
    expect(settleTail('Compare:\n\n| Gym | Price |\n| --- | --')).toBe('Compare:');
    expect(settleTail('Compare:\n\n| Gym | Price |\n| --- | --- |\n')).toBe(
      'Compare:\n\n| Gym | Price |\n| --- | --- |\n',
    );
    expect(settleTail('Compare:\n\n| Gym | Price |\n| --- | --- |\n| FitBox | €29')).toBe(
      'Compare:\n\n| Gym | Price |\n| --- | --- |\n| FitBox | €29',
    );
  });

  it('settles the piece before a held-back table, with nothing left hanging', () => {
    expect(settleTail('**FitBox is cheaper, but\n\n| Gym | Monthly |\n| --- | --')).toBe('**FitBox is cheaper, but**');
  });

  it('puts the closing marks before a line end, not after it', () => {
    expect(settleTail('This is **important\n')).toBe('This is **important**\n');
  });

  it('touches nothing inside an open fence of code', () => {
    expect(settleTail('```bash\necho "**not bold')).toBe('```bash\necho "**not bold');
    expect(settleTail('```\nx\n```\n\nAfter **bold')).toBe('```\nx\n```\n\nAfter **bold**');
  });

  it('does not mistake double backticks for an open pair', () => {
    expect(settleTail('Write ``code with ` inside``.')).toBe('Write ``code with ` inside``.');
  });
});
