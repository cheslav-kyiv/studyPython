import { ISSUER_NAME } from '../../domain/verification/statement.ts';
import { effectiveStatus } from '../../domain/verification/status.ts';
import { verifyStatement } from '../crypto.ts';
import type { Db } from '../db.ts';
import type { AuditRecord, AuditTrail, CertificateState, QipReadModel } from './port.ts';

/**
 * Локальна реалізація порту QIP поверх власної БД модуля.
 * Коли з'явиться мережевий контракт QIP, замінюється цей файл, а не решта системи.
 */
const SELECT_STATE = `
  SELECT c.*, u.full_name, d.storage_key, d.media_type, d.sha256, d.expires_on, d.signature, d.kid, k.public_key
  FROM certificates c
  JOIN users u ON u.id = c.owner_id
  JOIN certificate_documents d ON d.certificate_id = c.id AND d.version = c.current_version
  JOIN issuer_keys k ON k.kid = d.kid`;

function toState(r: any): CertificateState {
  const statement = {
    number: r.number, documentType: r.document_type, issuer: ISSUER_NAME, issuedOn: r.issued_on,
    expiresOn: r.expires_on, version: r.current_version, documentSha256: r.sha256,
  };
  return {
    id: r.id, number: r.number, documentType: r.document_type, ownerId: r.owner_id, ownerName: r.full_name,
    programme: r.programme, level: r.level, issuedOn: r.issued_on, expiresOn: r.expires_on, evidenceUrl: r.evidence_url,
    storedStatus: r.status, status: effectiveStatus(r.status, r.expires_on), isPublic: r.is_public,
    version: r.current_version, storageKey: r.storage_key, mediaType: r.media_type, sha256: r.sha256, signature: r.signature, kid: r.kid,
    integrityVerified: verifyStatement(statement, r.signature, r.public_key),
  };
}

export function localQipReadModel(db: Db): QipReadModel {
  const one = async (where: string, value: string) => {
    const { rows } = await db.query(`${SELECT_STATE} WHERE ${where} = $1`, [value]);
    return rows[0] ? toState(rows[0]) : null;
  };
  return {
    findByNumber: (number) => one('c.number', number),
    findById: (id) => one('c.id', id),
    async listByOwner(ownerId) {
      const { rows } = await db.query(`${SELECT_STATE} WHERE c.owner_id = $1 ORDER BY c.issued_on DESC, c.number`, [ownerId]);
      return rows.map(toState);
    },
    async listAll() {
      const { rows } = await db.query(`${SELECT_STATE} ORDER BY c.created_at, c.number`);
      return rows.map(toState);
    },
    async history(certificateId) {
      const { rows } = await db.query('SELECT * FROM certificate_events WHERE certificate_id = $1 ORDER BY id', [certificateId]);
      return rows.map((r) => ({
        type: r.type, fromStatus: r.from_status, toStatus: r.to_status, version: r.version, reason: r.reason, at: r.created_at,
      }));
    },
  };
}

const toRecord = (r: any): AuditRecord => ({
  seq: r.seq, at: r.created_at, type: r.type, certificateId: r.certificate_id, actorKind: r.actor_kind, actorId: r.actor_id,
  shareTokenId: r.share_token_id, ipHash: r.ip_hash, details: r.details, hash: r.hash,
});

export function localAuditTrail(db: Db): AuditTrail {
  return {
    async append(e, tx = db) {
      // seq, created_at, prev_hash і hash виставляє тригер gc_audit_chain.
      await tx.query(
        `INSERT INTO audit_logs (type, certificate_id, actor_kind, actor_id, share_token_id, ip_hash, details)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [e.type, e.certificateId ?? null, e.actorKind, e.actorId ?? null, e.shareTokenId ?? null, e.ipHash ?? null, e.details ?? {}],
      );
    },
    async forCertificate(certificateId, limit) {
      const { rows } = await db.query('SELECT * FROM audit_logs WHERE certificate_id = $1 ORDER BY seq DESC LIMIT $2', [certificateId, limit]);
      return rows.map(toRecord);
    },
    async page(afterSeq, limit) {
      const { rows } = await db.query('SELECT * FROM audit_logs WHERE seq > $1 ORDER BY seq LIMIT $2', [afterSeq, limit]);
      return rows.map(toRecord);
    },
    async integrity() {
      const { rows } = await db.query(`
        SELECT gc_audit_first_broken() AS broken,
               (SELECT seq FROM audit_logs ORDER BY seq DESC LIMIT 1) AS seq,
               (SELECT hash FROM audit_logs ORDER BY seq DESC LIMIT 1) AS hash`);
      return { intact: rows[0].broken === null, firstBrokenSeq: rows[0].broken, headSeq: rows[0].seq ?? 0, headHash: rows[0].hash };
    },
  };
}
