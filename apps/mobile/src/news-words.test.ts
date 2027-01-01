import { expect, it } from 'vitest';
import ar from '../../web/src/locales/ar.json';
import en from '../../web/src/locales/en.json';
import es from '../../web/src/locales/es.json';
import { captureWords, digits, fill, newsWords, pushWords } from './news-words';

const words = pushWords(en.desktop.news, en.mobile.news);

it('writes a notification from what the server says', () => {
  const news = { kind: 'replied', name: 'Nora', group: null, text: 'Your week is planned.', path: '/s/1/a/2' } as const;
  expect(newsWords(words, news)).toEqual({ title: 'Nora replied', body: 'Your week is planned.' });
  const inGroup = { ...news, kind: 'needs-you', group: 'Family', text: '' } as const;
  expect(newsWords(words, inGroup)).toEqual({ title: 'Nora needs you in Family', body: en.desktop.news.needsYouText });
  expect(newsWords(words, { ...inGroup, name: null, kind: 'waiting' }).title).toBe('Your assistant is waiting for you');
  const reminder = { ...news, kind: 'reminder', text: 'Buy milk' } as const;
  expect(newsWords(words, reminder)).toEqual({ title: 'Reminder from Nora', body: 'Buy milk' });
  expect(words.reminder).toBe('You have a reminder');
  const result = { ...news, kind: 'result', group: 'Family', text: '' } as const;
  expect(newsWords(words, result)).toEqual({ title: 'Result from Nora', body: en.mobile.news.repliedText });
});

it('counts new ideas in the forms of the language', () => {
  const ideas = { kind: 'ideas', name: 'Personal', text: 'Plan the week', path: '/s/1/ideas', count: 3 } as const;
  expect(newsWords(words, { ...ideas, form: 'other' })).toEqual({
    title: '3 new ideas in Personal',
    body: 'Plan the week',
  });
  const arabic = pushWords(ar.desktop.news, ar.mobile.news);
  expect(newsWords(arabic, { ...ideas, form: 'few' }).title).toBe('\u20683\u2069 أفكار جديدة في \u2068Personal\u2069');
  // The server knew another language than the app's.
  expect(newsWords(words, { ...ideas, form: 'few' }).title).toBe('3 new ideas in Personal');
});

it('has its own words for a security notice', () => {
  expect(words.security_notice).toBe('Security update needed: open Yana');
});

it('keeps a value in its own order in an Arabic text', () => {
  const arabic = pushWords(ar.desktop.news, ar.mobile.news);
  const news = { kind: 'waiting', name: 'Nora', group: null, text: '', path: '/s/1/a/2' } as const;
  expect(newsWords(arabic, news).title).toBe('\u2068Nora\u2069 في انتظارك');
  expect(fill(en.mobile.signIn.device, { app: 'Chrome', system: '$& OS' })).toBe('Chrome on $& OS');
});

it('takes the digits of an Arabic keyboard', () => {
  expect(digits('٤٢')).toBe('42');
  expect(digits(' 4a2')).toBe('42');
});

it('names the words of a spoken note apart from the others', () => {
  const words = captureWords(en.mobile.capture);
  expect(words).toMatchObject({ capture_tell: 'Tell Yana', capture_sent: 'Sent to {{name}}' });
  expect(Object.keys(words)).toHaveLength(Object.keys(en.mobile.capture).length);
});

it('names the app in what a person says to Siri, in every language', () => {
  for (const { mobile } of [en, ar, es]) expect(mobile.capture.tell).toContain('Yana');
});
