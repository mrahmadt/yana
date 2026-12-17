import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

const ENV = {
  DATABASE_URL: 'postgres://yana@localhost/yana',
  AUTH_SECRET: 'a-development-secret-that-is-long-enough-for-tests',
  SECRETS_KEY: Buffer.alloc(32, 7).toString('base64'),
  PUBLIC_URL: 'http://yana.test',
};

describe('loadConfig', () => {
  it('takes model information from models.dev unless LiteLLM is chosen', () => {
    expect(loadConfig(ENV).MODEL_CATALOG_SOURCE).toBe('models.dev');
    for (const value of ['', 'off', 'on', 'modelsdev', 'openrouter']) {
      expect(loadConfig({ ...ENV, MODEL_CATALOG_SOURCE: value }).MODEL_CATALOG_SOURCE).toBe('models.dev');
    }
    expect(loadConfig({ ...ENV, MODEL_CATALOG_SOURCE: 'litellm' }).MODEL_CATALOG_SOURCE).toBe('litellm');
  });

  it('keeps MODEL_CATALOG as the switch for the download, on unless it says off', () => {
    expect(loadConfig(ENV).MODEL_CATALOG).toBe('on');
    expect(loadConfig({ ...ENV, MODEL_CATALOG: 'off' }).MODEL_CATALOG).toBe('off');
    for (const value of ['', 'no', 'false', 'yes']) {
      expect(loadConfig({ ...ENV, MODEL_CATALOG: value }).MODEL_CATALOG).toBe('on');
    }
  });

  it('keeps the web address rule on unless WEB_ADDRESS_RULE says off', () => {
    expect(loadConfig(ENV).WEB_ADDRESS_RULE).toBe('on');
    expect(loadConfig({ ...ENV, WEB_ADDRESS_RULE: ' Off ' }).WEB_ADDRESS_RULE).toBe('off');
    for (const value of ['', 'no', 'false', '0', 'disabled']) {
      expect(loadConfig({ ...ENV, WEB_ADDRESS_RULE: value }).WEB_ADDRESS_RULE).toBe('on');
    }
  });

  it('ignores capitals and spaces in both settings', () => {
    expect(loadConfig({ ...ENV, MODEL_CATALOG_SOURCE: ' LiteLLM ' }).MODEL_CATALOG_SOURCE).toBe('litellm');
    expect(loadConfig({ ...ENV, MODEL_CATALOG_SOURCE: 'Models.dev' }).MODEL_CATALOG_SOURCE).toBe('models.dev');
    expect(loadConfig({ ...ENV, MODEL_CATALOG: ' OFF ' }).MODEL_CATALOG).toBe('off');
  });
});
