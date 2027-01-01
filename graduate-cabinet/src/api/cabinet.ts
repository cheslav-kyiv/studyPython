import type { FastifyInstance } from 'fastify';
import { withTx } from '../adapters/db.ts';
import type { CertificateState } from '../adapters/qip/port.ts';
import { hashToken, newToken, SHARE_TTL_HOURS, shareState } from '../domain/verification/share-token.ts';
import { ISSUER_NAME } from '../domain/verification/statement.ts';
import { ApiError, enforceLimit, ipKey, loadDocument, requireCertificate, requireUser, sendDocument, verifierView, type Deps } from './context.ts';
import { createTicket } from './tickets.ts';

const idParam = { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } } as const;
type ById = { Params: { id: string } };

export const card = (c: CertificateState) => ({
  id: c.id,
  ...verifierView(c, ISSUER_NAME),
  holder: c.ownerName,
  programme: c.programme,
  level: c.level,
  evidenceUrl: c.evidenceUrl,
  publiclyVerifiable: c.isPublic,
  integrityVerified: c.integrityVerified,
});

const ACCESS_EVENTS = new Set(['FULL_COPY_DOWNLOADED', 'VERIFY_QUERIED', 'SHARE_TOKEN_CREATED', 'SHARE_TOKEN_REVOKED']);

export function cabinetRoutes(app: FastifyInstance, d: Deps) {
  app.get('/api/v1/cabinet/certificates', async (req) => {
    const user = requireUser(req);
    return { certificates: (await d.qip.listByOwner(user.id)).map(card) };
  });

  app.get<ById>('/api/v1/cabinet/certificates/:id', { schema: { params: idParam } }, async (req) => {
    const cert = await requireCertificate(d, requireUser(req), req.params.id, 'certificate:read');
    const [history, log, shares] = await Promise.all([
      d.qip.history(cert.id),
      d.audit.forCertificate(cert.id, 200),
      d.db.query('SELECT * FROM share_tokens WHERE certificate_id = $1 ORDER BY created_at DESC', [cert.id]),
    ]);
    return {
      ...card(cert),
      history,
      accessLog: log.filter((e) => ACCESS_EVENTS.has(e.type)).map((e) => ({
        type: e.type, at: e.at, by: e.actorKind, shareId: e.shareTokenId, via: e.details.via ?? null,
      })),
      shares: shares.rows.map((s) => ({
        id: s.id, scope: s.scope, purpose: s.purpose, label: s.label, createdAt: s.created_at, expiresAt: s.expires_at,
        maxViews: s.max_views, viewCount: s.view_count, downloadCount: s.download_count, lastViewedAt: s.last_viewed_at,
        state: shareState({ expiresAt: s.expires_at, revokedAt: s.revoked_at, maxViews: s.max_views, viewCount: s.view_count }),
      })),
    };
  });

  app.get<ById>('/api/v1/cabinet/certificates/:id/copy', { schema: { params: idParam } }, async (req, reply) => {
    const user = requireUser(req);
    const cert = await requireCertificate(d, user, req.params.id, 'certificate:download_full_copy');
    const file = await loadDocument(d, req, cert);
    // Без запису в журнал копія не видається.
    await d.audit.append({
      type: 'FULL_COPY_DOWNLOADED', certificateId: cert.id, actorKind: user.role, actorId: user.id, ipHash: ipKey(d, req),
      details: { via: 'cabinet', version: cert.version },
    });
    return sendDocument(reply, cert, file);
  });

  app.post<ById & { Body: { scope: string; purpose: string; label?: string; ttlHours: number; maxViews?: number } }>(
    '/api/v1/cabinet/certificates/:id/shares', {
      schema: { params: idParam, body: { type: 'object', required: ['scope', 'purpose', 'ttlHours'], properties: {
        scope: { enum: ['status', 'full_copy'] },
        purpose: { enum: ['employment', 'partnership', 'commission', 'other'] },
        label: { type: 'string', maxLength: 120 },
        ttlHours: { type: 'integer', minimum: SHARE_TTL_HOURS.min, maximum: SHARE_TTL_HOURS.max },
        maxViews: { type: 'integer', minimum: 1, maximum: 1000 },
      } } },
    }, async (req, reply) => {
      const user = requireUser(req);
      const cert = await requireCertificate(d, user, req.params.id, 'certificate:share');
      const { scope, purpose, label = '', ttlHours, maxViews = null } = req.body;
      const token = newToken();
      const share = await withTx(d.db, async (tx) => {
        const { rows } = await tx.query(
          `INSERT INTO share_tokens (certificate_id, created_by, token_hash, scope, purpose, label, expires_at, max_views)
           VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(hours => $7), $8) RETURNING id, expires_at`,
          [cert.id, user.id, hashToken(token), scope, purpose, label, ttlHours, maxViews]);
        await d.audit.append({
          type: 'SHARE_TOKEN_CREATED', certificateId: cert.id, actorKind: 'owner', actorId: user.id, shareTokenId: rows[0].id,
          details: { scope, purpose, ttlHours },
        }, tx);
        return rows[0];
      });
      // Токен у фрагменті URL: браузер не надсилає його серверу, тож він не потрапляє в журнали й Referer.
      return reply.code(201).send({ id: share.id, url: `${d.config.publicOrigin}/s#${token}`, expiresAt: share.expires_at });
    });

  app.delete<ById>('/api/v1/cabinet/shares/:id', { schema: { params: idParam } }, async (req, reply) => {
    const user = requireUser(req);
    await withTx(d.db, async (tx) => {
      const { rows } = await tx.query(
        `UPDATE share_tokens s SET revoked_at = now() FROM certificates c
         WHERE s.id = $1 AND c.id = s.certificate_id AND c.owner_id = $2 AND s.revoked_at IS NULL RETURNING s.certificate_id`,
        [req.params.id, user.id]);
      if (!rows[0]) throw new ApiError(404, 'not_found', 'Посилання не знайдено або вже відкликане.');
      await d.audit.append({ type: 'SHARE_TOKEN_REVOKED', certificateId: rows[0].certificate_id, actorKind: 'owner', actorId: user.id, shareTokenId: req.params.id }, tx);
    });
    return reply.code(204).send();
  });

  app.post<ById & { Body: { message: string } }>('/api/v1/cabinet/certificates/:id/appeals', {
    schema: { params: idParam, body: { type: 'object', required: ['message'], properties: { message: { type: 'string', minLength: 10, maxLength: 4000 } } } },
  }, async (req, reply) => {
    const user = requireUser(req);
    const cert = await requireCertificate(d, user, req.params.id, 'certificate:appeal');
    await enforceLimit(d, `appeal:${user.id}`, 5, 86400);
    const { rows } = await d.db.query('SELECT email FROM users WHERE id = $1', [user.id]);
    const ref = await createTicket(d, req, {
      kind: 'appeal', contactEmail: rows[0].email, claimedNumber: cert.number, message: req.body.message,
      certificateId: cert.id, actorKind: 'owner', actorId: user.id,
    });
    return reply.code(201).send({ ref });
  });
}
