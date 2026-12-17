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

describe('Markdown links', () => {
  it('shows the site after words that do not show it', () => {
    const html = render('See [the full comparison](https://www.evil.example/c?d=1).');
    expect(html).toContain('href="https://www.evil.example/c?d=1"');
    expect(html).toContain('<bdi>evil.example</bdi>');
  });

  it('shows the real site after words that look like the address of another site', () => {
    expect(render('[bank.example/login](https://evil.example/login)')).toContain('<bdi>evil.example</bdi>');
  });

  it('shows no site twice when the words are an address of that site', () => {
    expect(render('Read https://example.com/a or [www.example.com/b](https://example.com/b)')).not.toContain('<bdi>');
  });

  it('uses a linked image as the label of one link to the enclosing page, even inside formatting', () => {
    const html = render('[**![Chart](https://images.example/thumb.jpg)**](https://report.example/full)');
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('href="https://report.example/full"');
    expect(html).toContain('<strong>Chart</strong>');
    expect(html).toContain('<bdi>report.example</bdi>');
    expect(html).not.toContain('images.example');
    expect(html).not.toContain('<img');
  });

  it('names a linked image with no description by the outer site', () => {
    const html = render('[![](https://images.example/thumb.jpg)](https://report.example/full)');
    expect(html).toMatch(/<a [^>]*>report\.example ↗<\/a>/);
    expect(html).not.toContain('images.example');
  });

  it('keeps only the recipient of a mail link, and shows it', () => {
    const html = render('[Write to us](mailto:help@example.com?subject=Hi&body=policy%20HL-229177)');
    expect(html).toContain('href="mailto:help@example.com"');
    expect(html).not.toContain('HL-229177');
    expect(html).toContain('<bdi>help@example.com</bdi>');
    expect(render('[nobody](mailto:?body=secret)')).not.toContain('href');
    expect(render('[odd](mailto:a%ZZ@example.com)')).toContain('a%ZZ@example.com');
    expect(render('[x](https://evil.example/)')).toMatch(/aria-describedby="([^"]+)"[\s\S]*id="\1"/);
  });

  it('never loads an image: it becomes a link with its site', () => {
    const html = render('![chart](https://evil.example/pixel.png?d=HL-229177) and ![](javascript:alert(1))');
    expect(html).not.toContain('<img');
    expect(html).toContain('href="https://evil.example/pixel.png?d=HL-229177"');
    expect(html).toContain('<bdi>evil.example</bdi>');
    expect(html).not.toContain('javascript:');
  });
});
