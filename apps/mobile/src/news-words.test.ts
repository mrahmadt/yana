import { expect, it } from 'vitest';
import en from '../../web/src/locales/en.json';
import { newsWords, pushWords } from './news-words';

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
});
