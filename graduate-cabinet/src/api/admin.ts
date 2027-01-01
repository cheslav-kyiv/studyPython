import type { FastifyInstance } from 'fastify';
import { withTx } from '../adapters/db.ts';
import type { AuditRecord } from '../adapters/qip/port.ts';
import type { StoredStatus } from '../domain/verification/status.ts';
import { card } from './cabinet.ts';
import { ApiError, requireCertificate, requireRole, type Deps } from './context.ts';
import { activateConfiguredKey, addVersion, changeHolderEmail, changeStatus, changeVisibility, issueCertificate, retireKey, type IssueInput } from './registry.ts';

const uuidParam = { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } } as const;
const reason = { type: 'string', pattern: '\\S', minLength: 3, maxLength: 1000 } as const;
const documentBase64 = { type: 'string', minLength: 8, maxLength: 14_000_000 } as const;
const email = { type: 'string', maxLength: 254, pattern: '^[^\\s@<>,;]+@[^\\s@<>,;]+\\.[^\\s@<>,;]+$' } as const;
const date = { type: 'string', format: 'date' } as const;
const BODY_LIMIT = 15 * 1024 * 1024;
type ById = { Params: { id: string } };

const pageQuery = {
  type: 'object', properties: { after: { type: 'integer', minimum: 0, default: 0 }, limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 } },
} as const;
type Page = { Querystring: { after: number; limit: number } };

/** Захист від формул при відкритті CSV у табличному редакторі. */
const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

export function adminRoutes(app: FastifyInstance, d: Deps) {
  // ── Емітент: ГС «ВАГ» ──
  app.get('/api/v1/admin/certificates', async (req) => {
    requireRole(req, 'certificate:issue');
    return { certificates: (await d.qip.listAll()).reverse().map((c) => ({
      id: c.id, number: c.number, documentType: c.documentType, holder: c.ownerName, programme: c.programme, issuedOn: c.issuedOn, status: c.status,
    })) };
  });
  app.get<ById>('/api/v1/admin/certificates/:id', { schema: { params: uuidParam } }, async (req) => {
    const cert = await requireCertificate(d, requireRole(req, 'certificate:issue'), req.params.id, 'certificate:read');
    const [history, holder] = await Promise.all([d.qip.history(cert.id), d.db.query('SELECT email FROM users WHERE id = $1', [cert.ownerId])]);
    return { ...card(cert), storedStatus: cert.storedStatus, holderEmail: holder.rows[0].email, history };
  });
  app.post<ById & { Body: { email: string } }>('/api/v1/admin/certificates/:id/holder-email', {
    schema: { params: uuidParam, body: { type: 'object', required: ['email'], properties: { email } } },
  }, async (req, reply) => {
    await changeHolderEmail(d, requireRole(req, 'certificate:issue'), req.params.id, req.body.email);
    return reply.code(204).send();
  });
  app.post<{ Body: IssueInput }>('/api/v1/admin/certificates', {
    bodyLimit: BODY_LIMIT,
    schema: { body: { type: 'object', required: ['number', 'documentType', 'holder', 'programme', 'issuedOn', 'documentBase64', 'reason'], properties: {
      number: { type: 'string', maxLength: 64 },
      documentType: { enum: ['school_certificate', 'qualification_record'] },
      holder: { type: 'object', required: ['email', 'fullName'], properties: {
        email,
        fullName: { type: 'string', pattern: '\\S', maxLength: 200 } } },
      programme: { type: 'string', pattern: '\\S', maxLength: 300 },
      level: { type: 'string', maxLength: 100 },
      issuedOn: date, expiresOn: date,
      evidenceUrl: { type: 'string', maxLength: 2000, format: 'uri', pattern: '^https://' },
      publiclyVerifiable: { type: 'boolean' },
      documentBase64, reason,
    } } },
    onRequest: async (req) => void requireRole(req, 'certificate:issue'), // до читання великого тіла
  }, async (req, reply) => {
    const id = await issueCertificate(d, requireRole(req, 'certificate:issue'), req.body);
    return reply.code(201).send({ id });
  });

  app.post<ById & { Body: { status: StoredStatus; reason: string } }>('/api/v1/admin/certificates/:id/status', {
    schema: { params: uuidParam, body: { type: 'object', required: ['status', 'reason'], properties: { status: { enum: ['active', 'suspended', 'revoked'] }, reason } } },
  }, async (req, reply) => {
    await changeStatus(d, requireRole(req, 'certificate:change_status'), req.params.id, req.body.status, req.body.reason);
    return reply.code(204).send();
  });

  app.post<ById & { Body: { public: boolean; reason: string } }>('/api/v1/admin/certificates/:id/visibility', {
    schema: { params: uuidParam, body: { type: 'object', required: ['public', 'reason'], properties: { public: { type: 'boolean' }, reason } } },
  }, async (req, reply) => {
    await changeVisibility(d, requireRole(req, 'certificate:change_status'), req.params.id, req.body.public, req.body.reason);
    return reply.code(204).send();
  });

  app.post<ById & { Body: { documentBase64: string; expiresOn?: string; reason: string } }>('/api/v1/admin/certificates/:id/versions', {
    bodyLimit: BODY_LIMIT,
    schema: { params: uuidParam, body: { type: 'object', required: ['documentBase64', 'reason'], properties: { documentBase64, expiresOn: date, reason } } },
    onRequest: async (req) => void requireRole(req, 'certificate:issue'),
  }, async (req, reply) => {
    const version = await addVersion(d, requireRole(req, 'certificate:issue'), req.params.id, req.body);
    return reply.code(201).send({ version });
  });

  app.get('/api/v1/admin/export.csv', async (req, reply) => {
    const user = requireRole(req, 'registry:export');
    const all = await d.qip.listAll();
    await d.audit.append({ type: 'REGISTRY_EXPORTED', actorKind: 'issuer', actorId: user.id, details: { rows: all.length } });
    const head = ['id', 'number', 'document_type', 'holder', 'programme', 'level', 'issued_on', 'expires_on', 'status', 'version', 'sha256'];
    const lines = all.map((c) => [c.id, c.number, c.documentType, c.ownerName, c.programme, c.level, c.issuedOn, c.expiresOn, c.status, c.version, c.sha256].map(csvCell).join(','));
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="vag-registry.csv"')
      .send('\uFEFF' + [head.join(','), ...lines].join('\r\n') + '\r\n');
  });

  app.get<Page>('/api/v1/admin/audit', { schema: { querystring: pageQuery } }, async (req) => {
    requireRole(req, 'audit:read_full');
    return { events: await d.audit.page(req.query.after, req.query.limit) };
  });

  app.get('/api/v1/admin/keys', async (req) => {
    requireRole(req, 'keys:manage');
    const { rows } = await d.db.query('SELECT status FROM issuer_keys WHERE kid = $1', [d.signer.kid]);
    return { kid: d.signer.kid, status: rows[0]?.status ?? 'not_activated' };
  });
  app.post('/api/v1/admin/keys/activate', async (req) => {
    await activateConfiguredKey(d, requireRole(req, 'keys:manage'));
    return { kid: d.signer.kid };
  });
  app.post<{ Params: { kid: string } }>('/api/v1/admin/keys/:kid/retire', async (req, reply) => {
    await retireKey(d, requireRole(req, 'keys:manage'), req.params.kid);
    return reply.code(204).send();
  });

  app.get('/api/v1/admin/tickets', async (req) => {
    requireRole(req, 'tickets:manage');
    const { rows } = await d.db.query('SELECT * FROM tickets ORDER BY created_at DESC LIMIT 500');
    return { tickets: rows.map((t) => ({
      ref: t.ref, kind: t.kind, certificateId: t.certificate_id, contactEmail: t.contact_email, claimedNumber: t.claimed_number,
      message: t.message, status: t.status, resolution: t.resolution, createdAt: t.created_at, closedAt: t.closed_at,
    })) };
  });
  app.post<{ Params: { ref: string }; Body: { status: 'resolved' | 'rejected'; resolution: string } }>('/api/v1/admin/tickets/:ref/close', {
    schema: { body: { type: 'object', required: ['status', 'resolution'], properties: { status: { enum: ['resolved', 'rejected'] }, resolution: reason } } },
  }, async (req, reply) => {
    const user = requireRole(req, 'tickets:manage');
    await withTx(d.db, async (tx) => {
      const { rows } = await tx.query(
        `UPDATE tickets SET status = $2, resolution = $3, closed_at = now() WHERE ref = $1 AND status = 'open' RETURNING certificate_id`,
        [req.params.ref, req.body.status, req.body.resolution]);
      if (!rows[0]) throw new ApiError(404, 'not_found', 'Відкрите звернення не знайдено.');
      await d.audit.append({ type: 'TICKET_CLOSED', certificateId: rows[0].certificate_id, actorKind: 'issuer', actorId: user.id, details: { ref: req.params.ref, status: req.body.status } }, tx);
    });
    return reply.code(204).send();
  });

  // ── Технічний оператор: знеособлені дані, лише читання ──
  app.get<Page>('/api/v1/ops/audit', { schema: { querystring: pageQuery } }, async (req) => {
    requireRole(req, 'audit:read_technical');
    const technical = ({ seq, at, type, actorKind, hash }: AuditRecord) => ({ seq, at, type, actorKind, hash });
    return { events: (await d.audit.page(req.query.after, req.query.limit)).map(technical) };
  });
  app.get('/api/v1/ops/audit/integrity', async (req) => {
    requireRole(req, 'audit:read_technical');
    return d.audit.integrity();
  });
  app.get('/api/v1/ops/metrics', async (req) => {
    requireRole(req, 'ops:metrics');
    const { rows } = await d.db.query(`
      SELECT (SELECT count(*) FROM certificates) AS certificates,
             (SELECT count(*) FROM tickets WHERE status = 'open') AS "openTickets",
             (SELECT count(*) FROM audit_logs WHERE type = 'VERIFY_QUERIED' AND created_at > now() - interval '24 hours') AS "verifications24h",
             (SELECT count(*) FROM audit_logs WHERE type = 'VERIFY_QUERIED' AND NOT (details->>'confirmed')::boolean AND created_at > now() - interval '24 hours') AS "unconfirmed24h"`);
    return rows[0];
  });
}
