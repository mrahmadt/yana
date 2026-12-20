import { describe, expect, it } from 'vitest';
import { parseCsv, planImport } from './vault-import';

describe('CSV', () => {
  it('reads quoted cells with commas, quotes and line breaks, and a byte order mark', () => {
    expect(parseCsv('﻿a,b\r\n"x, ""y""","line 1\nline 2"\n\n')).toEqual([
      ['a', 'b'],
      ['x, "y"', 'line 1\nline 2'],
    ]);
  });
});

describe('importing logins', () => {
  it('reads a Chrome export and skips what cannot be imported', () => {
    const chrome = [
      'name,url,username,password,note',
      'Amazon,https://www.amazon.sa/ap/signin,omar@example.com,Tr!ck-Pony-47,Household',
      'Old forum,http://forum.example.com,omar,pw1,',
      'Router,https://192.168.1.1,admin,pw2,',
      'No password,https://example.com,omar,,',
      'Amazon again,https://www.amazon.sa,OMAR@example.com,other,',
      ',github.com,omar,gh-pass,',
    ].join('\n');
    const plan = planImport(chrome, []);
    expect(plan.readable).toBe(true);
    expect(plan.logins.map((row) => [row.line, row.login.title, row.login.address, row.login.username])).toEqual([
      [2, 'Amazon', 'https://www.amazon.sa', 'omar@example.com'],
      [7, 'github.com', 'https://github.com', 'omar'],
    ]);
    expect(plan.skipped.map((one) => [one.line, one.reason])).toEqual([
      [3, 'notHttps'],
      [4, 'insideNetwork'],
      [5, 'noPassword'],
      [6, 'duplicate'],
    ]);
  });

  it('reads Bitwarden and 1Password exports, with their authenticator keys', () => {
    const bitwarden = [
      'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp',
      ',,login,Airline,"Family, flights",,0,https://www.saudia.com,omar.haddad,Blue-Window-83!,JBSWY3DPEHPK3PXP',
      ',,card,Visa,,,0,,,,',
      ',,login,Bank,,,0,https://online.examplebank.sa,omar1990,pw,not-a-key',
    ].join('\n');
    const plan = planImport(bitwarden, [{ address: 'https://online.examplebank.sa', username: 'other' }]);
    expect(plan.logins).toHaveLength(2);
    expect(plan.logins[0]?.login).toMatchObject({
      title: 'Airline',
      note: 'Family, flights',
      totp: 'JBSWY3DPEHPK3PXP',
    });
    expect(plan.logins[1]?.login.totp).toBeUndefined();
    expect(plan.badKeys).toBe(1);
    expect(plan.skipped).toEqual([{ line: 3, title: 'Visa', reason: 'notLogin' }]);

    const onePassword =
      'Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nGitHub,https://github.com,omar,gh,,false,false,,';
    expect(planImport(onePassword, [{ address: 'https://github.com', username: 'Omar' }]).skipped[0]?.reason).toBe(
      'duplicate',
    );
  });

  it('says when a file is not a login export', () => {
    expect(planImport('a,b\n1,2', []).readable).toBe(false);
    expect(planImport('', []).readable).toBe(false);
  });
});
