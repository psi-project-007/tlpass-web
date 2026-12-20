import { describe, expect, it } from 'vitest';
import { findDuplicates, parseCsv, readExport, UnknownSourceError } from './csv';

// Fake data only.
describe('parseCsv', () => {
  it('handles quotes, doubled quotes, commas, line breaks and a BOM', () => {
    const text = '\uFEFFa,b,c\r\n"x, y","say ""hi""","line1\nline2"\n\n1,,3';
    expect(parseCsv(text)).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'say "hi"', 'line1\nline2'],
      ['1', '', '3'],
    ]);
  });
});

describe('readExport', () => {
  const cases: [string, string, string][] = [
    ['Chrome', 'name,url,username,password,note\nFake Mail,https://mail.example.test/login,demo@example.test,Fake-Pass-1!,a note', 'a note'],
    [
      'Bitwarden',
      'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,Fake Mail,a note,,0,https://mail.example.test/login,demo@example.test,Fake-Pass-1!,otpauth://x\n,,note,Secret note,text,,0,,,,',
      'a note',
    ],
    ['1Password', 'Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nFake Mail,https://mail.example.test/login,demo@example.test,Fake-Pass-1!,,false,false,,a note', 'a note'],
    ['LastPass', 'url,username,password,totp,extra,name,grouping,fav\nhttps://mail.example.test/login,demo@example.test,Fake-Pass-1!,,a note,Fake Mail,Email,0', 'a note'],
    ['KeePass', '"Group","Title","Username","Password","URL","Notes","TOTP","Icon","Last Modified","Created"\n"Root","Fake Mail","demo@example.test","Fake-Pass-1!","https://mail.example.test/login","a note","","0","",""', 'a note'],
  ];
  for (const [source, text, notes] of cases) {
    it(`maps a ${source} export`, () => {
      const out = readExport(text);
      expect(out.source).toBe(source);
      expect(out.entries).toEqual([
        { name: 'Fake Mail', url: 'https://mail.example.test/login', username: 'demo@example.test', password: 'Fake-Pass-1!', notes, category: 'Other' },
      ]);
      expect(out.skipped).toBe(source === 'Bitwarden' ? 1 : 0);
    });
  }

  it('names an entry after its site and skips empty or oversized rows', () => {
    const big = 'x'.repeat(12 * 1024);
    const out = readExport(`name,url,username,password\n,https://www.shop.example.test,me,pw\nEmpty,,,\nBig,https://a.example.test,me,${big}`);
    expect(out.entries.map((e) => e.name)).toEqual(['shop.example.test']);
    expect(out.skipped).toBe(2);
  });

  it('refuses an unknown header and lists the supported sources', () => {
    expect(() => readExport('site,login,secret\na,b,c')).toThrow(UnknownSourceError);
    expect(() => readExport('site,login,secret')).toThrow(/Chrome, Bitwarden, 1Password, LastPass and KeePass/);
    expect(() => readExport('')).toThrow(UnknownSourceError);
  });
});

describe('findDuplicates', () => {
  const e = (url: string, username: string) => ({ name: 'n', url, username, password: 'p', notes: '', category: 'Other' as const });
  it('matches the link domain and username against the vault and earlier rows', () => {
    const vault = [{ url: 'https://www.mail.example.test/inbox', username: 'Demo@Example.test' }];
    const incoming = [
      e('mail.example.test', 'demo@example.test'), // in the vault
      e('https://shop.example.test/a', 'me'),
      e('https://shop.example.test/b', 'ME'), // same as the row before
      e('https://shop.example.test', 'other'),
    ];
    expect(findDuplicates(incoming, vault)).toEqual([true, false, true, false]);
  });
});
