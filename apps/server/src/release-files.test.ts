import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain script of the repository.
import { releaseCompose, releaseManifest } from '../../../scripts/release-files.mjs';

const source = readFileSync(new URL('../../../compose.yaml', import.meta.url), 'utf8');
const images = {
  'yana-server': 'r/yana-server@sha256:1',
  'yana-computers': 'r/yana-computers@sha256:2',
  'yana-computer': 'r/yana-computer@sha256:3',
};

describe('the files of a release', () => {
  it('has images in place of what is built, and the version', () => {
    const text = releaseCompose(source, '1.2.0', images) as string;
    expect(text).toMatch(/^x-yana-version: "1\.2\.0"$/m);
    expect(text).toMatch(/^ +image: r\/yana-server@sha256:1$/m);
    expect(text).toMatch(/^ +image: r\/yana-computers@sha256:2$/m);
    expect(text).toMatch(/^ +image: r\/yana-computer@sha256:3$/m);
    expect(text).toMatch(/^ +COMPUTER_IMAGE: r\/yana-computer@sha256:3$/m);
    expect(text).not.toMatch(/^ +build:/m);
  });

  it('refuses a compose.yaml with an image it does not know', () => {
    expect(() => releaseCompose(`${source}\n  other:\n    image: yana-other:local\n`, '1.2.0', images)).toThrow();
  });

  it('remembers when the computers and the rules last changed', () => {
    const first = releaseManifest('1.0.0', { image: 'i1', tree: 't1', rules: 'r1' }, null);
    const second = releaseManifest('1.1.0', { image: 'i1', tree: 't1', rules: 'r2' }, first);
    const third = releaseManifest('1.2.0', { image: 'i3', tree: 't3', rules: 'r2' }, second);
    expect([second.computers.since, second.rules.since]).toEqual(['1.0.0', '1.1.0']);
    expect([third.computers.since, third.rules.since]).toEqual(['1.2.0', '1.1.0']);
  });
});
