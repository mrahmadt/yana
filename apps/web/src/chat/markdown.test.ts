import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown } from './markdown';

const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

describe('Markdown directions', () => {
  it('gives a list the direction of its items', () => {
    const html = render(
      '**السعودية واليمن**\n- أعلنت وزارة الطاقة السعودية\n- اعترضت الدفاعات الجوية\n\n1. one\n2. two',
    );
    expect(html).toMatch(/<ul dir="rtl">\s*<li dir="rtl">/);
    expect(html).toMatch(/<ol dir="ltr">\s*<li dir="ltr">/);
  });

  it('keeps the direction of each item in a list of both', () => {
    const html = render('- مرحبا بك هنا\n- Hello there');
    expect(html).toContain('<li dir="rtl">مرحبا بك هنا</li>');
    expect(html).toContain('<li dir="ltr">Hello there</li>');
  });
});
