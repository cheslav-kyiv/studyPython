import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, randomBytes, sign, verify, type KeyObject } from 'node:crypto';
import { canonicalStatement, type IssuerStatement } from '../domain/verification/statement.ts';

export const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export const hmac = (secret: string, ...parts: string[]) => createHmac('sha256', secret).update(JSON.stringify(parts)).digest('hex');

export class IssuerSigner {
  readonly #key: KeyObject;
  readonly publicKey: string;
  readonly kid: string;
  constructor(pkcs8Base64: string) {
    this.#key = createPrivateKey({ key: Buffer.from(pkcs8Base64, 'base64'), format: 'der', type: 'pkcs8' });
    if (this.#key.asymmetricKeyType !== 'ed25519') throw new Error('ISSUER_SIGNING_KEY must be Ed25519');
    const spki = createPublicKey(this.#key).export({ format: 'der', type: 'spki' });
    this.publicKey = spki.toString('base64');
    this.kid = sha256(spki).slice(0, 16);
  }
  sign(statement: IssuerStatement) {
    return sign(null, Buffer.from(canonicalStatement(statement)), this.#key).toString('base64');
  }
}

export function verifyStatement(statement: IssuerStatement, signature: string, publicKey: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    return verify(null, Buffer.from(canonicalStatement(statement)), key, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

/** AES-256-GCM; aad прив'язує шифротекст до ключа сховища. */
export function encrypt(plain: Buffer, key: Buffer, aad: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}
export function decrypt(blob: Buffer, key: Buffer, aad: string) {
  const d = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(aad));
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
}
