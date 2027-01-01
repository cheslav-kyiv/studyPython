import { existsSync } from 'node:fs';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyServerOptions } from 'fastify';
import { adminRoutes } from './admin.ts';
import { authRoutes, resolveSubject } from './auth.ts';
import { cabinetRoutes } from './cabinet.ts';
import { ApiError, type Deps } from './context.ts';
import { verificationRoutes } from './verification.ts';

const CSP = [
  "default-src 'none'", "script-src 'self' https://challenges.cloudflare.com", 'frame-src https://challenges.cloudflare.com',
  "style-src 'self'", "img-src 'self' data:", "connect-src 'self'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

// Структурований журнал без IP, тіл, cookie та фактичних URL: лише шаблон маршруту.
const serializers = {
  req: (r: any) => ({ method: r.method, route: r.routeOptions?.url ?? 'unmatched' }),
  err: (e: any) => ({ type: e.name, code: e.code, message: e.message, stack: e.stack }),
};

export async function buildApp(d: Deps, opts: { webRoot?: string; logger?: FastifyServerOptions['logger'] } = {}) {
  const base = typeof opts.logger === 'object' ? opts.logger : {};
  const app = Fastify({
    trustProxy: d.config.trustProxy,
    bodyLimit: 64 * 1024,
    logger: opts.logger === false ? false : { ...base, serializers },
  });
  await app.register(cookie);
  app.decorateRequest('subject', null as any);

  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'permissions-policy': 'camera=(), microphone=(), geolocation=()',
      ...(d.config.production ? { 'strict-transport-security': 'max-age=31536000' } : {}),
    });
    req.subject = { kind: 'anonymous' };
    if (!req.url.startsWith('/api/')) return;
    reply.header('cache-control', 'no-store');
    // CSRF: доповнює SameSite=Strict.
    const origin = req.headers.origin;
    if (req.method !== 'GET' && origin && origin !== d.config.publicOrigin) throw new ApiError(403, 'bad_origin', 'Запит з іншого сайту відхилено.');
    req.subject = await resolveSubject(d, req);
  });

  app.setErrorHandler((err: FastifyError | ApiError, req, reply) => {
    if (err instanceof ApiError) {
      if (typeof err.extra.retryAfter === 'number') reply.header('retry-after', err.extra.retryAfter);
      return reply.code(err.status).send({ error: { code: err.code, message: err.message, ...err.extra } });
    }
    const status = err.statusCode ?? 500;
    if (status >= 500) {
      req.log.error({ err });
      return reply.code(500).send({ error: { code: 'internal', message: 'Внутрішня помилка сервісу.' } });
    }
    return reply.code(status).send({ error: { code: 'bad_request', message: 'Некоректний запит.', field: err.validation?.[0]?.instancePath || undefined } });
  });

  app.get('/healthz', async () => {
    await d.db.query('SELECT 1');
    return { ok: true };
  });
  verificationRoutes(app, d);
  authRoutes(app, d);
  cabinetRoutes(app, d);
  adminRoutes(app, d);

  const hasWeb = opts.webRoot !== undefined && existsSync(opts.webRoot);
  if (hasWeb) {
    await app.register(fastifyStatic, { root: opts.webRoot! });
    for (const path of ['/cabinet', '/s', '/staff']) app.get(path, (_req, reply) => reply.sendFile('index.html'));
  }
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: 'not_found', message: 'Сторінку не знайдено.' } }));
  return app;
}
