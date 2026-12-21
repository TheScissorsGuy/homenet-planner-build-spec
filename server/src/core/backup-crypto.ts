/**
 * Encrypted app backups: AES-256-GCM with a key derived from a passphrase by scrypt.
 *
 * File layout (all integers unsigned):
 *   0   8  magic "HNBACKUP"
 *   8   1  format version (1)
 *   9   1  scrypt log2(N)
 *   10  1  scrypt r
 *   11  1  scrypt p
 *   12 16  salt
 *   28 12  IV
 *   40  …  ciphertext of the ZIP
 *   -16 16 GCM tag
 * The 40-byte header is authenticated as additional data, so the parameters can't be swapped.
 * The passphrase comes from the BACKUP_PASSPHRASE env var and is never stored.
 */
import crypto from 'node:crypto';

const MAGIC = Buffer.from('HNBACKUP', 'ascii');
const HEADER = 40;
const TAG = 16;
/** N = 2^17, r = 8: 128 MiB and a fraction of a second per backup, a fair cost for an offline guess. */
const DEFAULT = { logN: 17, r: 8, p: 1 };

export const ENCRYPTED_SUFFIX = '.enc';

export class BackupDecryptError extends Error {}

function key(passphrase: string, salt: Buffer, logN: number, r: number, p: number): Buffer {
  const N = 2 ** logN;
  return crypto.scryptSync(passphrase.normalize('NFC'), salt, 32, {
    N,
    r,
    p,
    maxmem: 128 * N * r * p + 32 * 1024 * 1024,
  });
}

export function isEncryptedBackup(data: Uint8Array): boolean {
  return data.byteLength >= HEADER + TAG && MAGIC.equals(Buffer.from(data.subarray(0, 8)));
}

export function encryptBackup(plain: Uint8Array, passphrase: string, params = DEFAULT): Buffer {
  if (!passphrase) throw new Error('No passphrase');
  const header = Buffer.alloc(HEADER);
  MAGIC.copy(header, 0);
  header.writeUInt8(1, 8);
  header.writeUInt8(params.logN, 9);
  header.writeUInt8(params.r, 10);
  header.writeUInt8(params.p, 11);
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  salt.copy(header, 12);
  iv.copy(header, 28);
  const c = crypto.createCipheriv('aes-256-gcm', key(passphrase, salt, params.logN, params.r, params.p), iv);
  c.setAAD(header);
  return Buffer.concat([header, c.update(plain), c.final(), c.getAuthTag()]);
}

export function decryptBackup(data: Uint8Array, passphrase: string): Buffer {
  if (!isEncryptedBackup(data)) throw new BackupDecryptError('Not an encrypted HomeNet backup');
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const header = buf.subarray(0, HEADER);
  const version = header.readUInt8(8);
  if (version !== 1) throw new BackupDecryptError(`Unknown encrypted backup version ${version}`);
  const logN = header.readUInt8(9);
  const r = header.readUInt8(10);
  const p = header.readUInt8(11);
  // Refuse parameters that would make scrypt eat the machine (a tampered or foreign file).
  if (logN < 10 || logN > 22 || r < 1 || r > 32 || p < 1 || p > 16)
    throw new BackupDecryptError('Unsupported key parameters in the backup');
  const d = crypto.createDecipheriv(
    'aes-256-gcm',
    key(passphrase, header.subarray(12, 28), logN, r, p),
    header.subarray(28, 40),
  );
  d.setAAD(header);
  d.setAuthTag(buf.subarray(buf.length - TAG));
  try {
    return Buffer.concat([d.update(buf.subarray(HEADER, buf.length - TAG)), d.final()]);
  } catch {
    throw new BackupDecryptError('Wrong passphrase, or the file is damaged');
  }
}
