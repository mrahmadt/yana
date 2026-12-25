import type { Voice } from '@app/contracts';
import { Pause, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { i18n } from '../i18n';
import { Field, Notice } from './ui';

// The two plain descriptions have a text; anything else is the provider's own words about its voice.
const about = (description: string) =>
  description === 'Female' ? i18n.t('voice.female') : description === 'Male' ? i18n.t('voice.male') : description;

// Plays a short sample of `voice` (null: the default one) until it ends or `signal` stops it.
export type HearVoice = (voice: Voice | null, signal: AbortSignal) => Promise<void>;

// A voice to choose from a list, with a sample beside it: Play, and Pause to stop it while it plays.
// `defaultLabel` is the first choice, as null.
export function VoiceSelect({
  label,
  hint,
  voices,
  value,
  defaultLabel,
  loading,
  error,
  onChange,
  onHear,
}: {
  label: string;
  hint?: string;
  voices: Voice[];
  value: string | null;
  defaultLabel: string;
  loading?: boolean;
  error?: string | null;
  onChange: (voice: Voice | null) => void;
  onHear: HearVoice;
}) {
  const { t } = useTranslation();
  const [playing, setPlaying] = useState(false);
  const [hearError, setHearError] = useState<string | null>(null);
  const current = useRef<AbortController | null>(null);

  const stop = () => {
    current.current?.abort();
    current.current = null;
    setPlaying(false);
  };
  // Leaving the page stops the sample.
  useEffect(() => () => current.current?.abort(), []);

  const play = () => {
    const controller = new AbortController();
    current.current = controller;
    setPlaying(true);
    setHearError(null);
    onHear(voices.find((voice) => voice.id === value) ?? null, controller.signal)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setHearError(cause instanceof Error ? cause.message : t('voice.couldNotPlay'));
      })
      .finally(() => {
        if (current.current !== controller) return;
        current.current = null;
        setPlaying(false);
      });
  };

  return (
    <div className="stack-8">
      <Field label={label} hint={hint}>
        {(props) => (
          <div className="voice-select">
            <select
              {...props}
              className="select"
              value={value ?? ''}
              disabled={loading}
              onChange={(event) => {
                stop();
                onChange(voices.find((voice) => voice.id === event.target.value) ?? null);
              }}
            >
              <option value="">{loading ? t('voice.loading') : defaultLabel}</option>
              {voices.map((voice) => (
                <option key={voice.id} value={voice.id}>
                  {voice.description ? `${voice.name} · ${about(voice.description)}` : voice.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="icon-button"
              aria-label={playing ? t('voice.stop') : t('voice.play')}
              title={playing ? t('voice.stop') : t('voice.play')}
              disabled={loading}
              onClick={playing ? stop : play}
            >
              {playing ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
            </button>
          </div>
        )}
      </Field>
      {error && <Notice tone="error">{error}</Notice>}
      {hearError && <Notice tone="error">{hearError}</Notice>}
    </div>
  );
}

// Plays a sound from the server until it ends or `signal` stops it.
export function playSound(sound: { mimeType: string; data: string }, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return resolve();
    const audio = new Audio(`data:${sound.mimeType};base64,${sound.data}`);
    signal.addEventListener('abort', () => {
      audio.pause();
      resolve();
    });
    audio.onended = () => resolve();
    audio.onerror = () => reject(new Error(i18n.t('voice.notPlayed')));
    audio.play().catch(reject);
  });
}
