import { isIPv6 } from 'node:net';
import type { Db } from './db.ts';

/** Лічильники з фіксованим вікном у PostgreSQL: спільні для всіх екземплярів сервісу. */
export class RateLimiter {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }
  async hit(bucket: string, windowSec: number): Promise<number> {
    if (Math.random() < 0.01) await this.#db.query(`DELETE FROM rate_limits WHERE window_start < now() - interval '2 days'`);
    const { rows } = await this.#db.query(
      `INSERT INTO rate_limits (bucket, window_start, hits) VALUES ($1, to_timestamp($2), 1)
       ON CONFLICT (bucket, window_start) DO UPDATE SET hits = rate_limits.hits + 1 RETURNING hits`,
      [bucket, windowStart(windowSec)],
    );
    return rows[0].hits;
  }
  async peek(bucket: string, windowSec: number): Promise<number> {
    const { rows } = await this.#db.query(
      'SELECT hits FROM rate_limits WHERE bucket = $1 AND window_start = to_timestamp($2)', [bucket, windowStart(windowSec)]);
    return rows[0]?.hits ?? 0;
  }
}

const windowStart = (sec: number) => Math.floor(Date.now() / 1000 / sec) * sec;
export const secondsToNextWindow = (sec: number) => Math.ceil(windowStart(sec) + sec - Date.now() / 1000);

/** IPv6 рахуємо за /64, інакше один абонент має 2^64 адрес. */
export function ipBucket(ip: string): string {
  const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4) return v4[1]!;
  if (!isIPv6(ip)) return ip;
  const [head = '', tail] = ip.split('%')[0]!.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return full.slice(0, 4).map((g) => parseInt(g || '0', 16).toString(16)).join(':') + '::/64';
}
