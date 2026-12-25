import {
  LANGUAGE_CODES,
  type Language,
  type ReadAloudView,
  speechPieces,
  type Voice,
  type VoiceChoice,
} from '@app/contracts';
import { useEffect, useState } from 'react';
import { i18n } from '../i18n';
import { textDirection } from './direction';

// How much the device reads at once: some browsers stop a long text early, so a reply is read sentence by sentence.
const PIECE = 250;

const synth = () => (typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null);

// Whether replies can be read aloud here. Android's web view, and so the Yana app there, has no voice of its own.
export const canReadAloud = ({ mode }: ReadAloudView) => mode === 'server' || (mode === 'device' && synth() !== null);

// The device's voices. The list is often empty at first and fills a moment later.
export function useDeviceVoices(enabled = true): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => (enabled ? (synth()?.getVoices() ?? []) : []));
  useEffect(() => {
    const speech = synth();
    if (!enabled || !speech) return;
    const load = () => setVoices(speech.getVoices());
    load();
    speech.addEventListener('voiceschanged', load);
    return () => speech.removeEventListener('voiceschanged', load);
  }, [enabled]);
  return voices;
}

export const asVoice = (voice: SpeechSynthesisVoice): Voice => ({
  id: voice.voiceURI,
  name: voice.name,
  description: '',
});

export const asChoice = (voice: Voice): VoiceChoice => ({ provider: 'device', id: voice.id, name: voice.name });

// The first of `choices` that this device has.
export function findDeviceVoice(
  voices: SpeechSynthesisVoice[],
  ...choices: (VoiceChoice | null | undefined)[]
): SpeechSynthesisVoice | undefined {
  for (const choice of choices) {
    if (choice?.provider !== 'device') continue;
    const found = voices.find((voice) => voice.voiceURI === choice.id);
    if (found) return found;
  }
  return undefined;
}

// Words that are common in one of the two languages and not used in the other.
const COMMON = {
  en: new Set('the and is are was to of you your it that this for with have be on not will can'.split(' ')),
  es: new Set('el los las y es una por para con del que tu su está más pero como lo se'.split(' ')),
};

// Which of Yana's languages a reply is written in; undefined when its words do not tell.
export function languageOf(text: string): Language | undefined {
  if (textDirection(text) === 'rtl') return /\p{Script=Arabic}/u.test(text) ? 'ar' : undefined;
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const count = (language: 'en' | 'es') => words.filter((word) => COMMON[language].has(word)).length;
  const [en, es] = [count('en'), count('es')];
  return en === es ? undefined : en > es ? 'en' : 'es';
}

const languagePart = (tag: string) => tag.split(/[-_]/)[0] ?? '';

// How the device reads a reply: in the chosen voice, unless it speaks another of Yana's languages than the reply is in;
// else in a voice for the reply's language, which `lang` asks for. Neither: the device's usual voice, which speaks the
// first of `own`, the device's languages.
export function voiceFor(
  text: string,
  voices: SpeechSynthesisVoice[],
  chosen: SpeechSynthesisVoice | undefined,
  own: readonly string[] = navigator.languages,
): { voice?: SpeechSynthesisVoice; lang?: string } {
  const language = languageOf(text);
  if (chosen) {
    const speaks = languagePart(chosen.lang);
    if (!language || speaks === language || !LANGUAGE_CODES.some((code) => code === speaks))
      return { voice: chosen, lang: chosen.lang };
  }
  if (!language || language === languagePart(own[0] ?? '')) return {};
  const tags = voices.map((voice) => voice.lang).filter((tag) => languagePart(tag) === language);
  // The person's own accent, then the American one: the first in a device's list is often the Australian one.
  return { lang: tags.find((tag) => own.includes(tag)) ?? tags.find((tag) => tag === 'en-US') ?? tags[0] ?? language };
}

// Reads `text` on the device, piece after piece. Called from a tap: the iPhone speaks only when a tap starts it.
// `onDone(true)` when it has read to the end, `onDone(false)` when the device could not read it. Stop with stopDevice.
export function speakOnDevice(
  text: string,
  { voice, lang }: { voice?: SpeechSynthesisVoice; lang?: string },
  onDone: (ok: boolean) => void,
) {
  const speech = synth();
  if (!speech) {
    onDone(false);
    return;
  }
  speech.cancel();
  const pieces = speechPieces(text, PIECE);
  if (pieces.length === 0) {
    onDone(true);
    return;
  }
  pieces.forEach((piece, index) => {
    const utterance = new SpeechSynthesisUtterance(piece);
    if (voice) utterance.voice = voice;
    if (lang) utterance.lang = lang;
    if (index === pieces.length - 1) utterance.onend = () => onDone(true);
    // A stop or a new reading cancels it: that is not a failure.
    utterance.onerror = (event) => {
      if (event.error !== 'canceled' && event.error !== 'interrupted') onDone(false);
    };
    speech.speak(utterance);
  });
}

// A short sample on the device, until it ends or `signal` stops it.
export function speakSample(text: string, voice: SpeechSynthesisVoice | undefined, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => {
      stopDevice();
      resolve();
    });
    speakOnDevice(text, { voice, lang: voice?.lang }, (ok) =>
      ok ? resolve() : reject(new Error(i18n.t('chat.deviceSampleFailed'))),
    );
  });
}

export function stopDevice() {
  synth()?.cancel();
}
