import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PickList } from './pick-list';

it('explains each option in its row and marks the chosen one', () => {
  const html = renderToStaticMarkup(
    createElement(PickList<'a' | 'b'>, {
      label: 'Effort',
      picks: [
        { value: 'a', icon: null, title: 'Quick', text: 'Lowest cost' },
        { value: 'b', icon: null, title: 'Balanced' },
      ],
      value: 'b',
      onPick: () => {},
    }),
  );
  expect(html).toContain('<legend class="label">Effort</legend>');
  expect(html).toContain('Lowest cost');
  expect(html.match(/<input[^>]*>/g)?.map((input) => input.includes('checked'))).toEqual([false, true]);
});
