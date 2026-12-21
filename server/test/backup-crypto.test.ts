import { describe, expect, it } from 'vitest';
import {
  BackupDecryptError,
  decryptBackup,
  encryptBackup,
  isEncryptedBackup,
} from '../src/core/backup-crypto.js';

const FAST = { logN: 10, r: 8, p: 1 };

describe('backup encryption', () => {
  const plain = Buffer.from('PK\u0003\u0004 a zip, more or less');

  it('round-trips, with a fresh salt and IV each time', () => {
    const a = encryptBackup(plain, 'correct horse', FAST);
    const b = encryptBackup(plain, 'correct horse', FAST);
    expect(isEncryptedBackup(a)).toBe(true);
    expect(isEncryptedBackup(plain)).toBe(false);
    expect(a.equals(b)).toBe(false);
    expect(a.includes(plain)).toBe(false);
    expect(decryptBackup(a, 'correct horse').equals(plain)).toBe(true);
  });

  it('uses the strong default parameters', () => {
    const e = encryptBackup(plain, 'pw');
    expect([e[9], e[10], e[11]]).toEqual([17, 8, 1]);
    expect(decryptBackup(e, 'pw').equals(plain)).toBe(true);
  });

  it('refuses a wrong passphrase, a changed byte, a changed header and absurd parameters', () => {
    const e = encryptBackup(plain, 'correct horse', FAST);
    expect(() => decryptBackup(e, 'wrong')).toThrow(BackupDecryptError);
    const body = Buffer.from(e);
    body[45] = body[45]! ^ 1;
    expect(() => decryptBackup(body, 'correct horse')).toThrow(/Wrong passphrase|damaged/);
    const header = Buffer.from(e);
    header[11] = 2; // p, authenticated as additional data
    expect(() => decryptBackup(header, 'correct horse')).toThrow(BackupDecryptError);
    const huge = Buffer.from(e);
    huge[9] = 40;
    expect(() => decryptBackup(huge, 'correct horse')).toThrow(/Unsupported/);
    expect(() => decryptBackup(plain, 'x')).toThrow(/Not an encrypted/);
  });
});
