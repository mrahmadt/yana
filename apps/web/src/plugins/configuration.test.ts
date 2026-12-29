import type { ConfigurationView, ManagedInstallation } from '@app/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { ConfigurationForm, configurationValues, ManagedConfiguration } from './configuration';

beforeAll(() => startI18n(['en']));

const label = { en: 'Limit', es: 'Límite', ar: 'الحد' };
const field = { label, help: label, required: false, tools: ['search'], scope: 'account' as const };
const view: ConfigurationView = {
  scope: 'account',
  fields: {
    limit: { ...field, schema: { type: 'integer', minimum: 0, maximum: 9, default: 4 } },
    folder: { ...field, schema: { type: 'string', maxLength: 32 } },
    include: { ...field, schema: { type: 'boolean', default: true } },
    other: {
      ...field,
      label: { ...label, en: 'Private' },
      scope: 'admin',
      schema: { type: 'boolean' },
    },
  },
  values: { include: false },
  version: null,
  image: 'release',
};

it('omits blanks, undeclared keys and other scopes while preserving zero and false', () => {
  expect(configurationValues(view, { limit: '0', include: false, folder: ' ', other: true, unknown: 'x' })).toEqual({
    limit: 0,
    include: false,
  });
  expect(configurationValues(view, { limit: '', folder: 'Books' })).toEqual({ folder: 'Books' });
});

it('shows bounds, defaults and saved choices only for this target', () => {
  const html = renderToStaticMarkup(
    createElement(ConfigurationForm, { view, busy: false, save: () => {}, close: () => {} }),
  );
  expect(html).toContain('max="9"');
  expect(html).toContain('placeholder="4"');
  expect(html).toContain('value="false" selected');
  expect(html).not.toContain('Private');
  expect(html).not.toContain('password');
});

it('offers only declared settings for a running release', () => {
  const row: ManagedInstallation = {
    id: 'id',
    plugin: 'library',
    image: view.image,
    revision: 1,
    retryAt: null,
    state: 'running',
    desired: 'running',
    policy: { access: 'linked', configuration: view.fields },
  };
  const render = (installation: ManagedInstallation, scope: 'account' | 'assistant') =>
    renderToStaticMarkup(createElement(ManagedConfiguration, { row: installation, name: 'Work', scope, id: 'one' }));
  expect(render(row, 'account')).toContain('Account settings for Work');
  expect(render(row, 'assistant')).toBe('');
  expect(render({ ...row, state: 'paused', desired: 'paused' }, 'account')).toBe('');
  expect(render({ ...row, policy: { access: 'linked' } }, 'account')).toBe('');
});
