import type { Dictated } from '@app/contracts';
import { Check, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Button } from '../components/ui';
import { askAi } from '../phone/ai-ask';
import type { VoiceNews, VoiceProblem } from '../phone/bridge';
import { usePhone } from '../phone/bridge';

// How this phone writes down speech: `auto` is the server's model when there is one, else the phone. `language`: for
// the phone's own service; null is the phone's language.
export type VoiceChoice = { way: 'auto' | 'device' | 'model'; language: string | null };

const KEY = 'yana.voiceTyping';
export const voiceChoice = {
  get: (): VoiceChoice => {
    try {
      return { way: 'auto', language: null, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
    } catch {
      return { way: 'auto', language: null };
    }
  },
  set: (choice: VoiceChoice) => localStorage.setItem(KEY, JSON.stringify(choice)),
};

// A recording is at most this long: the phone's own service and the models both take it.
const LONGEST_S = 10 * 60;

// `starting`: until the phone listens, such as while it asks for permission.
type State = 'off' | 'starting' | 'listening' | 'writing';

// Speaking a message in the phone app. Null in a browser and in Yana Desktop. `model`: the server's model, if any.
export function useVoiceTyping(model: string | null, onText: (text: string) => void) {
  const { t } = useTranslation();
  const phone = usePhone();
  const [state, setState] = useState<State>('off');
  const [problem, setProblem] = useState<{ text: string; settings?: boolean } | null>(null);
  // A recording whose words did not come, for Try again.
  const [kept, setKept] = useState<Blob | null>(null);
  // Counts the tries: an answer to one that was cancelled is left out.
  const run = useRef(0);
  // The phone stopped by itself, perhaps before it said that it listens.
  const ended = useRef(false);

  const failed = (cause: VoiceProblem) => {
    setState('off');
    setProblem({ text: t(`chat.voice.${cause}`), settings: cause === 'denied' });
  };

  const got = (text: string) => {
    setState('off');
    if (text) onText(text);
    else setProblem({ text: t('chat.voice.nothing') });
  };

  const write = async (recording: Blob) => {
    const mine = ++run.current;
    setState('writing');
    setProblem(null);
    setKept(null);
    try {
      const { text } = await api<Dictated>('POST', '/api/dictation', recording, {
        'content-type': 'application/octet-stream',
      });
      if (run.current === mine) got(text);
    } catch (cause) {
      if (run.current !== mine) return;
      setState('off');
      setKept(recording);
      setProblem({ text: errorText(cause) });
    }
  };

  const start = async () => {
    if (!phone || state !== 'off') return;
    const mine = ++run.current;
    ended.current = false;
    const choice = voiceChoice.get();
    const way = model && choice.way !== 'device' ? 'model' : 'device';
    // Before anything is recorded for the server's model.
    if (way === 'model' && (await askAi()) === false) return;
    if (run.current !== mine) return;
    setState('starting');
    setProblem(null);
    setKept(null);
    try {
      const answer = await phone.call('voice-start', { way, language: choice.language });
      if (run.current !== mine) return;
      if (answer.problem) failed(answer.problem);
      else if (ended.current) await finish();
      else setState('listening');
    } catch (cause) {
      if (run.current !== mine) return;
      setState('off');
      const old = String(cause).includes('does not know');
      setProblem({ text: t(old ? 'chat.voice.old' : 'chat.voice.failed') });
    }
  };

  const finish = async () => {
    if (!phone) return;
    const mine = ++run.current;
    setState('writing');
    try {
      const answer = await phone.call('voice-finish');
      if (run.current !== mine) return;
      if ('problem' in answer) failed(answer.problem);
      else if ('text' in answer) got(answer.text);
      else await write(await (await fetch(`data:audio/mp4;base64,${answer.audio}`)).blob());
    } catch {
      if (run.current === mine) failed('failed');
    }
  };

  const cancel = useCallback(() => {
    run.current += 1;
    setState('off');
    void phone?.call('voice-cancel').catch(() => {});
  }, [phone]);

  const onEnded = useRef(() => {});
  onEnded.current = () => {
    ended.current = true;
    if (state === 'listening') void finish();
  };
  useEffect(() => {
    const news = ({ detail }: CustomEvent<VoiceNews>) => 'ended' in detail && onEnded.current();
    window.addEventListener('yana-voice', news);
    return () => window.removeEventListener('yana-voice', news);
  }, []);

  // Another chat or page: the phone stops listening.
  const listening = useRef(false);
  listening.current = state === 'starting' || state === 'listening';
  useEffect(() => () => void (listening.current && cancel()), [cancel]);

  if (!phone) return null;
  return {
    state,
    problem,
    start: () => void start(),
    finish: () => void finish(),
    cancel,
    again: kept && (() => void write(kept)),
    // The message went out without it. A recording that can be tried again keeps its problem.
    sent: () => {
      if (!kept) setProblem(null);
    },
    openSettings: () => void phone.call('settings').catch(() => {}),
  };
}

export type VoiceTyping = NonNullable<ReturnType<typeof useVoiceTyping>>;

const BARS = 32;

// In the message box while the phone listens: how loud it is, for how long, and ✕ or ✓.
export function VoiceBar({ voice }: { voice: VoiceTyping }) {
  const { t } = useTranslation();
  const [levels, setLevels] = useState<number[]>(() => Array(BARS).fill(0));
  const [seconds, setSeconds] = useState(0);
  const finish = useRef(voice.finish);
  finish.current = voice.finish;

  const listening = voice.state === 'listening';
  useEffect(() => {
    if (!listening) return;
    const began = Date.now();
    const clock = setInterval(() => {
      const now = Math.floor((Date.now() - began) / 1000);
      setSeconds(now);
      if (now >= LONGEST_S) finish.current();
    }, 500);
    const news = ({ detail }: CustomEvent<VoiceNews>) => {
      if ('level' in detail) setLevels((old) => [...old.slice(1), Math.min(1, Math.max(0, detail.level))]);
    };
    window.addEventListener('yana-voice', news);
    return () => {
      clearInterval(clock);
      window.removeEventListener('yana-voice', news);
    };
  }, [listening]);

  const writing = voice.state === 'writing';
  return (
    <fieldset className="voice-bar" aria-label={t(writing ? 'chat.voice.writing' : 'chat.voice.listening')}>
      <button
        type="button"
        className="icon-button"
        aria-label={t('chat.voice.cancel')}
        title={t('chat.voice.cancel')}
        onClick={voice.cancel}
      >
        <X size={18} aria-hidden="true" />
      </button>
      {writing ? (
        <span className="voice-writing supporting" role="status">
          {t('chat.voice.writing')}
        </span>
      ) : (
        <>
          <span className="voice-levels" aria-hidden="true">
            {levels.map((level, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a bar is its place in the row.
              <i key={index} style={{ blockSize: `${Math.round(12 + level * 88)}%` }} />
            ))}
          </span>
          <span className="supporting voice-time" aria-hidden="true">
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
          </span>
        </>
      )}
      <Button
        variant="primary"
        aria-label={t('chat.voice.finish')}
        title={t('chat.voice.finish')}
        disabled={!listening}
        onClick={voice.finish}
      >
        <Check size={16} aria-hidden="true" />
      </Button>
    </fieldset>
  );
}
