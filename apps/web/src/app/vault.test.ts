import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { MoreOptions } from '../components/more-options';
import { startI18n } from '../i18n';
import { siteName } from './vault-parts';

beforeAll(() => startI18n(['en']));

describe('a vault form', () => {
  it('names a login after its website', () => {
    expect(siteName('https://www.portlandgeneral.com/login?next=1')).toBe('portlandgeneral.com');
    expect(siteName('https://bank.example.com')).toBe('bank.example.com');
    expect(siteName('portland')).toBe('');
  });

  it('opens More options for a saved value or a problem, and only then', () => {
    const more = (startOpen: boolean, wrong: boolean) => {
      const props = {
        what: 'Note',
        startOpen,
        children: 'fields',
        fields: ['totp' as const],
        ...(wrong && { problems: { totp: 'totpNotValid' as const } }),
      };
      return renderToStaticMarkup(createElement(MoreOptions, props));
    };
    expect(more(false, false)).toContain('aria-expanded="false"');
    expect(more(true, false)).toContain('aria-expanded="true"');
    expect(more(false, true)).toContain('aria-expanded="true"');
  });
});
