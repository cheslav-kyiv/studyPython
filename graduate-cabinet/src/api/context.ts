import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Captcha } from '../adapters/captcha.ts';
import { hmac, sha256, type IssuerSigner } from '../adapters/crypto.ts';
import type { Db } from '../adapters/db.ts';
import type { Mailer } from '../adapters/mailer.ts';
import type { AuditTrail, CertificateState, QipReadModel } from '../adapters/qip/port.ts';
import { ipBucket, secondsToNextWindow, type RateLimiter } from '../adapters/rate-limit.ts';
import type { DocumentStorage } from '../adapters/storage.ts';
import type { Config } from '../config.ts';
import { canCertificate, canRole, type CertificateAction, type RoleAction, type Subject } from '../domain/verification/policy.ts';

export interface Deps {
  config: Config;
  db: Db;
  qip: QipReadModel;
  audit: AuditTrail;
  storage: DocumentStorage;
  signer: IssuerSigner;
  limiter: RateLimiter;
  mailer: Mailer;
  captcha: Captcha | undefined;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export type UserSubject = Extract<Subject, { kind: 'user' }>;
declare module 'fastify' {
  interface FastifyRequest { subject: Subject }
}

export const ipKey = (d: Deps, req: FastifyRequest) => hmac(d.config.appSecret, 'ip', ipBucket(req.ip)).slice(0, 32);

export function requireUser(req: FastifyRequest): UserSubject {
  if (req.subject.kind !== 'user') throw new ApiError(401, 'unauthenticated', 'Потрібен вхід у кабінет.');
  return req.subject;
}

export function requireRole(req: FastifyRequest, action: RoleAction): UserSubject {
  const user = requireUser(req);
  if (!canRole(user, action)) throw new ApiError(403, 'forbidden', 'Недостатньо прав для цієї дії.');
  return user;
}

/** Чужий і неіснуючий сертифікат не розрізняються: обидва 404. */
export async function requireCertificate(d: Deps, subject: Subject, id: string, action: CertificateAction): Promise<CertificateState> {
  const cert = await d.qip.findById(id);
  if (!cert || !canCertificate(subject, action, cert)) throw new ApiError(404, 'not_found', 'Запис не знайдено.');
  return cert;
}

export async function enforceLimit(d: Deps, bucket: string, max: number, windowSec: number) {
  if ((await d.limiter.hit(bucket, windowSec)) > max) throw tooMany(windowSec);
}
export const tooMany = (windowSec: number) =>
  new ApiError(429, 'rate_limited', 'Забагато запитів. Спробуйте пізніше.', { retryAfter: secondsToNextWindow(windowSec) });

/** Розшифровує копію та звіряє її з підписаним хешем перед видачею. */
export async function loadDocument(d: Deps, req: FastifyRequest, cert: CertificateState): Promise<Buffer> {
  const file = await d.storage.get(cert.storageKey).catch(() => null);
  if (!file || sha256(file) !== cert.sha256 || !cert.integrityVerified) {
    req.log.error({ event: 'integrity_check_failed', certificateId: cert.id }, 'document withheld');
    throw new ApiError(503, 'document_unavailable', 'Копія тимчасово недоступна. Зверніться до підтримки.');
  }
  return file;
}

const EXTENSION: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };

export const sendDocument = (reply: FastifyReply, cert: CertificateState, file: Buffer) =>
  reply
    .header('content-type', cert.mediaType)
    .header('content-disposition', `attachment; filename="${cert.number.replace(/[^A-Z0-9-]/g, '_')}_v${cert.version}.${EXTENSION[cert.mediaType]}"`)
    .send(file);

/** Мінімальний набір для перевіряльника. Білий список: нові поля CertificateState сюди не потраплять самі. */
export const verifierView = (c: CertificateState, issuer: string) => ({
  number: c.number,
  status: c.status,
  documentType: c.documentType,
  issuer,
  issuedOn: c.issuedOn,
  expiresOn: c.expiresOn,
  version: c.version,
  integrity: { sha256: c.sha256, signature: c.signature, kid: c.kid },
});
