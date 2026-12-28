import {
  AudioQuality,
  IOSOutputFormat,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from 'expo-audio';
import { File } from 'expo-file-system';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import {
  type ExpoSpeechRecognitionErrorCode,
  ExpoSpeechRecognitionModule as Speech,
  useSpeechRecognitionEvent,
} from 'expo-speech-recognition';
import { useCallback, useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { phoneLanguages } from './language';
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
// The screen stays on while the phone listens: locked, it would stop.
const AWAKE = 'dictation';
// The service's last words come a moment after it is told to stop.
const LAST_WORDS_MS = 5000;

const QUIET: ExpoSpeechRecognitionErrorCode[] = ['aborted', 'no-speech', 'speech-timeout', 'interrupted'];

const phoneLanguage = () => phoneLanguages()[0] ?? 'en-US';

// Android's service names only the languages it can have on the phone. Google's also knows these, online.
const ONLINE =
  'ar-AE ar-EG ar-SA bg-BG bn-BD ca-ES cs-CZ da-DK el-GR fa-IR fi-FI fil-PH he-IL hr-HR hu-HU id-ID ms-MY nb-NO nl-NL pl-PL pt-PT ro-RO ru-RU sk-SK sr-RS sv-SE sw-KE ta-IN th-TH tr-TR uk-UA ur-PK vi-VN'.split(
    ' ',
  );

const named = async () =>
  (await Speech.getSupportedLocales({}).catch(() => null))?.locales.map((tag) => tag.replace(/_/g, '-')) ?? [];

export async function speechLanguages() {
  const languages = await named();
  return {
    languages: [...new Set([...languages, ...(Platform.OS === 'android' ? ONLINE : [])])],
    // Only from what the service names: a phone in ar-KW is asked for as it is, not as another region of the list.
    own: speechLanguage(phoneLanguage(), languages),
  };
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
  // Counts starts and cancels: a start that waits for permission stops when another came after it.
  const run = useRef(0);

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

  // Sound plays through the loudspeaker again, at its usual loudness.
  const quiet = useCallback(async () => {
    void deactivateKeepAwake(AWAKE).catch(() => {});
    // The words matter more than the sound.
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
  }, []);

  const stopRecording = useCallback(async () => {
    clearInterval(meter.current);
    // Also when the system paused it, in the background: only a stopped recording is a whole file.
    await recorder.stop();
    await quiet();
  }, [recorder, quiet]);

  const cancel = useCallback(async () => {
    run.current += 1;
    const was = way.current;
    way.current = null;
    if (was === 'device') {
      Speech.abort();
      await quiet();
    }
    if (was !== 'model') return;
    await stopRecording();
    if (recorder.uri) new File(recorder.uri).delete();
  }, [recorder, stopRecording, quiet]);

  // Dictation is for the open app only: what was said until then counts.
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'background' && way.current) tell({ ended: true });
    });
    return () => listener.remove();
  }, [tell]);

  const start = async ({ way: wanted, language }: Start): Promise<{ problem: Problem | null }> => {
    await cancel();
    const mine = run.current;
    const cancelled = () => run.current !== mine;
    if (wanted === 'model') {
      if (!(await requestRecordingPermissionsAsync()).granted) return { problem: 'denied' };
      // "Tell Yana" (plugins/capture, from iOS 18) always uses the phone's own speech service, and iOS asks for that only
      // in the open app. A refusal does not matter here.
      if (Platform.OS === 'ios' && Number.parseInt(Platform.Version, 10) >= 18)
        await Speech.requestSpeechRecognizerPermissionsAsync().catch(() => {});
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      if (cancelled()) return { problem: null };
      await recorder.prepareToRecordAsync();
      way.current = wanted;
      if (cancelled()) {
        await cancel();
        return { problem: null };
      }
      recorder.record();
      meter.current = setInterval(() => tell({ level: ((recorder.getStatus().metering ?? -50) + 50) / 50 }), LEVEL_MS);
    } else {
      if (!(await Speech.requestPermissionsAsync()).granted) return { problem: 'denied' };
      if (!Speech.isRecognitionAvailable()) return { problem: 'unavailable' };
      const lang = language ?? speechLanguage(phoneLanguage(), await named());
      if (cancelled()) return { problem: null };
      way.current = wanted;
      heard.current = nothing;
      problem.current = null;
      ended.current = false;
      Speech.start({
        lang,
        interimResults: true,
        // Android 12 and older stop at the first silence.
        continuous: Platform.OS === 'ios' || Number(Platform.Version) >= 33,
        addsPunctuation: true,
        volumeChangeEventOptions: { enabled: true, intervalMillis: LEVEL_MS },
      });
    }
    void activateKeepAwakeAsync(AWAKE).catch(() => {});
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
    await quiet();
    const text = wordsOf(heard.current);
    return !text && problem.current ? { problem: problem.current } : { text };
  };

  return { start, finish, cancel };
}
