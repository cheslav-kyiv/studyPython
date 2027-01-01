import type { FastifyInstance, FastifyRequest } from 'fastify';
import { withTx } from '../adapters/db.ts';
import { maskCertificateNumber, parseCertificateNumber } from '../domain/verification/certificate-number.ts';
import { canCertificate, type ShareScope } from '../domain/verification/policy.ts';
import { hashToken, isTokenShape } from '../domain/verification/share-token.ts';
import { ISSUER_NAME } from '../domain/verification/statement.ts';
import { ApiError, enforceLimit, ipKey, loadDocument, sendDocument, tooMany, verifierView, type Deps } from './context.ts';
import { createTicket } from './tickets.ts';

const WINDOW = 600;
const notConfirmed = () =>
  new ApiError(404, 'not_confirmed', 'Запис не підтверджено. Перевірте номер або надішліть звернення.');
const shareUnavailable = () =>
  new ApiError(404, 'share_unavailable', 'Посилання недійсне, відкликане або строк його дії минув.');

export function verificationRoutes(app: FastifyInstance, d: Deps) {
  const { limits } = d.config;

  app.get('/api/v1/config', async () => ({
    captchaSiteKey: d.captcha?.siteKey ?? null,
    supportEmail: d.config.supportEmail,
    issuer: ISSUER_NAME,
  }));

  app.get('/api/v1/issuer-keys', async () => {
    const { rows } = await d.db.query('SELECT kid, public_key, status, activated_at, retired_at FROM issuer_keys ORDER BY activated_at');
    return { keys: rows.map((r) => ({ kid: r.kid, algorithm: 'Ed25519', publicKeySpki: r.public_key, status: r.status, activatedAt: r.activated_at, retiredAt: r.retired_at })) };
  });

  async function guardEnumeration(req: FastifyRequest, ip: string, captchaToken?: string) {
    const hits = await d.limiter.hit(`verify:${ip}`, WINDOW);
    if (hits > limits.verifyHard) {
      req.log.warn({ event: 'verify_rate_limited', ipHash: ip });
      throw tooMany(WINDOW);
    }
    const suspicious =
      hits > limits.verifySoft ||
      (await d.limiter.peek(`miss:${ip}`, WINDOW)) >= limits.missSoft ||
      // Розподілений перебір. Без капчі це правило заблокувало б усіх, тому діє лише з нею.
      (d.captcha !== undefined && (await d.limiter.peek('miss:all', WINDOW)) >= limits.globalMiss);
    if (!suspicious) return;
    if (!d.captcha) throw tooMany(WINDOW);
    if (!captchaToken || !(await d.captcha.verify(captchaToken, req.ip))) {
      throw new ApiError(403, 'captcha_required', 'Підтвердіть, що ви не робот.');
    }
  }

  // POST, щоб номери не осідали в журналах URL та історії браузера.
  app.post<{ Body: { number: string; captchaToken?: string } }>('/api/v1/verify', {
    schema: { body: { type: 'object', required: ['number'], properties: { number: { type: 'string', maxLength: 64 }, captchaToken: { type: 'string', maxLength: 4096 } } } },
  }, async (req) => {
    const ip = ipKey(d, req);
    await guardEnumeration(req, ip, req.body.captchaToken);
    const number = parseCertificateNumber(req.body.number);
    if (!number) throw new ApiError(400, 'invalid_format', 'Номер має вигляд: серія-номер/ММРРРР.');

    const cert = await d.qip.findByNumber(number);
    if (cert && !cert.integrityVerified) req.log.error({ event: 'integrity_check_failed', certificateId: cert.id });
    // Неіснуючий, прихований і пошкоджений записи дають ту саму відповідь; справжня причина є лише в журналі.
    const visible = cert !== null && cert.isPublic && cert.integrityVerified;
    await d.audit.append({
      type: 'VERIFY_QUERIED', certificateId: cert?.id ?? null, actorKind: 'verifier', ipHash: ip,
      details: { via: 'number', number: maskCertificateNumber(number), confirmed: visible },
    });
    if (!visible) {
      await Promise.all([d.limiter.hit(`miss:${ip}`, WINDOW), d.limiter.hit('miss:all', WINDOW)]);
      throw notConfirmed();
    }
    return verifierView(cert, ISSUER_NAME);
  });

  const shareBody = {
    schema: { body: { type: 'object', required: ['token'], properties: { token: { type: 'string', maxLength: 64 } } } },
  };
  /** Атомарно перевіряє чинність токена й збільшує лічильник. */
  async function useShare(req: FastifyRequest, token: string, counter: 'view_count' | 'download_count', scope?: ShareScope) {
    await enforceLimit(d, `share:${ipKey(d, req)}`, 60, WINDOW);
    if (!isTokenShape(token)) throw shareUnavailable();
    // Читаємо до транзакції: друге з'єднання всередині неї могло б вичерпати пул.
    const known = await d.db.query('SELECT certificate_id FROM share_tokens WHERE token_hash = $1', [hashToken(token)]);
    const cert = known.rows[0] && (await d.qip.findById(known.rows[0].certificate_id));
    if (!cert || !cert.integrityVerified) throw shareUnavailable();
    return withTx(d.db, async (tx) => {
      const { rows } = await tx.query(
        `UPDATE share_tokens SET ${counter} = ${counter} + 1, last_viewed_at = now()
         WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()
           AND (max_views IS NULL OR ${counter} < max_views) AND ($2::text IS NULL OR scope = $2)
         RETURNING id, certificate_id, scope, expires_at`, [hashToken(token), scope ?? null]);
      const share = rows[0];
      if (!share) throw shareUnavailable();
      const subject = { kind: 'share', certificateId: share.certificate_id, scope: share.scope as ShareScope } as const;
      const canDownload = canCertificate(subject, 'certificate:download_full_copy', cert);
      if (counter === 'download_count' && !canDownload) {
        throw new ApiError(403, 'copy_not_allowed', 'Копія недоступна: поточний статус документа цього не дозволяє.');
      }
      const file = counter === 'download_count' ? await loadDocument(d, req, cert) : null;
      await d.audit.append({
        type: file ? 'FULL_COPY_DOWNLOADED' : 'VERIFY_QUERIED', certificateId: cert.id, actorKind: 'verifier',
        shareTokenId: share.id, ipHash: ipKey(d, req), details: { via: 'share_token', version: cert.version },
      }, tx);
      return { cert, share, canDownload, file };
    });
  }

  app.post<{ Body: { token: string } }>('/api/v1/share/view', shareBody, async (req) => {
    const { cert, share, canDownload } = await useShare(req, req.body.token, 'view_count');
    return {
      ...verifierView(cert, ISSUER_NAME),
      programme: cert.programme,
      level: cert.level,
      share: { scope: share.scope, expiresAt: share.expires_at, canDownload },
    };
  });

  app.post<{ Body: { token: string } }>('/api/v1/share/copy', shareBody, async (req, reply) => {
    const { cert, file } = await useShare(req, req.body.token, 'download_count', 'full_copy');
    return sendDocument(reply, cert, file!);
  });

  app.post<{ Body: { contactEmail: string; number?: string; message: string } }>('/api/v1/tickets', {
    schema: { body: { type: 'object', required: ['contactEmail', 'message'], properties: {
      contactEmail: { type: 'string', maxLength: 254, pattern: '^[^\\s@<>,;]+@[^\\s@<>,;]+\\.[^\\s@<>,;]+$' },
      number: { type: 'string', maxLength: 64 },
      message: { type: 'string', minLength: 10, maxLength: 4000 },
    } } },
  }, async (req, reply) => {
    await enforceLimit(d, `ticket:${ipKey(d, req)}`, 5, 3600);
    const ref = await createTicket(d, req, {
      kind: 'verification', contactEmail: req.body.contactEmail, claimedNumber: req.body.number ?? null, message: req.body.message,
      actorKind: 'verifier',
    });
    return reply.code(201).send({ ref });
  });
}
