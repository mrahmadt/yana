import type { Edges, PhoneCalls } from './bridge';

// How the page answers fingers and the keyboard in the phone app. The looks are at the end of styles.css.

// A small tap that the hand feels. An older app does not know it, and then there is none.
export const haptic = (kind: PhoneCalls['haptic']['args']) => {
  window.yanaPhone?.call('haptic', kind).catch(() => {});
};

// A finger does not hover: on a phone the hover look would stay on what was tapped last. It becomes the look of a press.
function pressLooks(rules: CSSRuleList) {
  for (const rule of rules) {
    if (rule instanceof CSSStyleRule && rule.selectorText.includes(':hover'))
      rule.selectorText = rule.selectorText.replaceAll(':hover', ':active');
    if ('cssRules' in rule) pressLooks(rule.cssRules as CSSRuleList);
  }
}

const typing = () => {
  const at = document.activeElement;
  return at instanceof HTMLElement && at.matches('input, textarea, select, [contenteditable]') ? at : null;
};

// The iPhone's app says where the keyboard goes, and the page makes room for it at the same pace.
function followKeyboard() {
  const page = document.documentElement;
  let open = false;
  const reveal = () => {
    if (open) typing()?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  window.addEventListener('yana-keyboard', ({ detail: { height, duration } }) => {
    open = height > 0;
    page.style.setProperty('--keyboard', `${height}px`);
    page.style.setProperty('--keyboard-time', `${duration}ms`);
    setTimeout(reveal, duration + 50);
  });
  document.addEventListener('focusin', () => setTimeout(reveal, 50));

  // Pulling the chat down puts the keyboard away.
  let from: number | null = null;
  document.addEventListener(
    'touchstart',
    ({ touches, target }) => {
      const at = target as Element;
      from = open && touches[0] && at.closest('.chat') && !at.closest('.composer, dialog') ? touches[0].clientY : null;
    },
    { passive: true },
  );
  document.addEventListener(
    'touchmove',
    ({ touches }) => {
      if (from === null || !touches[0] || touches[0].clientY - from < 40) return;
      from = null;
      typing()?.blur();
    },
    { passive: true },
  );
}

// Past this, the screens no longer fit a phone.
const TEXT_MAX = 1.6;
const TEXT_MIN = 0.85;
// The gaps between things and the controls stay as they are, which leaves the room to the text.
const KEPT = ['--control-height', '--control-touch-target', '--space-16', '--space-24', '--space-32', '--space-48'];

// The text of the page in the size chosen in the iPhone's settings.
function followTextSize() {
  const { style } = document.documentElement;
  const size = Math.min(TEXT_MAX, Math.max(TEXT_MIN, window.yanaPhone?.textSize ?? 1));
  style.fontSize = `${size * 100}%`;
  for (const name of KEPT) style.removeProperty(name);
  const usual = getComputedStyle(document.documentElement);
  for (const name of KEPT) style.setProperty(name, `calc(${usual.getPropertyValue(name)} / ${size})`);
}

// The page behind the clock and the home bar. An older app keeps it between them.
function fillScreen() {
  const { style, dataset } = document.documentElement;
  const set = ({ top, bottom, right = 0 }: Edges) => {
    style.setProperty('--phone-top', `${top}px`);
    style.setProperty('--phone-bottom', `${bottom}px`);
    style.setProperty('--phone-right', `${right}px`);
    if (right > 0) dataset.strip = '';
    else delete dataset.strip;
    window.dispatchEvent(new Event('yana-strip'));
  };
  document
    .querySelector<HTMLMetaElement>('meta[name="viewport"]')
    ?.setAttribute('content', 'width=device-width, initial-scale=1, viewport-fit=cover');
  window.addEventListener('yana-edges', ({ detail }) => set(detail));
  window.yanaPhone?.call('edges', { right: true }).then(set, () => {});
}

export function startTouch() {
  const page = document.documentElement;
  for (const sheet of document.styleSheets)
    if (!sheet.href || sheet.href.startsWith(location.origin)) pressLooks(sheet.cssRules);
  // The ring around what has the focus is for a keyboard with keys to move it, which few phones have.
  document.addEventListener('keydown', ({ key }) => {
    if (key === 'Tab' || key.startsWith('Arrow')) page.dataset.keys = '';
  });
  document.addEventListener('touchstart', () => delete page.dataset.keys, { passive: true });
  fillScreen();
  if (window.yanaPhone?.platform === 'ios') {
    followTextSize();
    window.addEventListener('yana-text-size', followTextSize);
    followKeyboard();
    window.yanaPhone.call('keyboard', true).catch(() => {});
  }
}
