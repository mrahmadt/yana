import { type AssistantView, defaultKite, KITE_COLOURS, KITE_SHAPES, KITES, stateOf } from '@app/contracts';
import { Check } from 'lucide-react';
import { useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import outlineUrl from '../../../../brand/motion/working-outline.svg?url';
import outlineStillUrl from '../../../../brand/motion/working-outline-still.svg?url';
import { MOTION, type MotionState, motionSvg, OUTLINE, TILE_CORNER } from '../../../../brand/src/motion.mjs';
import { i18n } from '../i18n';
import { commaList, formatNumber } from '../i18n/format';
import type en from '../locales/en.json';
import { Button } from './ui';

type KiteShape = keyof typeof en.kite.shapes;
type KiteColour = keyof typeof en.kite.colours;

const IMAGES = import.meta.glob<string>('../../../../brand/assistants/svg/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
});

// The address of a kite's picture.
const kiteUrl = (kite: string) => IMAGES[`../../../../brand/assistants/svg/${kite}.svg`] ?? '';

const SMALL_IMAGES = import.meta.glob<string>('../../../../brand/assistants/svg-small/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
});

// The same without its tail, for a picture under 48 px.
export const smallKiteUrl = (kite: string) => SMALL_IMAGES[`../../../../brand/assistants/svg-small/${kite}.svg`] ?? '';

// The names of the kites' shapes and colours, in the interface's language.
const shapeName = (shape: string) => i18n.t(`kite.shapes.${shape as KiteShape}`);
const colourName = (colour: string) => i18n.t(`kite.colours.${colour as KiteColour}`);

export function kiteName(kite: string): string {
  const [shape = '', colour = ''] = kite.split('-');
  return i18n.t('kite.name', { shape: shapeName(shape), colour: colourName(colour) });
}

// An assistant's kite. Without a chosen kite, `id` picks one by the brand book's Default kite rule.
export function Kite({ kite, id, size }: { kite: string | null; id?: string; size: 'small' | 'large' }) {
  const shown = kite ?? (id ? defaultKite(id) : null);
  if (!shown) return null;
  return <img className={`kite ${size}`} src={size === 'small' ? smallKiteUrl(shown) : kiteUrl(shown)} alt="" />;
}

// Whether the person asked their system for less motion: then every state shows as its still.
const lessMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)');
const useLessMotion = () =>
  useSyncExternalStore(
    (changed) => {
      const query = lessMotion();
      query.addEventListener('change', changed);
      return () => query.removeEventListener('change', changed);
    },
    () => lessMotion().matches,
    () => false,
  );

// The assistants whose reply has just finished while a page watched: their kite plays Done once.
const done = new Map<string, ReturnType<typeof setTimeout>>();
const doneListeners = new Set<() => void>();
const tellDone = () => {
  for (const listener of doneListeners) listener();
};
export function playDone(assistantId: string) {
  clearTimeout(done.get(assistantId));
  done.set(
    assistantId,
    setTimeout(() => {
      done.delete(assistantId);
      tellDone();
    }, MOTION.done.durationMs),
  );
  tellDone();
}
const useDone = (assistantId: string) =>
  useSyncExternalStore(
    (changed) => {
      doneListeners.add(changed);
      return () => doneListeners.delete(changed);
    },
    () => done.has(assistantId),
    () => false,
  );

// Each kite in each state is drawn once, by the brand kit, and kept.
const drawn = new Map<string, string>();
function motionUrl(kite: string, state: MotionState, still: boolean): string {
  const key = `${kite}:${state}:${still}`;
  let url = drawn.get(key);
  if (!url) {
    const [shape = '', colour = ''] = kite.split('-');
    url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(motionSvg({ shape, colour, state, still }))}`;
    drawn.set(key, url);
  }
  return url;
}

// Where the outline sits: 1.24 times the avatar, centred on it.
const outlineSpread = `${-(OUTLINE.box - 100) / 2}%`;

// An assistant as the person sees it: its photo, or its kite moving as the brand kit's state for what it is doing; and
// while it works, the saffron outline running around it. The words for the state are the page's to say.
export function AssistantMark({
  assistant,
  size,
}: {
  assistant: Pick<AssistantView, 'id' | 'kite' | 'photo' | 'newest' | 'routineAsks'>;
  size: 'small' | 'large';
}) {
  const still = useLessMotion();
  const justDone = useDone(assistant.id);
  // Needs you wins over Working.
  const activity = stateOf(assistant.newest, assistant.routineAsks);
  const state: MotionState = activity === 'ready' && justDone ? 'done' : activity;
  // Ready sways once when the kite appears, and is still when it comes back after another state.
  const moved = useRef(false);
  if (state !== 'ready') moved.current = true;
  return (
    <span className={`assistant-mark ${size}`} data-state={state}>
      {assistant.photo ? (
        <img
          className="assistant-photo"
          src={assistant.photo}
          alt=""
          style={{ borderRadius: `${TILE_CORNER * 100}%` }}
        />
      ) : (
        // A new image for each state, so that a state that plays once plays again.
        <img key={state} src={motionUrl(assistant.kite, state, still || (state === 'ready' && moved.current))} alt="" />
      )}
      {activity === 'working' && (
        <img
          className="working-outline"
          src={still ? outlineStillUrl : outlineUrl}
          alt=""
          style={{ inset: outlineSpread, width: `${OUTLINE.box}%`, height: `${OUTLINE.box}%` }}
        />
      )}
    </span>
  );
}

// Several assistants in little room, as who uses a thing: up to three marks over one another, then how many more.
export function AssistantStack({
  assistants,
}: {
  assistants: Pick<AssistantView, 'id' | 'name' | 'kite' | 'photo'>[];
}) {
  const names = commaList(assistants.map((one) => one.name));
  const more = assistants.length - 3;
  return (
    <span className="assistant-stack" title={names}>
      {assistants
        .slice(0, 3)
        .map((one) =>
          one.photo ? (
            <img key={one.id} src={one.photo} alt="" />
          ) : (
            <Kite key={one.id} kite={one.kite} id={one.id} size="small" />
          ),
        )}
      {more > 0 && (
        <span className="supporting" aria-hidden="true">
          {formatNumber(more, { signDisplay: 'always' })}
        </span>
      )}
      <span className="visually-hidden">{names}</span>
    </span>
  );
}

// A kite flying as the brand kit's Working state, while a page waits for what it will show.
export function WorkingKite({ kite = 'rokkaku-saffron', size }: { kite?: string; size: 'small' | 'large' }) {
  const still = useLessMotion();
  return (
    <span className={`assistant-mark ${size}`} aria-hidden="true">
      <img src={motionUrl(kite, 'working', still)} alt="" />
    </span>
  );
}

export function KitePicker({ value, onPick }: { value: string | null; onPick: (kite: string | null) => void }) {
  const { t } = useTranslation();
  const [shape, setShape] = useState(value?.split('-')[0] ?? 'diamond');
  const options = KITE_COLOURS.map((colour) => `${shape}-${colour}`).filter((kite) => KITES.includes(kite));
  return (
    <div className="stack">
      <p className="supporting">{t('kite.intro')}</p>
      <fieldset className="plain-fieldset row">
        <legend className="visually-hidden">{t('kite.shape')}</legend>
        {KITE_SHAPES.map((item) => (
          <button
            key={item}
            type="button"
            className="chip"
            aria-pressed={item === shape}
            onClick={() => setShape(item)}
          >
            {shapeName(item)}
          </button>
        ))}
      </fieldset>
      <fieldset className="plain-fieldset kite-grid">
        <legend className="visually-hidden">{t('kite.kitesIn', { shape: shapeName(shape) })}</legend>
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
            <span className="supporting">{colourName(kite.split('-')[1] ?? '')}</span>
          </button>
        ))}
      </fieldset>
      <div>
        <Button onClick={() => onPick(null)}>{t('kite.useAutomatic')}</Button>
      </div>
    </div>
  );
}
