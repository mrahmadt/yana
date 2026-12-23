import { PERSONALITIES, type Personality } from '@app/contracts';
import { Ellipsis, ImagePlus } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { i18n } from '../i18n';
import { Kite, KitePicker, kiteName } from './kite';
import { Dialog } from './overlay';
import { PhotoSheet } from './photo-picker';

// The kites offered at once, one of each shape and colour as far as they go; the rest are behind More kites.
const FIRST_KITES = ['delta-sky', 'round-saffron', 'sled-rose', 'rokkaku-meadow', 'edo-red', 'diamond-cloud'];

// The first of those that no other assistant of the space has.
export const freeKite = (used: string[]) => FIRST_KITES.find((kite) => !used.includes(kite)) ?? 'delta-sky';

// What the assistant looks like: one of a few kites, any other kite, or a photo. A kite chosen here takes the place of
// the photo. `automatic`: the kite that stands for "Use automatic".
export function LookChoice({
  kite,
  photo,
  automatic,
  photoTitle,
  onChange,
}: {
  kite: string;
  photo: string | null;
  automatic: string;
  photoTitle: string;
  onChange: (look: { kite: string; photo: string | null }) => void;
}) {
  const { t } = useTranslation();
  const label = useId();
  const [open, setOpen] = useState<'kites' | 'photo' | null>(null);
  // A kite from behind More kites leads the row, and stays there while another is tried.
  const [added, setAdded] = useState(kite);
  if (!FIRST_KITES.includes(kite) && added !== kite) setAdded(kite);
  const shown = FIRST_KITES.includes(added) ? FIRST_KITES : [added, ...FIRST_KITES.slice(0, -1)];
  return (
    <fieldset className="plain-fieldset stack-8" aria-labelledby={label}>
      <span id={label} className="label">
        {t('look.title')}
      </span>
      <div className="look-row">
        {shown.map((item) => (
          <button
            key={item}
            type="button"
            className="look-option"
            aria-label={kiteName(item)}
            title={kiteName(item)}
            aria-pressed={!photo && item === kite}
            onClick={() => onChange({ kite: item, photo: null })}
          >
            <Kite kite={item} size="large" />
          </button>
        ))}
        <button
          type="button"
          className="look-option look-more"
          aria-label={t('look.moreKites')}
          title={t('look.moreKites')}
          onClick={() => setOpen('kites')}
        >
          <Ellipsis size={20} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="look-option look-more"
          aria-label={photo ? t('look.changePhoto') : t('look.addPhoto')}
          title={photo ? t('look.changePhoto') : t('look.addPhoto')}
          aria-pressed={photo !== null}
          onClick={() => setOpen('photo')}
        >
          {photo ? <img src={photo} alt="" /> : <ImagePlus size={20} aria-hidden="true" />}
        </button>
      </div>
      {photo && <p className="supporting">{t('look.photoHint')}</p>}
      <Dialog open={open === 'kites'} title={t('look.chooseKite')} onClose={() => setOpen(null)}>
        <KitePicker
          value={photo ? null : kite}
          onPick={(picked) => {
            onChange({ kite: picked ?? automatic, photo: null });
            setOpen(null);
          }}
        />
      </Dialog>
      <PhotoSheet
        open={open === 'photo'}
        onClose={() => setOpen(null)}
        photo={photo}
        onChange={(picked) => onChange({ kite, photo: picked })}
        title={photoTitle}
      />
    </fieldset>
  );
}

const words = (id: Personality | null, part: 'name' | 'example') =>
  id ? i18n.t(`look.personalities.${id}.${part}`) : i18n.t(part === 'name' ? 'look.none' : 'look.noneText');

// How the assistant sounds, with a sentence it could say.
export function PersonalityChoice({
  value,
  onChange,
}: {
  value: Personality | null;
  onChange: (value: Personality | null) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="stack-8" role="radiogroup" aria-labelledby={`${id}-label`} aria-describedby={`${id}-sample`}>
      <span id={`${id}-label`} className="label">
        {t('look.personality')}
      </span>
      <div className="look-chips">
        {[...PERSONALITIES, null].map((item) => (
          <label key={item ?? 'none'} className="chip">
            <input
              type="radio"
              className="visually-hidden"
              name={id}
              checked={value === item}
              onChange={() => onChange(item)}
            />
            {words(item, 'name')}
          </label>
        ))}
      </div>
      <p id={`${id}-sample`} className="supporting look-sample" aria-live="polite">
        {words(value, 'example')}
      </p>
    </div>
  );
}
