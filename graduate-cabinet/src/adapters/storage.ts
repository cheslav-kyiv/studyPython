import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decrypt, encrypt } from './crypto.ts';

/** Зашифроване сховище оригіналів. Ключ об'єкта ніколи не потрапляє у відповіді API. */
export class DocumentStorage {
  readonly #dir: string;
  readonly #key: Buffer;
  constructor(dir: string, key: Buffer) {
    this.#dir = dir;
    this.#key = key;
  }
  async put(data: Buffer): Promise<string> {
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    await writeFile(join(this.#dir, id), encrypt(data, this.#key, id), { mode: 0o600, flag: 'wx' });
    return id;
  }
  async get(id: string): Promise<Buffer> {
    return decrypt(await readFile(join(this.#dir, id)), this.#key, id);
  }
  async discard(id: string) {
    await rm(join(this.#dir, id), { force: true });
  }
}
