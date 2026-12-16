import { describe, expect, it } from 'vitest';
import { findDeviceVoice } from './device-voice';

const voice = (voiceURI: string) => ({ voiceURI, name: voiceURI, lang: 'en-US' }) as SpeechSynthesisVoice;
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
