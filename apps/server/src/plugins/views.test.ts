import { describe, expect, it } from 'vitest';
import { fitsView, viewOfTool, viewPolicy } from './views';

const rule = (policy: string, name: string) => policy.split('; ').find((each) => each.startsWith(`${name} `));

describe('views of server tools', () => {
  it('reads where a tool’s view is, and who may call the tool', () => {
    expect(viewOfTool({ ui: { resourceUri: 'ui://a/b' } })).toEqual({ view: 'ui://a/b', callers: 'both' });
    expect(viewOfTool({ 'ui/resourceUri': 'ui://a/old' })).toEqual({ view: 'ui://a/old', callers: 'both' });
    expect(viewOfTool({ ui: { visibility: ['app'] } })).toEqual({ view: null, callers: 'views' });
    expect(viewOfTool({ ui: { resourceUri: 'ui://a', visibility: ['model', 'app'] } }).callers).toBe('both');
    expect(viewOfTool({ ui: { resourceUri: 'https://evil.example' } }).view).toBeNull();
    expect(viewOfTool({ ui: { visibility: ['model'] } }).callers).toBe('assistant');
    expect(viewOfTool(undefined)).toEqual({ view: null, callers: 'both' });
  });

  it('seals a view, and lets it load only from the addresses it names', () => {
    const none = viewPolicy({});
    expect(rule(none, 'sandbox')).toBe('sandbox allow-scripts allow-forms');
    expect(none).not.toContain('allow-same-origin');
    expect(rule(none, 'connect-src')).toBe("connect-src 'none'");
    expect(rule(none, 'default-src')).toBe("default-src 'none'");
    const some = viewPolicy({
      connectDomains: ['https://api.example.com', 'wss://live.example.com:8443'],
      resourceDomains: ['https://*.example.org/'],
    });
    expect(rule(some, 'connect-src')).toBe('connect-src https://api.example.com wss://live.example.com:8443');
    expect(rule(some, 'img-src')).toBe('img-src blob: data: https://*.example.org/');
  });

  it('takes no address that would open more than one host or add a rule', () => {
    const bad = [
      '*',
      'https:',
      'https://*',
      'https://*.com;',
      "'self'",
      'http://192.168.1.1',
      'https://a.example; sandbox allow-same-origin',
      'https://a.example https://b.example',
      'data:',
    ];
    expect(rule(viewPolicy({ connectDomains: bad }), 'connect-src')).toBe("connect-src 'none'");
    expect(viewPolicy({ resourceDomains: bad })).toBe(viewPolicy({}));
  });

  it('keeps no result too large for a chat', () => {
    expect(fitsView({ text: 'x' })).toBe(true);
    expect(fitsView({ text: 'x'.repeat(1_000_001) })).toBe(false);
  });
});
