/**
 * Decrypt an encrypted app backup (homenet-….zip.enc) into the plain ZIP, for a restore:
 *
 *   BACKUP_PASSPHRASE=… node server/dist/decrypt-backup.js <backup.zip.enc> [out.zip]
 *
 * The output defaults to the input without ".enc"; "-" writes to stdout (for `docker compose run … > backup.zip`).
 * It refuses to overwrite an existing file.
 */
import fs from 'node:fs';
import { BackupDecryptError, ENCRYPTED_SUFFIX, decryptBackup } from './core/backup-crypto.js';

function main(argv: string[]): number {
  const [
    input,
    output = input?.endsWith(ENCRYPTED_SUFFIX) ? input.slice(0, -ENCRYPTED_SUFFIX.length) : undefined,
  ] = argv;
  if (!input || !output) {
    console.error('Usage: BACKUP_PASSPHRASE=… node decrypt-backup.js <backup.zip.enc> [out.zip]');
    return 2;
  }
  const passphrase = process.env.BACKUP_PASSPHRASE;
  if (!passphrase) {
    console.error('Set BACKUP_PASSPHRASE to the passphrase the backup was made with.');
    return 2;
  }
  if (output !== '-' && fs.existsSync(output)) {
    console.error(`${output} already exists; remove it or name another output file.`);
    return 1;
  }
  try {
    const plain = decryptBackup(fs.readFileSync(input), passphrase);
    if (output === '-') {
      fs.writeSync(1, plain);
      return 0;
    }
    fs.writeFileSync(output, plain, { mode: 0o600, flag: 'wx' });
  } catch (e) {
    console.error(e instanceof BackupDecryptError ? e.message : `Failed: ${(e as Error).message}`);
    return 1;
  }
  console.log(`Decrypted to ${output}`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
