import { describe, expect, it } from 'vitest';
import { findDeviceVoice, languageOf, voiceFor } from './device-voice';

const voice = (voiceURI: string, lang = 'en-US') => ({ voiceURI, name: voiceURI, lang }) as SpeechSynthesisVoice;
const device = (id: string) => ({ provider: 'device', id, name: id });

describe('findDeviceVoice', () => {
  const voices = [voice('Samantha'), voice('Majed'), voice('Daniel')];

  it('takes the assistant’s voice when this device has it', () => {
    expect(findDeviceVoice(voices, device('Majed'), device('Daniel'))?.voiceURI).toBe('Majed');
  });

  it('falls back to the default voice, then to none', () => {
    expect(findDeviceVoice(voices, device('Not here'), device('Daniel'))?.voiceURI).toBe('Daniel');
    expect(findDeviceVoice(voices, device('Not here'), null)).toBeUndefined();
  });

  it('ignores a voice of a server connection', () => {
    expect(findDeviceVoice(voices, { provider: 'google', id: 'Majed', name: 'Majed' }, null)).toBeUndefined();
  });
});

describe('languageOf', () => {
  it('tells Yana’s languages apart', () => {
    expect(languageOf('ذكّرتك بموعد الطبيب غدًا في React Native.')).toBe('ar');
    expect(languageOf('Your week is planned, and the bill for March is paid.')).toBe('en');
    expect(languageOf('El recordatorio está listo para el jueves y la cita es a las tres.')).toBe('es');
  });

  it('does not guess', () => {
    expect(languageOf('OK 👍 15:30')).toBeUndefined();
    expect(languageOf('שלום לך')).toBeUndefined();
  });
});

describe('voiceFor', () => {
  const samantha = voice('Samantha');
  const majed = voice('Majed', 'ar-001');
  const voices = [samantha, majed];
  const arabic = 'موعدك غدًا في الساعة العاشرة.';
  const english = 'Your week is planned.';

  it('reads an Arabic reply with an Arabic voice on a device in English', () => {
    expect(voiceFor(arabic, voices, undefined, ['en-US'])).toEqual({ lang: 'ar-001' });
    expect(voiceFor(arabic, voices, samantha, ['en-US'])).toEqual({ lang: 'ar-001' });
    expect(voiceFor(arabic, [], undefined, ['en-US'])).toEqual({ lang: 'ar' });
  });

  it('keeps the chosen voice for its own language, and when the language is not known', () => {
    expect(voiceFor(arabic, voices, majed, ['en-US'])).toEqual({ voice: majed, lang: 'ar-001' });
    expect(voiceFor('OK 👍', voices, samantha, ['ar'])).toEqual({ voice: samantha, lang: 'en-US' });
  });

  it('leaves a reply in the device’s language to the device', () => {
    expect(voiceFor(english, voices, undefined, ['en-US'])).toEqual({});
    expect(voiceFor(english, voices, majed, ['en-US'])).toEqual({});
  });

  it('keeps a chosen voice of a language that Yana does not have', () => {
    const thomas = voice('Thomas', 'fr-FR');
    expect(voiceFor('Je crois que tu as raison.', voices, thomas, ['en-US'])).toEqual({ voice: thomas, lang: 'fr-FR' });
  });

  it('takes the person’s own accent, then the American one', () => {
    const several = [voice('Karen', 'en-AU'), voice('Daniel', 'en-GB'), samantha];
    expect(voiceFor(english, several, undefined, ['ar', 'en-GB'])).toEqual({ lang: 'en-GB' });
    expect(voiceFor(english, several, undefined, ['ar'])).toEqual({ lang: 'en-US' });
  });
});
