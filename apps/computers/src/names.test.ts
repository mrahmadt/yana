import { describe, expect, it } from 'vitest';
import { demux } from './docker';
import { bridgeName, freeSubnet, installationOf, isId } from './names';

describe('names', () => {
  it('takes only ids', () => {
    expect(isId('0f8e4a52-1b8c-4c55-9a7e-2f1d3c4b5a69')).toBe(true);
    expect(isId('../etc')).toBe(false);
    expect(isId('0F8E4A52-1B8C-4C55-9A7E-2F1D3C4B5A69')).toBe(false);
  });

  it('keeps bridge names within 15 characters', () => {
    expect(bridgeName('0f8e4a52-1b8c-4c55-9a7e-2f1d3c4b5a69')).toBe('yana-c0f8e4a521');
    expect(bridgeName('0f8e4a52-1b8c-4c55-9a7e-2f1d3c4b5a69').length).toBe(15);
  });

  it('marks an installation by its secret', () => {
    expect(installationOf('a'.repeat(40))).toMatch(/^yana-[0-9a-f]{12}$/);
    expect(installationOf('a'.repeat(40))).not.toBe(installationOf('b'.repeat(40)));
    // A copied .env in another Compose project is another installation.
    expect(installationOf('a'.repeat(40), 'yana2')).not.toBe(installationOf('a'.repeat(40)));
  });
});

describe('freeSubnet', () => {
  it('starts at the pool', () => expect(freeSubnet(['172.17.0.0/16'])).toBe('10.213.0.0/29'));
  it('skips taken blocks', () => expect(freeSubnet(['10.213.0.0/29', '10.213.0.8/29'])).toBe('10.213.0.16/29'));
  it('skips a wider network that overlaps', () => expect(freeSubnet(['10.213.0.0/24'])).toBe('10.213.1.0/29'));
  it('ignores IPv6 and empty entries', () => expect(freeSubnet(['fd00::/64', ''])).toBe('10.213.0.0/29'));
  it('answers null when the pool is full', () => expect(freeSubnet(['10.0.0.0/8'])).toBeNull());
});

describe('demux', () => {
  it('joins the frames of stdout and stderr', () => {
    const frame = (stream: number, text: string) => {
      const head = Buffer.alloc(8);
      head[0] = stream;
      head.writeUInt32BE(Buffer.byteLength(text), 4);
      return Buffer.concat([head, Buffer.from(text)]);
    };
    expect(demux(Buffer.concat([frame(1, 'out '), frame(2, 'err')]))).toBe('out err');
  });
});
