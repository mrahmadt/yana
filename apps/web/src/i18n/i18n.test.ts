import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { say } from '@app/text';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findServerText } from '../../scripts/check-server-text';
import { findText } from '../../scripts/check-text';
import { translationProblems } from '../../scripts/check-translations';
import { pastedName } from '../chat/paste';
import ar from '../locales/ar.json';
import en from '../locales/en.json';
import es from '../locales/es.json';
import { documentLanguage, i18n, startI18n } from '.';
import { commaList, formatBytes, formatList, formatMoney, formatNumber, formatUsd, withoutMarks } from './format';
import { pickLanguage } from './languages';
import { lineText, saidText } from './said';

const texts = { ar, es };

describe('pickLanguage', () => {
  it('takes the first wanted language that is turned on, by its base code', () => {
    expect(pickLanguage(['en', 'ar'], ['ar-SA', 'en-US'])).toBe('ar');
    expect(pickLanguage(['en', 'es'], ['fr-FR', 'es-MX'])).toBe('es');
  });

  it('falls back to English', () => {
    expect(pickLanguage(['en'], ['ar-SA'])).toBe('en');
    expect(pickLanguage(['en'], [])).toBe('en');
  });
});

describe('the interface text', () => {
  beforeAll(() => startI18n(['fr-FR']));

  it('is English on a device in a language that Yana does not have', () => {
    expect(i18n.language).toBe('en');
    expect(i18n.t('signIn.title')).toBe('Welcome back');
  });

  it('picks the plural form by the count', () => {
    expect(i18n.t('memory.facts', { count: 1 })).toBe('1 fact');
    expect(i18n.t('memory.facts', { count: 3 })).toBe('3 facts');
  });

  it('puts values in without escaping, as React escapes them', () => {
    expect(i18n.t('memory.deleteBody', { name: 'Sara & Co', fact: '<b>' })).toBe(
      'Sara & Co will no longer know: “<b>”. It may still see it in the earlier part of the chat.',
    );
  });

  it('shows a text that a language lacks in English', async () => {
    i18n.addResourceBundle('ar', 'translation', { common: { save: 'حفظ' } });
    await i18n.changeLanguage('ar');
    expect(i18n.t('common.save')).toBe('حفظ');
    expect(i18n.t('common.cancel')).toBe('Cancel');
    await i18n.changeLanguage('en');
  });

  it('is Spanish on a Spanish device', async () => {
    await startI18n(['es-MX', 'en-US']);
    expect(i18n.t('common.save')).toBe('Guardar');
    await i18n.changeLanguage('en');
  });

  it('gives the page the direction of its language', () => {
    expect(documentLanguage('en')).toEqual({ lang: 'en', dir: 'ltr' });
    expect(documentLanguage('ar')).toEqual({ lang: 'ar', dir: 'rtl' });
    expect(documentLanguage('he').dir).toBe('rtl');
  });
});

describe('a sentence that the server wrote', () => {
  const taken = {
    message: 'You already have a place named “Home”. Choose another name.',
    textKey: 'places.nameTaken',
    textValues: { name: 'Home' },
  };
  beforeAll(() => startI18n(['ar-SA']));
  afterAll(() => i18n.changeLanguage('en'));

  it('shows in the language of the interface, with its values', () => {
    expect(saidText(taken)).toBe('لديك مكان باسم «\u2068Home\u2069» بالفعل. اختر اسمًا آخر.');
    expect(saidText({ message: '', textKey: 'places.full', textValues: { count: 50 } })).toContain('50 مكانًا');
  });

  it('puts a sentence of the server inside another one, with one full stop', () => {
    const reason = say('providers.slow', { provider: say('providers.theServer') });
    expect(saidText(say('settings.embeddingFailed', { reason }))).toBe(
      'لم يعمل نموذج embedding: لم يرد الخادم في الوقت المتاح.',
    );
    expect(saidText(say('settings.embeddingFailed', { reason: { message: 'It broke.' } }))).toBe(
      'لم يعمل نموذج embedding: \u2068It broke\u2069.',
    );
  });

  it('shows the line of a tool call, and in English one without a key', () => {
    const call = { id: '1', name: 'web_fetch', offset: 0, status: 'done' as const, summary: 'Read example.com' };
    expect(lineText(call)).toBe('Read example.com');
    expect(lineText({ ...call, summaryKey: 'toolLines.read', summaryValues: { name: 'example.com' } })).toBe(
      'تمت قراءة \u2068example.com\u2069',
    );
  });

  it('leaves out the name of the field, which only the English has', () => {
    expect(saidText({ message: 'name: Enter a name', textKey: 'validation.enterName' })).toBe('أدخل اسمًا');
  });

  it('is the server’s English without a key, or with one that this page does not know', () => {
    expect(saidText({ message: 'Something new' })).toBe('Something new');
    expect(saidText({ message: 'Something new', textKey: 'places.ofTomorrow' })).toBe('Something new');
  });

  it('is what the server sent, word for word, in English', async () => {
    await i18n.changeLanguage('en');
    expect(saidText({ message: 'name: Enter a name', textKey: 'validation.enterName' })).toBe('name: Enter a name');
  });
});

describe('index.html', () => {
  const page = readFileSync(join(import.meta.dirname, '../../index.html'), 'utf8');
  const script = page.match(/<\/div>\s*<!-- "Loading"[^>]*-->\s*<script>([\s\S]*?)<\/script>/)?.[1] ?? '';

  // What the page shows before the app starts, for the language remembered here and the device's.
  const start = (remembered: string | null, languages: string[]) => {
    const text = { textContent: 'Loading' };
    const documentElement = { lang: 'en', dir: 'ltr' };
    const document = { documentElement, querySelector: () => text };
    new Function('localStorage', 'navigator', 'document', script)(
      { getItem: () => remembered },
      { languages },
      document,
    );
    return { ...documentElement, text: text.textContent };
  };

  it('says "Loading" in the language that the app will start in', () => {
    expect(start(null, ['ar-SA', 'en'])).toEqual({ lang: 'ar', dir: 'rtl', text: ar.app.starting });
    expect(start(null, ['fr-FR', 'es-MX'])).toEqual({ lang: 'es', dir: 'ltr', text: es.app.starting });
    expect(start('en', ['ar-SA'])).toEqual({ lang: 'en', dir: 'ltr', text: en.app.starting });
    expect(start('es', ['ar-SA'])).toEqual({ lang: 'es', dir: 'ltr', text: es.app.starting });
    expect(start(null, ['fr-FR'])).toEqual({ lang: 'en', dir: 'ltr', text: en.app.starting });
    expect(page).toContain(`<span class="supporting">${en.app.starting}</span>`);
  });
});

describe('the English file', () => {
  const texts = (value: unknown, path: string): [string, unknown][] =>
    value && typeof value === 'object'
      ? Object.entries(value).flatMap(([key, inner]) => texts(inner, path ? `${path}.${key}` : key))
      : [[path, value]];

  it('holds only texts that are not empty', () => {
    for (const [key, value] of texts(en, '')) {
      expect(typeof value, key).toBe('string');
      expect((value as string).trim(), key).not.toBe('');
    }
  });

  it('gives every plural its one and other forms', () => {
    const keys = new Set(texts(en, '').map(([key]) => key));
    for (const key of keys) {
      const plural = key.match(/^(.*)_(one|other)$/);
      if (plural) {
        expect(keys.has(`${plural[1]}_one`), key).toBe(true);
        expect(keys.has(`${plural[1]}_other`), key).toBe(true);
      }
    }
  });
});

describe('check-translations', () => {
  const english = {
    save: 'Save',
    open: 'Open <page>{{name}}</page>',
    files_one: '{{count}} file',
    files_other: '{{count}} files',
  };
  const spanish = {
    save: 'Guardar',
    open: 'Abrir <page>{{name}}</page>',
    files_one: 'Un archivo',
    files_many: '{{count}} de archivos',
    files_other: '{{count}} archivos',
  };

  it('accepts a full file, whose forms for one number may say it in words', () => {
    expect(translationProblems('es', english, spanish)).toEqual([]);
    const { files_one, files_many, files_other, ...rest } = spanish;
    const arabic = {
      ...rest,
      files_zero: 'لا ملفات',
      files_one: 'ملف واحد',
      files_two: 'ملفان',
      files_few: '{{count}} ملفات',
      files_many: '{{count}} ملفًا',
      files_other: '{{count}} ملف',
    };
    expect(translationProblems('ar', english, arabic)).toEqual([]);
    expect(translationProblems('ar', english, { ...arabic, files_few: 'ملفات' })).toEqual([
      'ar: files_few  lacks {{count}} of the English text',
    ]);
  });

  it('names each missing key, unknown key and missing plural form', () => {
    const { save, files_many, ...rest } = spanish;
    expect(translationProblems('es', english, { ...rest, old: 'Viejo', files_two: 'Dos' })).toEqual([
      'es: save  is missing',
      'es: files_many  plural form "many" is missing',
      'es: old  is not a key of en.json',
      'es: files_two  is not a key of en.json',
    ]);
  });

  it('names values and tags that differ from the English', () => {
    expect(translationProblems('es', english, { ...spanish, open: 'Abrir <page>{{nombre}}' })).toEqual([
      'es: open  lacks {{name}} </page> of the English text',
      'es: open  has {{nombre}}, which the English text lacks',
    ]);
  });
});

describe('check-text', () => {
  const found = (source: string) => findText('x.tsx', source).map((finding) => finding.text);

  it('finds text in JSX, in conditions, in templates and in the props that hold text', () => {
    expect(
      found(`export const A = ({ ok, n }: { ok: boolean; n: number }) => (
        <div title="A title">
          Plain words
          <span>{ok ? 'Done here' : 'Failed there'}</span>
          {ok && 'Saving now'}
          {\`\${n} items\`}
          <input placeholder="Type a name" aria-label={ok ? 'Open it' : 'Close it'} />
        </div>
      );`),
    ).toEqual([
      'A title',
      'Plain words',
      'Done here',
      'Failed there',
      'Saving now',
      '{…} items',
      'Type a name',
      'Open it',
      'Close it',
    ]);
  });

  it('treats the props of our own components that name text as text, not browser settings', () => {
    expect(
      found('export const C = () => <Form submitLabel="Create it" emptyText="Nothing yet" enterKeyHint="send" />;'),
    ).toEqual(['Create it', 'Nothing yet']);
  });

  it('leaves out translations, technical props, names and code', () => {
    expect(
      found(`export const B = ({ t, ok }: { t: (key: string) => string; ok: boolean }) => (
        <div className={ok ? 'row spread' : 'stack'} role="status">
          {t('signIn.title')}
          <img alt="Yana" src="logo.svg" />
          <pre>docker compose up</pre>
          {ok ? 1 : 2}
        </div>
      );`),
    ).toEqual([]);
  });
});

describe('check-server-text', () => {
  const found = (source: string) => findServerText('x.ts', source).map((finding) => finding.text);

  it('finds a sentence in an error, a schema and an answer, also through a constant or a condition', () => {
    expect(
      found(`
        import { NotFoundException } from '@nestjs/common';
        const GONE = 'It is gone';
        throw new NotFoundException(GONE);
        throw new PlaceError(ok ? 'Try it again' : \`No \${name} here\`);
        const name = z.string().min(1, 'Enter a name');
        return { ok: false, message: 'It did not work' };
      `),
    ).toEqual([
      'NotFoundException of @nestjs/common (use the one in errors.ts)',
      'It is gone',
      'Try it again',
      'No {…} here',
      'Enter a name',
      'It did not work',
    ]);
  });

  it('leaves out keys, codes, marked words and errors for the log', () => {
    expect(
      found(`
        throw new NotFoundException('files.gone');
        throw new NotFoundException(untranslated('No such ask'));
        throw new AiError('unsupported');
        throw new Error('The queue has stopped');
        const name = z.string().min(1, problem('validation.enterName')).describe('The name of it');
      `),
    ).toEqual([]);
  });
});

describe('formatBytes', () => {
  beforeAll(() => startI18n(['en']));

  it('writes a size as before, in steps of 1000', () => {
    expect(formatBytes(512)).toBe('512 bytes');
    expect(formatBytes(1500)).toBe('1.5 KB');
    expect(formatBytes(12_000_000)).toBe('12 MB');
    expect(formatBytes(2_500_000_000_000_000)).toBe('2500 TB');
  });
});

describe('values and lists in a sentence', () => {
  // The page's own switch reaches only the languages that are turned on; this one also those that are not.
  const show = async (language: 'ar' | 'es' | 'en') => {
    if (language !== 'en') i18n.addResourceBundle(language, 'translation', { ...texts[language] });
    await i18n.changeLanguage(language);
  };
  beforeAll(() => startI18n(['en']));
  afterAll(() => i18n.changeLanguage('en'));

  it('keeps each value in its own order in Arabic, and writes US dollars as "$19.19"', async () => {
    await show('ar');
    expect(formatBytes(4200)).toBe('\u20684.2 KB\u2069');
    expect(formatNumber(3_186_000, { useGrouping: false })).toBe('\u20683186000\u2069');
    expect(formatUsd('19.19')).toBe('\u2068$19.19\u2069');
    expect(formatMoney(19_190, 'USD')).toBe('\u2068$19.19\u2069');
    expect(commaList(['Nora', 'سارة'])).toBe('\u2068Nora\u2069، \u2068سارة\u2069');
  });

  it.each(['en', 'es'] as const)('adds no invisible marks in %s', async (language) => {
    await show(language);
    expect(formatBytes(4200)).toMatch(/^4[.,]2 KB$/);
    expect(commaList(['Nora', 'سارة'])).toBe('Nora, سارة');
    expect(formatUsd('19.19') + formatList(['a', 'b'])).not.toMatch(/[\u2066-\u2069]/);
  });

  it('takes the marks off a value that is copied', async () => {
    await show('ar');
    expect(withoutMarks(formatBytes(4200))).toBe('4.2 KB');
  });

  it('names a pasted picture without invisible marks', async () => {
    await show('ar');
    expect(pastedName('image/png', new Date('2026-12-25T12:00:00Z'))).not.toMatch(/[\u200E\u200F\u2066-\u2069]/);
  });
});
