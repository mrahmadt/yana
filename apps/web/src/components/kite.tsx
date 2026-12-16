import { defaultKite, KITE_COLOURS, KITE_SHAPES, KITES } from '@app/contracts';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { Button } from './ui';

const IMAGES = import.meta.glob<string>('../../../../brand/assistants/svg/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
});

const url = (kite: string) => IMAGES[`../../../../brand/assistants/svg/${kite}.svg`] ?? '';

export const SHAPE_NAMES: Record<string, string> = {
  diamond: 'Diamond',
  delta: 'Delta',
  rokkaku: 'Rokkaku',
  sled: 'Sled',
  round: 'Round',
  edo: 'Edo',
};
export const COLOUR_NAMES: Record<string, string> = {
  saffron: 'Saffron',
  red: 'Red',
  meadow: 'Meadow',
  sky: 'Sky',
  rose: 'Rose',
  cloud: 'Cloud',
};

export function kiteName(kite: string | null): string {
  if (!kite) return 'Automatic kite';
  const [shape = '', colour = ''] = kite.split('-');
  return `${SHAPE_NAMES[shape]}, ${COLOUR_NAMES[colour]}`;
}

// An assistant's kite. Without a chosen kite, `id` picks one by the brand book's Default kite rule.
export function Kite({ kite, id, size }: { kite: string | null; id?: string; size: 'small' | 'large' }) {
  const shown = kite ?? (id ? defaultKite(id) : null);
  if (!shown) return null;
  return <img className={`kite ${size}`} src={url(shown)} alt="" />;
}

export function KitePicker({ value, onPick }: { value: string | null; onPick: (kite: string | null) => void }) {
  const [shape, setShape] = useState(value?.split('-')[0] ?? 'diamond');
  const options = KITE_COLOURS.map((colour) => `${shape}-${colour}`).filter((kite) => KITES.includes(kite));
  return (
    <div className="stack">
      <p className="supporting">The kite changes how the assistant looks. It does not change its personality.</p>
      <fieldset className="plain-fieldset row">
        <legend className="visually-hidden">Shape</legend>
        {KITE_SHAPES.map((item) => (
          <button
            key={item}
            type="button"
            className="chip"
            aria-pressed={item === shape}
            onClick={() => setShape(item)}
          >
            {SHAPE_NAMES[item]}
          </button>
        ))}
      </fieldset>
      <fieldset className="plain-fieldset kite-grid">
        <legend className="visually-hidden">Kites in {SHAPE_NAMES[shape]}</legend>
        {options.map((kite) => (
          <button
            key={kite}
            type="button"
            className="kite-option"
            aria-label={kiteName(kite)}
            aria-current={kite === value || undefined}
            onClick={() => onPick(kite)}
          >
            <span className="kite-check">{kite === value && <Check size={14} aria-hidden="true" />}</span>
            <Kite kite={kite} size="large" />
            <span className="supporting">{COLOUR_NAMES[kite.split('-')[1] ?? '']}</span>
          </button>
        ))}
      </fieldset>
      <div>
        <Button onClick={() => onPick(null)}>Use automatic kite</Button>
      </div>
    </div>
  );
}
