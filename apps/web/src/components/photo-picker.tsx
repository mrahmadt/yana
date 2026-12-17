import { Camera, Image as ImageIcon, Pencil, Trash2 } from 'lucide-react';
import { type ChangeEvent, type ReactNode, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from './overlay';

// A photo is cut to a square and made 256 pixels wide, so that it stays small.
async function squarePhoto(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  canvas
    .getContext('2d')
    ?.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256);
  return canvas.toDataURL('image/jpeg', 0.85);
}

// The sheet to choose, take or remove a photo, opened by a photo's pencil badge or from a menu.
export function PhotoSheet({
  open,
  onClose,
  photo,
  onChange,
  title,
}: {
  open: boolean;
  onClose: () => void;
  photo: string | null;
  onChange: (photo: string | null) => void;
  // The sheet's title, such as "Space photo".
  title: string;
}) {
  const { t } = useTranslation();
  const choose = useRef<HTMLInputElement>(null);
  const take = useRef<HTMLInputElement>(null);
  // Only a touch screen has a camera to open from the page.
  const canTake = useMemo(() => window.matchMedia('(pointer: coarse)').matches, []);
  const input = {
    type: 'file',
    accept: 'image/png,image/jpeg,image/webp',
    className: 'visually-hidden',
    tabIndex: -1,
    'aria-hidden': true,
    onChange: async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file) onChange(await squarePhoto(file).catch(() => photo));
    },
  } as const;

  return (
    <>
      <input ref={choose} {...input} />
      <input ref={take} capture="environment" {...input} />
      <Dialog open={open} title={title} className="sheet" onClose={onClose}>
        <div className="sheet-items">
          {[
            { label: t('photo.choose'), Icon: ImageIcon, ref: choose, show: true },
            { label: t('photo.take'), Icon: Camera, ref: take, show: canTake },
          ]
            .filter((item) => item.show)
            .map(({ label, Icon, ref }) => (
              <button
                key={label}
                type="button"
                className="menu-item"
                onClick={() => {
                  onClose();
                  ref.current?.click();
                }}
              >
                <Icon size={20} aria-hidden="true" />
                {label}
              </button>
            ))}
          {photo && (
            <>
              <hr className="menu-separator" />
              <button
                type="button"
                className="menu-item danger"
                onClick={() => {
                  onClose();
                  onChange(null);
                }}
              >
                <Trash2 size={20} aria-hidden="true" />
                {t('photo.remove')}
              </button>
            </>
          )}
        </div>
      </Dialog>
    </>
  );
}

// A photo with a pencil badge. Tapping it opens a sheet to choose, take or remove the photo.
export function PhotoPicker({
  photo,
  onChange,
  mark,
  title,
  className,
}: {
  photo: string | null;
  onChange: (photo: string | null) => void;
  // The photo, or the letter when there is none.
  mark: ReactNode;
  // The sheet's title, such as "Space photo".
  title: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className={`photo-picker ${className ?? ''}`}>
      <button
        type="button"
        className="photo-picker-mark"
        aria-label={t('photo.edit')}
        title={t('photo.edit')}
        onClick={() => setOpen(true)}
      >
        {mark}
        <span className="photo-picker-badge" aria-hidden="true">
          <Pencil size={16} />
        </span>
      </button>
      <PhotoSheet open={open} onClose={() => setOpen(false)} photo={photo} onChange={onChange} title={title} />
    </div>
  );
}
