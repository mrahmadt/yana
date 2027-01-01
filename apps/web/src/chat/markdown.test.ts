import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown, PictureAddresses } from './markdown';

const render = (text: string, pictures: ReadonlySet<string> = new Set()) =>
  renderToStaticMarkup(
    createElement(PictureAddresses.Provider, { value: pictures }, createElement(Markdown, { text })),
  );

describe('Markdown directions', () => {
  it('gives a list the direction of its items', () => {
    const html = render(
      '**السعودية واليمن**\n- أعلنت وزارة الطاقة السعودية\n- اعترضت الدفاعات الجوية\n\n1. one\n2. two',
    );
    expect(html).toMatch(/<ul dir="rtl">\s*<li dir="rtl">/);
    expect(html).toMatch(/<ol dir="ltr">\s*<li dir="ltr">/);
  });

  it('gives a paragraph of a picture alone the direction of its description', () => {
    const html = render('مرحبا بك هنا في الدليل\n\n![A plate of kabsa](https://food.example/a.jpg)\n\nوهذا هو الطبق');
    expect(html).toMatch(/<p dir="ltr"><a /);
  });

  it('keeps the direction of each item in a list of both', () => {
    const html = render('- مرحبا بك هنا\n- Hello there');
    expect(html).toContain('<li dir="rtl">مرحبا بك هنا</li>');
    expect(html).toContain('<li dir="ltr">Hello there</li>');
  });
});

describe('Markdown phone numbers', () => {
  it('keeps a phone number left to right beside a name', () => {
    for (const number of ['+966500000000', '+966 50 000 0000', '+1 (555) 010-0000'])
      for (const name of ['سارة', '**Sara**'])
        expect(render(`1. ${name} (${number}), 2`)).toContain(` (<bdi dir="ltr">${number}</bdi>), 2`);
  });

  it('leaves other numbers and code as they are', () => {
    const text = 'On 2026-12-30: 2 + 3, a+1234567, +5 to +10, 0500000000, 1,234,567 and `+966500000000`';
    expect(render(text)).not.toContain('<bdi');
  });
});

describe('Markdown links', () => {
  it('shows the site of ordinary words only on hover', () => {
    const html = render('See [the full comparison](https://www.evil.example/c?d=1).');
    expect(html).toContain('href="https://www.evil.example/c?d=1"');
    expect(html).toContain('title="evil.example"');
    expect(html).not.toContain('<bdi>');
    for (const words of ['Next.js', 'README.md', 'report.pdf', 'Dr. Smith'])
      expect(render(`[${words}](https://site.example/)`)).not.toContain('<bdi>');
  });

  it('shows the real site after words that look like the address of another site', () => {
    for (const words of [
      'bank.com/login',
      'www.bank.example',
      'https://bank.example/login',
      'bank.co.uk',
      'me@bank.com',
    ])
      expect(render(`[${words}](https://evil.example/login)`)).toContain('<bdi>evil.example</bdi>');
  });

  it('shows no site twice when the words are an address of that site', () => {
    expect(render('Read https://example.com/a or [www.example.com/b](https://example.com/b)')).not.toContain('<bdi>');
  });

  it('uses a linked image as the label of one link to the enclosing page, even inside formatting', () => {
    const html = render('[**![Chart](https://images.example/thumb.jpg)**](https://report.example/full)');
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('href="https://report.example/full"');
    expect(html).toContain('<strong>Chart</strong>');
    expect(html).toContain('title="report.example"');
    expect(html).not.toContain('images.example');
    expect(html).not.toContain('<img');
  });

  it('names a linked image with no description by the outer site', () => {
    const html = render('[![](https://images.example/thumb.jpg)](https://report.example/full)');
    expect(html).toMatch(/<a [^>]*>report\.example<\/a>/);
    expect(html).not.toContain('images.example');
  });

  it('keeps only the recipient of a mail link', () => {
    const html = render('[Write to us](mailto:help@example.com?subject=Hi&body=policy%20HL-229177)');
    expect(html).toContain('href="mailto:help@example.com"');
    expect(html).not.toContain('HL-229177');
    expect(html).toContain('title="help@example.com"');
    expect(render('[nobody](mailto:?body=secret)')).not.toContain('href');
    expect(render('[odd](mailto:a%ZZ@example.com)')).toContain('a%ZZ@example.com');
    expect(render('[bank.com](https://evil.example/)')).toMatch(/aria-describedby="([^"]+)"[\s\S]*id="\1"/);
  });

  it('never loads an image that is not allowed: it becomes a link', () => {
    const html = render('![chart](https://evil.example/pixel.png?d=HL-229177) and ![](javascript:alert(1))');
    expect(html).not.toContain('<img');
    expect(html).toContain('href="https://evil.example/pixel.png?d=HL-229177"');
    expect(html).not.toContain('javascript:');
  });

  it('shows a picture whose address a page read of the chat found, as it is, and only that one', () => {
    const plate = 'https://cdn.example/فطور/plate%20(1).jpg?w=800&h=600';
    const allowed = new Set([new URL(plate).href, 'https://food.example/share.jpg']);
    const html = render(`![A plate](<${new URL(plate).href}>)\n\n![](https://food.example/share.jpg)`, allowed);
    const images = html.match(/<img [^>]*>/g) ?? [];
    expect(images).toHaveLength(2);
    expect(images[0]).toContain(`src="${new URL(plate).href.replace('&', '&amp;')}"`);
    expect(images[0]).toContain('alt="A plate"');
    for (const image of images) {
      expect(image).toContain('loading="lazy"');
      expect(image).toMatch(/referrerpolicy="no-referrer"/i);
    }
  });

  it('shows a picture whose address holds characters that Markdown encodes, as the page reader keeps it', () => {
    const kept = 'https://food.example/p.jpg?size%5Bwidth%5D=800&t=crop%7Cscale';
    expect(render(`![](<${kept}>)`, new Set([kept]))).toContain('<img');
  });

  it('keeps an address that differs in any way as a link', () => {
    const allowed = new Set(['https://food.example/share.jpg']);
    for (const changed of [
      'https://food.example/share.jpgx',
      'https://food.example/share.jpg?d=HL-229177',
      'https://food.example/share.jpg#HL-229177',
      'https://evil.example/share.jpg',
      'http://food.example/share.jpg',
      'https://FOOD.example/share.jpg',
      'https://food.example:443/share.jpg',
      'https://food.example/./share.jpg',
    ]) {
      const html = render(`![x](${changed})`, allowed);
      expect(html, changed).not.toContain('<img');
      expect(html, changed).toContain('<a ');
    }
  });
});
