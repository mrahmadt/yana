import { defineConfig, recommendedAcceptedAttributes } from 'i18next-cli';

// The checks of the interface's text (docs/translating.md). `scripts/check-text.ts` covers what `lint` does not see.
export default defineConfig({
  locales: ['en'],
  extract: {
    input: ['src/**/*.{ts,tsx}'],
    ignore: ['src/**/*.test.ts'],
    output: 'src/locales/{{language}}.json',
    defaultNS: false,
    primaryLanguage: 'en',
  },
  lint: {
    acceptedTags: 'all',
    acceptedAttributes: [
      ...recommendedAcceptedAttributes,
      'hint',
      'intro',
      'body',
      'confirmLabel',
      'defaultLabel',
      'groupName',
      'text',
      '*Label',
      '*Text',
      '*Title',
      '*Message',
    ],
  },
  types: {
    input: ['src/locales/en.json'],
    output: 'src/i18n/i18next.d.ts',
    resourcesFile: 'src/i18n/resources.d.ts',
  },
});
