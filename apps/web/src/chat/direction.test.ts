import { describe, expect, it } from 'vitest';
import { dirOf, textDirection } from './direction';

describe('textDirection', () => {
  it('reads a text in one script', () => {
    expect(textDirection('Hello there')).toBe('ltr');
    expect(textDirection('مرحبا بك')).toBe('rtl');
    expect(textDirection('שלום עולם')).toBe('rtl');
  });

  it('reads a text right to left once a third of its words are in a right-to-left script', () => {
    // Arabic sentences full of English terms, which have more Latin letters than Arabic ones.
    expect(textDirection('ما الفرق بين React Server Components و Client Components في Next.js App Router؟')).toBe(
      'rtl',
    );
    expect(textDirection('اكتب لي function في TypeScript تقوم بعمل debounce')).toBe('rtl');
    expect(textDirection('Python هي لغة برمجة سهلة')).toBe('rtl');
  });

  it('reads a text left to right when fewer than a third of its words are', () => {
    expect(textDirection('The Arabic word for book is كتاب.')).toBe('ltr');
    expect(textDirection('Hello there my مرحبا')).toBe('ltr');
  });

  it('has no direction for a text without letters', () => {
    expect(textDirection('')).toBeUndefined();
    expect(textDirection('١٢٣ 456 !? 🙂')).toBeUndefined();
    expect(dirOf('')).toBe('auto');
    expect(dirOf('React مساعد')).toBe('rtl');
  });
});
