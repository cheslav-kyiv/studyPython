import { resolve } from 'node:path';
import { turnstile } from './adapters/captcha.ts';
import { IssuerSigner } from './adapters/crypto.ts';
import { createPool, runtimeRoleIsSafe } from './adapters/db.ts';
import { consoleMailer, smtpMailer } from './adapters/mailer.ts';
import { localAuditTrail, localQipReadModel } from './adapters/qip/local.ts';
import { RateLimiter } from './adapters/rate-limit.ts';
import { DocumentStorage } from './adapters/storage.ts';
import { buildApp } from './api/app.ts';
import type { Deps } from './api/context.ts';
import { loadConfig, type Config } from './config.ts';

export function createDeps(config: Config): Deps {
  const db = createPool(config.databaseUrl, config.dbRole);
  return {
    config, db,
    qip: localQipReadModel(db),
    audit: localAuditTrail(db),
    storage: new DocumentStorage(config.storageDir, config.storageKey),
    signer: new IssuerSigner(config.issuerSigningKey),
    limiter: new RateLimiter(db),
    mailer: config.smtpUrl ? smtpMailer(config.smtpUrl, config.mailFrom) : consoleMailer,
    captcha: config.turnstile && turnstile(config.turnstile.siteKey, config.turnstile.secret),
  };
}

if (import.meta.main) {
  const config = loadConfig(process.env);
  const deps = createDeps(config);
  deps.db.on('error', (e) => console.error(JSON.stringify({ event: 'db_pool_error', code: (e as any).code })));
  const app = await buildApp(deps, { webRoot: resolve(import.meta.dirname, '../dist/web') });
  if (!(await runtimeRoleIsSafe(deps.db))) {
    if (config.production) throw new Error('DATABASE_URL role can rewrite audit_logs. Use a login that is only a member of gc_api.');
    app.log.warn('DB login can rewrite audit_logs: acceptable for development only');
  }
  if (!deps.captcha) app.log.warn('Turnstile is not configured: suspicious clients get 429 instead of a captcha');
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => void app.close().then(() => deps.db.end()));
  await app.listen({ port: config.port, host: config.host });
}
