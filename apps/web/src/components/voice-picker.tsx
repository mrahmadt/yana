import type { Voice } from '@app/contracts';
import { Check, Play } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { Dialog } from './overlay';
import { Notice } from './ui';

// How many voices the list shows at once; searching finds the rest.
const SHOWN = 100;

// A list of voices to choose from, with a search box and a sample of each. `defaultLabel`: offer Default first, as
// null. `onHear` plays a short sample of a voice (null: the default one).
export function VoicePicker({
  open,
  title,
  voices,
  value,
  defaultLabel,
  loading,
  error,
  onPick,
  onHear,
  onClose,
}: {
  open: boolean;
  title: string;
  voices: Voice[];
  value: string | null;
  defaultLabel?: string;
  loading?: boolean;
  error?: string | null;
  onPick: (voice: Voice | null) => void;
  onHear: (voice: Voice | null) => Promise<void>;
  onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const [hearing, setHearing] = useState<string | null>(null);
  const [hearError, setHearError] = useState<string | null>(null);
  const searchId = useId();
  const found = useMemo(() => {
    const words = search.trim().toLowerCase();
    return words
      ? voices.filter((voice) => `${voice.name} ${voice.description}`.toLowerCase().includes(words))
      : voices;
  }, [voices, search]);

  const hear = async (voice: Voice | null) => {
    const key = voice?.id ?? '';
    setHearing(key);
    setHearError(null);
    try {
      await onHear(voice);
    } catch (cause) {
      setHearError(cause instanceof Error ? cause.message : 'Couldn’t play a sample.');
    } finally {
      setHearing((current) => (current === key ? null : current));
    }
  };

  const row = (voice: Voice | null, name: string, description: string) => {
    const id = voice?.id ?? null;
    const chosen = id === value;
    return (
      <li key={id ?? 'default'} className="voice-row">
        <button type="button" className="pick-option" aria-current={chosen || undefined} onClick={() => onPick(voice)}>
          <span className="pick-check">{chosen && <Check size={16} aria-hidden="true" />}</span>
          <span className="stack-8">
            <span className="label">{name}</span>
            {description && <span className="supporting">{description}</span>}
          </span>
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={`Hear ${name}`}
          title={`Hear ${name}`}
          aria-busy={hearing === (id ?? '') || undefined}
          disabled={hearing !== null}
          onClick={() => void hear(voice)}
        >
          <Play size={16} aria-hidden="true" />
        </button>
      </li>
    );
  };

  return (
    <Dialog open={open} title={title} onClose={onClose}>
      <div className="stack">
        {voices.length > 0 && (
          <div className="stack-8">
            <label className="label" htmlFor={searchId}>
              Find a voice
            </label>
            <input
              id={searchId}
              className="input"
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
        )}
        {loading && <p className="supporting">Loading voices…</p>}
        {error && <Notice tone="error">{error}</Notice>}
        {hearError && <Notice tone="error">{hearError}</Notice>}
        <ul className="voice-list">
          {defaultLabel !== undefined && !search.trim() && row(null, defaultLabel, '')}
          {found.slice(0, SHOWN).map((voice) => row(voice, voice.name, voice.description))}
        </ul>
        {found.length > SHOWN && (
          <p className="supporting">
            Showing {SHOWN} of {found.length.toLocaleString()} voices. Search to find others.
          </p>
        )}
        {!loading && voices.length > 0 && found.length === 0 && <p className="supporting">No voice matches.</p>}
      </div>
    </Dialog>
  );
}
