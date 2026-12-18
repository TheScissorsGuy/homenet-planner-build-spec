/**
 * Ed25519 keys for agent traffic.
 *
 *  - Each agent makes its own keypair and sends the public half when it pairs. Every request after
 *    that is signed (see agentSigningString); the server only ever holds public keys, so a leaked
 *    database can't be used to impersonate an agent.
 *  - The server has one keypair of its own, in DATA_DIR/agent-server.key (mode 0600, never in the
 *    database, so it isn't in JSON backups). It signs replies that carry jobs; agents pin its
 *    public key at pairing and refuse unsigned or wrongly signed work.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function publicKeyFromRaw(b64: string): crypto.KeyObject {
  const raw = Buffer.from(b64, 'base64');
  if (raw.length !== 32) throw new Error('An Ed25519 public key is 32 bytes');
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

export function rawPublicKey(key: crypto.KeyObject): string {
  const der = key.export({ format: 'der', type: 'spki' });
  return der.subarray(der.length - 32).toString('base64');
}

export function verifyEd25519(publicKeyB64: string, message: string, signatureB64: string): boolean {
  try {
    const sig = Buffer.from(signatureB64, 'base64');
    if (sig.length !== 64) return false;
    return crypto.verify(null, Buffer.from(message), publicKeyFromRaw(publicKeyB64), sig);
  } catch {
    return false;
  }
}

export const sha256Hex = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');

export class ServerKey {
  private constructor(
    private readonly priv: crypto.KeyObject,
    readonly publicKey: string,
  ) {}

  /** Load the key from `dir`, creating it on first use. Falls back to an in-memory key if `dir` is read-only. */
  static load(dir: string, log: (m: string) => void = () => {}): ServerKey {
    const file = path.join(dir, 'agent-server.key');
    try {
      if (fs.existsSync(file)) {
        const priv = crypto.createPrivateKey(fs.readFileSync(file));
        return new ServerKey(priv, rawPublicKey(crypto.createPublicKey(priv)));
      }
    } catch (e) {
      log(`[agents] could not read ${file}: ${(e as Error).message}; making a new key`);
    }
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
    } catch (e) {
      log(
        `[agents] could not save ${file} (${(e as Error).message}); agents will need to pair again after a restart`,
      );
    }
    return new ServerKey(privateKey, rawPublicKey(publicKey));
  }

  sign(message: string): string {
    return crypto.sign(null, Buffer.from(message), this.priv).toString('base64');
  }
}
