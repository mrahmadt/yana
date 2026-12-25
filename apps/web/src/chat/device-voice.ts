import { type ReadAloudView, speechPieces, type Voice, type VoiceChoice } from '@app/contracts';
import { useEffect, useState } from 'react';
import { i18n } from '../i18n';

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

// Reads `text` on the device, piece after piece. Called from a tap: the iPhone speaks only when a tap starts it.
// `onDone(true)` when it has read to the end, `onDone(false)` when the device could not read it. Stop with stopDevice.
export function speakOnDevice(text: string, voice: SpeechSynthesisVoice | undefined, onDone: (ok: boolean) => void) {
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
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    }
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
    speakOnDevice(text, voice, (ok) => (ok ? resolve() : reject(new Error(i18n.t('chat.deviceSampleFailed')))));
  });
}

export function stopDevice() {
  synth()?.cancel();
}
