import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { renderCss, renderNative, resolvePaint } from './generate.ts';
import { buttons, defaultLook, disabledButton, lookColors, looks, type ColorRole, type Look, type Theme } from './tokens.ts';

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

describe('looks', () => {
  const blocks = [...renderCss().matchAll(/:root\[data-look="(\w+)"\][^{]*\{([^}]*)\}/g)];
  const names = (block: string) => [...block.matchAll(/^\s*(--[\w-]+):/gm)].map(([, name]) => name).sort();

  it('are whole sets: no value of another look is left', () => {
    const others = Object.keys(looks).filter((look) => look !== defaultLook);
    assert.deepEqual(
      blocks.map(([, look]) => look),
      others.flatMap((look) => [look, look, look]),
    );
    for (const [, look, block] of blocks) assert.deepEqual(names(block ?? ''), names(blocks[0]?.[2] ?? ''), look);
  });

  it('cast no shadow in dark mode, as the rule for the Android app expects (styles.css)', () => {
    for (const [name, look] of Object.entries(looks)) {
      for (const [surface, value] of Object.entries(look.dark.surfaces)) {
        if (surface.startsWith('shadow-')) assert.equal(value, 'none', `${name}: ${surface}`);
      }
    }
  });
});

const themes = ['light', 'dark'] as const satisfies Theme[];
const each = (Object.keys(looks) as Look[]).flatMap((look) => themes.map((theme) => [look, theme] as const));

for (const [look, theme] of each) {
  describe(`${look}, ${theme}: contrast`, () => {
    const c = lookColors(look, theme);
    const atLeast = (ratio: number, pairs: [ColorRole, ColorRole][]) => {
      for (const [fore, back] of pairs) {
        const actual = contrast(c[fore], c[back]);
        assert.ok(actual >= ratio, `${fore} on ${back} is ${actual.toFixed(2)}:1, needs ${ratio}:1`);
      }
    };

    it('keeps text readable on its surfaces (4.5:1)', () => {
      const surfaces: ColorRole[] = ['canvas', 'panel', 'subtle', 'selection', 'tonal', 'tonal-pressed'];
      atLeast(4.5, surfaces.flatMap((surface): [ColorRole, ColorRole][] => [['ink', surface]]));
      atLeast(4.5, [
        ['ink-muted', 'canvas'],
        ['ink-muted', 'panel'],
        ['ink-muted', 'subtle'],
        ['ink-muted', 'selection'],
        ['link', 'canvas'],
        ['link', 'panel'],
        ['danger', 'canvas'],
        ['danger', 'panel'],
        ['danger', 'danger-soft'],
        ['success', 'canvas'],
        ['success', 'panel'],
        ['success', 'success-soft'],
        ['warning', 'canvas'],
        ['warning', 'panel'],
        ['warning', 'warning-soft'],
        ['information', 'canvas'],
        ['information', 'information-soft'],
        ['on-header', 'header'],
        ['on-header-muted', 'header'],
        ['on-user-bubble', 'user-bubble'],
        ['on-tab-open', 'tab-open'],
        ['on-menu-open', 'menu-open'],
        ['on-menu-open-muted', 'menu-open'],
      ]);
    });

    it('keeps what stands on the page itself readable on every color of its fill', () => {
      const stops = looks[look][theme].surfaces['page-fill'].match(/#[0-9a-f]{6}/g) ?? [];
      const need = (ratio: number, roles: ColorRole[]) => {
        for (const role of roles) {
          for (const stop of stops) {
            const actual = contrast(c[role], stop);
            assert.ok(actual >= ratio, `${role} on the page at ${stop} is ${actual.toFixed(2)}:1, needs ${ratio}:1`);
          }
        }
      };
      need(4.5, ['ink', 'ink-muted', 'link', 'danger', 'success', 'warning', 'information']);
      need(3, ['control-border', 'focus']);
      // What stays at the bottom of the page is painted in `canvas`, and meets the page there without a step.
      assert.equal(stops.at(-1) ?? c.canvas, c.canvas);
    });

    it('keeps the side menu readable on every color of its fill', () => {
      const fill = looks[look][theme].surfaces['menu-fill'];
      const page = looks[look][theme].surfaces['page-fill'].match(/#[0-9a-f]{6}/g) ?? [c.canvas];
      const grounds = fill === 'var(--header-fill)' ? [c.header] : page;
      for (const ground of grounds) {
        for (const [role, ratio] of [['on-menu', 4.5], ['on-menu-muted', 4.5], ['menu-mark', 3], ['menu-alert', 3]] as const) {
          const actual = contrast(c[role], ground);
          assert.ok(actual >= ratio, `${role} on the menu at ${ground} is ${actual.toFixed(2)}:1, needs ${ratio}:1`);
        }
      }
      atLeast(3, [['menu-alert', 'menu-open']]);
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
      for (const states of [...Object.values(buttons), looks[look][theme].primary ?? {}]) {
        for (const button of Object.values(states)) {
          const fill = button.fill === 'transparent' ? 'canvas' : button.fill;
          const actual = contrast(resolvePaint(button.ink, c), resolvePaint(fill, c));
          assert.ok(actual >= 4.5, `${JSON.stringify(button)} is ${actual.toFixed(2)}:1`);
        }
      }
      const disabled = contrast(resolvePaint(disabledButton.ink, c), resolvePaint(disabledButton.fill, c));
      assert.ok(disabled >= 4.5, `disabled button is ${disabled.toFixed(2)}:1`);
    });
  });
}
