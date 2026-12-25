import { defineConfig } from 'i18next-cli';

// The types of the texts that the server writes (packages/text), made as those of the web's own texts are.
export default defineConfig({
  locales: ['en'],
  extract: { input: [], output: '../../packages/text/src/locales/{{language}}.json' },
  types: {
    input: ['../../packages/text/src/locales/en.json'],
    // The web's own file, which exists already: only the resources are written.
    output: 'src/i18n/i18next.d.ts',
    resourcesFile: '../../packages/text/src/resources.d.ts',
  },
});
