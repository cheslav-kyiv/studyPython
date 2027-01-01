import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LightMyRequestResponse } from 'fastify';
import type { Captcha } from '../src/adapters/captcha.ts';
import { createPool } from '../src/adapters/db.ts';
import type { Mail } from '../src/adapters/mailer.ts';
import { buildApp } from '../src/api/app.ts';
import { migrate } from '../src/cli/migrate.ts';
import { loadConfig } from '../src/config.ts';
import { createDeps } from '../src/server.ts';

const ADMIN_URL = process.env.TEST_DATABASE_URL;
if (!ADMIN_URL) throw new Error('Set TEST_DATABASE_URL to a PostgreSQL superuser connection (a throwaway database is created per test file)');

export const pdf = (text: string) => Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF`);
export const ORIGIN = 'https://cabinet.test';

export async function createHarness(opts: { captcha?: Captcha; limits?: Record<string, string> } = {}) {
  const name = `gc_test_${randomBytes(6).toString('hex')}`;
  const admin = createPool(ADMIN_URL!);
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(ADMIN_URL!);
  url.pathname = `/${name}`;
  await migrate(url.href);

  const dir = mkdtempSync(join(tmpdir(), 'gc-'));
  const config = loadConfig({
    PUBLIC_ORIGIN: ORIGIN, DATABASE_URL: url.href, DB_ROLE: 'gc_api', STORAGE_DIR: dir, TRUST_PROXY: 'loopback',
    APP_SECRET: 'x'.repeat(32), STORAGE_KEY: randomBytes(32).toString('base64'),
    ISSUER_SIGNING_KEY: generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    ...opts.limits,
  });
  const mails: Mail[] = [];
  const logs: string[] = [];
  const deps = { ...createDeps(config), mailer: { send: async (m: Mail) => void mails.push(m) }, captcha: opts.captcha };
  const app = await buildApp(deps, { logger: { level: 'info', stream: { write: (s: string) => void logs.push(s) } } as any });
  const root = createPool(url.href); // суперкористувач: підготовка даних і спроби втручання

  for (const role of ['issuer', 'operator']) {
    await root.query('INSERT INTO users (email, full_name, role) VALUES ($1, $2, $3)', [`${role}@example.org`, role, role]);
  }

  let ipCounter = 0;
  const newIp = () => `203.0.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;
  type Opts = { cookie?: string; ip?: string; headers?: Record<string, string> };
  const call = (method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, o: Opts = {}): Promise<LightMyRequestResponse> =>
    app.inject({
      method, url: path.startsWith('/api') ? path : `/api/v1${path}`,
      ...(body === undefined ? {} : { payload: body as object }),
      headers: { 'x-forwarded-for': o.ip ?? newIp(), ...(o.cookie ? { cookie: o.cookie } : {}), ...o.headers },
    });

  // Сесії кешуються: сервіс надсилає не більше 3 кодів на 15 хвилин.
  const sessions = new Map<string, Promise<string>>();
  const login = (identifier: string) => {
    if (!sessions.has(identifier)) sessions.set(identifier, freshLogin(identifier));
    return sessions.get(identifier)!;
  };
  async function freshLogin(identifier: string): Promise<string> {
    const before = mails.length;
    const { challengeId } = (await call('POST', '/auth/request-code', { identifier })).json();
    const code = mails[before]?.text.match(/\b\d{6}\b/)?.[0];
    if (!code) throw new Error(`no code mailed for ${identifier}`);
    const res = await call('POST', '/auth/verify-code', { challengeId, code });
    if (res.statusCode !== 200) throw new Error(res.body);
    return String(res.headers['set-cookie']).split(';')[0]!;
  }

  const issuer = await login('issuer@example.org');
  await call('POST', '/admin/keys/activate', {}, { cookie: issuer });
  const issue = async (number: string, email = 'anna@example.org', extra: object = {}): Promise<string> => {
    const res = await call('POST', '/admin/certificates', {
      number, documentType: 'school_certificate', holder: { email, fullName: `Ім'я ${email}` }, programme: 'Секретна програма',
      issuedOn: '2026-01-15', documentBase64: pdf(number).toString('base64'), reason: 'Видача', ...extra,
    }, { cookie: issuer });
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().id;
  };
  const setStatus = (id: string, status: string, cookie = issuer) =>
    call('POST', `/admin/certificates/${id}/status`, { status, reason: `Причина: ${status}` }, { cookie });

  return {
    app, deps, root, mails, logs, dir, call, login, newIp, issuer, issue, setStatus, url: url.href,
    verify: (number: string, o: Opts & { captchaToken?: string } = {}) =>
      call('POST', '/verify', { number, ...(o.captchaToken ? { captchaToken: o.captchaToken } : {}) }, o),
    async close() {
      await app.close();
      await Promise.all([deps.db.end(), root.end()]);
      await admin.query(`DROP DATABASE ${name}`);
      await admin.end();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
export type Harness = Awaited<ReturnType<typeof createHarness>>;
