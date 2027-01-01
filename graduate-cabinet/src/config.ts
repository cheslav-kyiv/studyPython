export interface Config {
  production: boolean;
  port: number;
  host: string;
  publicOrigin: string;
  /** IP/CIDR довірених проксі через кому, або false. */
  trustProxy: string | false;
  databaseUrl: string;
  dbRole: string | undefined;
  appSecret: string;
  storageDir: string;
  storageKey: Buffer;
  issuerSigningKey: string;
  supportEmail: string;
  smtpUrl: string | undefined;
  mailFrom: string;
  turnstile: { siteKey: string; secret: string } | undefined;
  limits: { verifySoft: number; verifyHard: number; missSoft: number; globalMiss: number };
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const need = (name: string) => {
    const v = env[name];
    if (!v) throw new Error(`Missing environment variable ${name}`);
    return v;
  };
  const int = (name: string, fallback: number) => {
    const n = Number(env[name] || fallback);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`);
    return n;
  };
  const production = env.NODE_ENV === 'production';
  const publicOrigin = new URL(need('PUBLIC_ORIGIN')).origin;
  const appSecret = need('APP_SECRET');
  const storageKey = Buffer.from(need('STORAGE_KEY'), 'base64');
  if (appSecret.length < 32) throw new Error('APP_SECRET must be at least 32 characters');
  if (storageKey.length !== 32) throw new Error('STORAGE_KEY must be 32 bytes in base64');
  if (production && !publicOrigin.startsWith('https://')) throw new Error('PUBLIC_ORIGIN must be https in production');
  if (production && !env.SMTP_URL) throw new Error('SMTP_URL is required in production: login codes must not go to the log');
  if (Boolean(env.TURNSTILE_SITE_KEY) !== Boolean(env.TURNSTILE_SECRET)) throw new Error('Set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET');
  const supportEmail = env.SUPPORT_EMAIL || 'tourguidesua@gmail.com';
  return {
    production, publicOrigin, appSecret, storageKey, supportEmail,
    port: int('PORT', 3000),
    host: env.HOST || '127.0.0.1',
    trustProxy: env.TRUST_PROXY || false,
    databaseUrl: need('DATABASE_URL'),
    dbRole: env.DB_ROLE || undefined,
    storageDir: env.STORAGE_DIR || 'var/documents',
    issuerSigningKey: need('ISSUER_SIGNING_KEY'),
    smtpUrl: env.SMTP_URL || undefined,
    mailFrom: env.MAIL_FROM || supportEmail,
    turnstile: env.TURNSTILE_SITE_KEY ? { siteKey: env.TURNSTILE_SITE_KEY, secret: env.TURNSTILE_SECRET! } : undefined,
    limits: {
      verifySoft: int('VERIFY_SOFT_LIMIT', 8),
      verifyHard: int('VERIFY_HARD_LIMIT', 30),
      missSoft: int('VERIFY_MISS_LIMIT', 4),
      globalMiss: int('VERIFY_GLOBAL_MISS_LIMIT', 200),
    },
  };
}
