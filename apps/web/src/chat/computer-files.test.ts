import { describe, expect, it } from 'vitest';
import { placeOf } from './computer-files';

describe('a file on the computer', () => {
  it('is shown by its name and its folder in the home or the shared folder', () => {
    expect(placeOf('/home/yana/a.txt')).toEqual({ name: 'a.txt', shared: false, folder: '' });
    expect(placeOf('/home/yana/Downloads/x/ملف.pdf')).toEqual({
      name: 'ملف.pdf',
      shared: false,
      folder: '/Downloads/x',
    });
    expect(placeOf('/shared/b.zip')).toEqual({ name: 'b.zip', shared: true, folder: '' });
    expect(placeOf('/shared/team/b.zip')).toEqual({ name: 'b.zip', shared: true, folder: '/team' });
  });
});
