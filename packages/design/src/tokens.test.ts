import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { renderCss, renderNative, resolvePaint } from './generate.ts';
import { buttons, colors, disabledButton, type ColorRole, type Theme } from './tokens.ts';

function contrast(a: string, b: string) {
  const luminance = (hex: string) => {
    const [red, green, blue] = [1, 3, 5]
      .map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255)
      .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
    return (red ?? 0) * 0.2126 + (green ?? 0) * 0.7152 + (blue ?? 0) * 0.0722;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

describe('generated files', () => {
  it('match the token source; run `pnpm run build` in packages/design after changing it', () => {
    const generated = (name: string) => readFileSync(new URL(`../generated/${name}`, import.meta.url), 'utf8');
    assert.equal(generated('clarity.css'), renderCss());
    assert.equal(generated('clarity.native.ts'), renderNative());
  });
});

for (const theme of ['light', 'dark'] as const satisfies Theme[]) {
  describe(`${theme} contrast`, () => {
    const c = colors[theme];
    const atLeast = (ratio: number, pairs: [ColorRole, ColorRole][]) => {
      for (const [fore, back] of pairs) {
        const actual = contrast(c[fore], c[back]);
        assert.ok(actual >= ratio, `${fore} on ${back} is ${actual.toFixed(2)}:1, needs ${ratio}:1`);
      }
    };

    it('keeps text readable on its surfaces (4.5:1)', () => {
      const surfaces: ColorRole[] = ['canvas', 'panel', 'subtle', 'selection', 'user-bubble', 'tonal'];
      atLeast(4.5, surfaces.flatMap((surface): [ColorRole, ColorRole][] => [['ink', surface]]));
      atLeast(4.5, [
        ['ink-muted', 'canvas'],
        ['ink-muted', 'panel'],
        ['ink-muted', 'subtle'],
        ['link', 'canvas'],
        ['link', 'panel'],
        ['danger', 'canvas'],
        ['danger', 'danger-soft'],
        ['success', 'canvas'],
        ['success', 'success-soft'],
        ['warning', 'canvas'],
        ['warning', 'warning-soft'],
        ['information', 'canvas'],
        ['information', 'information-soft'],
        ['on-header', 'header'],
        ['on-header-muted', 'header'],
      ]);
    });

    it('keeps control boundaries and the focus ring visible (3:1)', () => {
      atLeast(3, [
        ['control-border', 'canvas'],
        ['control-border', 'panel'],
        ['focus', 'canvas'],
        ['focus', 'panel'],
        ['header-mark', 'header'],
      ]);
    });

    it('keeps the marks of other sites visible, also under the pointer (3:1)', () => {
      const marks: ColorRole[] = ['linkedin', 'facebook', 'reddit', 'whatsapp'];
      atLeast(3, marks.flatMap((mark): [ColorRole, ColorRole][] => [[mark, 'panel'], [mark, 'subtle']]));
      atLeast(3, [['github', 'panel']]);
    });

    it('keeps button words readable in every state (4.5:1)', () => {
      for (const states of Object.values(buttons)) {
        for (const look of Object.values(states)) {
          const fill = look.fill === 'transparent' ? 'canvas' : look.fill;
          const actual = contrast(resolvePaint(look.ink, theme), resolvePaint(fill, theme));
          assert.ok(actual >= 4.5, `${JSON.stringify(look)} is ${actual.toFixed(2)}:1`);
        }
      }
      const disabled = contrast(resolvePaint(disabledButton.ink, theme), resolvePaint(disabledButton.fill, theme));
      assert.ok(disabled >= 4.5, `disabled button is ${disabled.toFixed(2)}:1`);
    });
  });
}
