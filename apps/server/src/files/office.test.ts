import { readFileSync } from 'node:fs';
import { text } from '@app/text';
import { describe, expect, it } from 'vitest';
import { OFFICE_OFF, officeHint, readOffice } from './office';

const fixture = (name: string) => readFileSync(new URL(`../../test/fixtures/office/${name}`, import.meta.url));

describe('officeHint', () => {
  it('knows an Office file by its bytes, also under another name', () => {
    for (const name of ['contract.docx', 'budget.xlsx', 'trip.pptx', 'contract', 'budget.zip'])
      expect(officeHint(name, fixture(name.startsWith('trip') ? 'trip.pptx' : 'contract.docx'))).toBe('office');
  });

  it('tells one with a password from an old one, and a broken one from any other file', () => {
    const locked = fixture('locked.docx');
    expect(officeHint('locked.docx', locked)).toBe('locked');
    const old = Buffer.concat([locked.subarray(0, 8), Buffer.alloc(100)]);
    expect(officeHint('letter.doc', old)).toBeNull();
    expect(officeHint('letter.DOCX', old)).toBe('broken');
    expect(officeHint('photos.zip', Buffer.from('PK\x03\x04 a photo'))).toBeNull();
  });
});

it('says that a server without computers cannot read them', async () => {
  await expect(readOffice(null, 'contract.docx', fixture('contract.docx'), 'files.notText')).rejects.toThrow(
    text(OFFICE_OFF),
  );
});
