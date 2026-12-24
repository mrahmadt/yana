import {
  AudioQuality,
  IOSOutputFormat,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from 'expo-audio';
import { File } from 'expo-file-system';
import {
  type ExpoSpeechRecognitionErrorCode,
  ExpoSpeechRecognitionModule as Speech,
  useSpeechRecognitionEvent,
} from 'expo-speech-recognition';
import { useCallback, useEffect, useRef } from 'react';
import { AppState, Platform, Settings } from 'react-native';
import { hear, nothing, speechLanguage, wordsOf } from './speech-words';

// Typed for the page in apps/web/src/phone/bridge.ts.
type Start = { way: 'device' | 'model'; language: string | null };
type Problem = 'denied' | 'unavailable' | 'failed';
type News = { level: number } | { ended: true };

// Speech needs little: about 2.5 MB for ten minutes.
const RECORDING = {
  extension: '.m4a',
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 32000,
  isMeteringEnabled: true,
  android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
  ios: { outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.HIGH },
  web: {},
} as const;
const LEVEL_MS = 100;
// The service's last words come a moment after it is told to stop.
const LAST_WORDS_MS = 5000;

const QUIET: ExpoSpeechRecognitionErrorCode[] = ['aborted', 'no-speech', 'speech-timeout', 'interrupted'];

// The phone's first language. Intl would say the app's, and the app itself is in English.
const phoneLanguage = () =>
  (Platform.OS === 'ios' && (Settings.get('AppleLanguages') as string[] | undefined)?.[0]) ||
  Intl.DateTimeFormat().resolvedOptions().locale;

const offered = async () =>
  (await Speech.getSupportedLocales({}).catch(() => null))?.locales.map((tag) => tag.replace(/_/g, '-')) ?? [];

export async function speechLanguages() {
  const languages = await offered();
  return { languages, own: speechLanguage(phoneLanguage(), languages) };
}

// Voice typing: the phone's own speech service gives words; for the server's model the app gives the recording.
// `tell`: how loud it is, and that the phone stopped listening by itself.
export function useDictation(tell: (news: News) => void) {
  const recorder = useAudioRecorder(RECORDING);
  const way = useRef<Start['way'] | null>(null);
  const heard = useRef(nothing);
  const problem = useRef<Problem | null>(null);
  const ended = useRef(true);
  const onEnd = useRef<(() => void) | null>(null);
  const meter = useRef<ReturnType<typeof setInterval>>(undefined);

  useSpeechRecognitionEvent('result', ({ results, isFinal }) => {
    if (way.current === 'device') heard.current = hear(heard.current, results[0]?.transcript ?? '', isFinal);
  });
  useSpeechRecognitionEvent('volumechange', ({ value }) => tell({ level: (value + 2) / 12 }));
  useSpeechRecognitionEvent('error', ({ error }) => {
    if (!QUIET.includes(error)) problem.current = error === 'not-allowed' ? 'denied' : 'failed';
  });
  useSpeechRecognitionEvent('end', () => {
    ended.current = true;
    if (onEnd.current) onEnd.current();
    else if (way.current === 'device') tell({ ended: true });
  });

  const stopRecording = useCallback(async () => {
    clearInterval(meter.current);
    if (recorder.getStatus().isRecording) await recorder.stop();
    // Sound plays through the loudspeaker again.
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
  }, [recorder]);

  const cancel = useCallback(async () => {
    const was = way.current;
    way.current = null;
    if (was === 'device') Speech.abort();
    if (was !== 'model') return;
    await stopRecording();
    if (recorder.uri) new File(recorder.uri).delete();
  }, [recorder, stopRecording]);

  // The phone gives no sound to an app in the background: what was said until then counts.
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'background' && way.current) tell({ ended: true });
    });
    return () => listener.remove();
  }, [tell]);

  const start = async ({ way: wanted, language }: Start): Promise<{ problem: Problem | null }> => {
    await cancel();
    if (wanted === 'model') {
      if (!(await requestRecordingPermissionsAsync()).granted) return { problem: 'denied' };
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      meter.current = setInterval(() => tell({ level: ((recorder.getStatus().metering ?? -50) + 50) / 50 }), LEVEL_MS);
    } else {
      if (!(await Speech.requestPermissionsAsync()).granted) return { problem: 'denied' };
      if (!Speech.isRecognitionAvailable()) return { problem: 'unavailable' };
      heard.current = nothing;
      problem.current = null;
      ended.current = false;
      Speech.start({
        lang: language ?? speechLanguage(phoneLanguage(), await offered()),
        interimResults: true,
        // Android 12 and older stop at the first silence.
        continuous: Platform.OS === 'ios' || Number(Platform.Version) >= 33,
        addsPunctuation: true,
        volumeChangeEventOptions: { enabled: true, intervalMillis: LEVEL_MS },
      });
    }
    way.current = wanted;
    return { problem: null };
  };

  const finish = async (): Promise<{ text: string } | { audio: string } | { problem: Problem }> => {
    const was = way.current;
    if (was === 'model') {
      way.current = null;
      await stopRecording();
      if (!recorder.uri) return { problem: 'failed' };
      const file = new File(recorder.uri);
      const audio = await file.base64();
      file.delete();
      return { audio };
    }
    if (was !== 'device') return { problem: 'failed' };
    if (!ended.current) {
      const end = new Promise<void>((resolve) => {
        onEnd.current = resolve;
        setTimeout(resolve, LAST_WORDS_MS);
      });
      Speech.stop();
      await end;
      onEnd.current = null;
    }
    way.current = null;
    const text = wordsOf(heard.current);
    return !text && problem.current ? { problem: problem.current } : { text };
  };

  return { start, finish, cancel };
}
