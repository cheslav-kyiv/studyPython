import { generateKeyPairSync, randomBytes } from 'node:crypto';

const key = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' });
console.log(`APP_SECRET=${randomBytes(32).toString('hex')}`);
console.log(`STORAGE_KEY=${randomBytes(32).toString('base64')}`);
console.log(`ISSUER_SIGNING_KEY=${key.toString('base64')}`);
