import type { Deps, UserSubject } from './context.ts';
import { ApiError } from './context.ts';
import { sha256 } from '../adapters/crypto.ts';
import { withTx, type Tx } from '../adapters/db.ts';
import { parseCertificateNumber } from '../domain/verification/certificate-number.ts';
import { ISSUER_NAME, type IssuerStatement } from '../domain/verification/statement.ts';
import { canTransition, type DocumentType, type StoredStatus } from '../domain/verification/status.ts';

/** Команди емітента (ГС «ВАГ»). Повторно захищені тригерами БД, див. migrations/001_init.sql. */
export interface IssueInput {
  number: string;
  documentType: DocumentType;
  holder: { email: string; fullName: string };
  programme: string;
  level?: string;
  issuedOn: string;
  expiresOn?: string;
  evidenceUrl?: string;
  publiclyVerifiable?: boolean;
  documentBase64: string;
  reason: string;
}

/** Тип визначаємо за вмістом, а не за назвою чи заявою клієнта. */
const SIGNATURES: [string, string][] = [['255044462d', 'application/pdf'], ['ffd8ff', 'image/jpeg'], ['89504e470d0a1a0a', 'image/png']];
interface Original { data: Buffer; mediaType: string }

function decodeDocument(base64: string): Original {
  const data = Buffer.from(base64, 'base64');
  const head = data.subarray(0, 8).toString('hex');
  const mediaType = SIGNATURES.find(([magic]) => head.startsWith(magic))?.[1];
  if (!mediaType) throw new ApiError(400, 'invalid_document', 'Файл має бути у форматі PDF, JPEG або PNG.');
  return { data, mediaType };
}

const checkDates = (issuedOn: string, expiresOn: string | undefined) => {
  if (expiresOn && expiresOn < issuedOn) throw new ApiError(400, 'invalid_dates', 'Строк дії не може закінчуватися до дати видачі.');
};

async function addDocument(d: Deps, tx: Tx, certificateId: string, file: { storageKey: string; mediaType: string }, reason: string, s: IssuerStatement) {
  const { rows } = await tx.query(`SELECT 1 FROM issuer_keys WHERE kid = $1 AND status = 'active'`, [d.signer.kid]);
  if (!rows[0]) throw new ApiError(409, 'signing_key_inactive', 'Ключ підпису не активовано емітентом.');
  await tx.query(
    `INSERT INTO certificate_documents (certificate_id, version, storage_key, media_type, sha256, expires_on, signature, kid, reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [certificateId, s.version, file.storageKey, file.mediaType, s.documentSha256, s.expiresOn, d.signer.sign(s), d.signer.kid, reason]);
}

/** Файл зберігається до транзакції; якщо вона не вдалася, файл прибираємо. */
async function withStored<T>(d: Deps, data: Buffer, fn: (key: string) => Promise<T>): Promise<T> {
  const key = await d.storage.put(data);
  try {
    return await fn(key);
  } catch (e) {
    await d.storage.discard(key);
    throw e;
  }
}

export async function issueCertificate(d: Deps, actor: UserSubject, input: IssueInput): Promise<string> {
  const number = parseCertificateNumber(input.number);
  if (!number) throw new ApiError(400, 'invalid_format', 'Номер має вигляд: серія-номер/ММРРРР.');
  checkDates(input.issuedOn, input.expiresOn);
  const doc = decodeDocument(input.documentBase64);
  return withStored(d, doc.data, (storageKey) => withTx(d.db, async (tx) => {
    const email = input.holder.email.trim();
    await tx.query(`INSERT INTO users (email, full_name, role) VALUES ($1, $2, 'owner') ON CONFLICT (lower(email)) DO NOTHING`, [email, input.holder.fullName]);
    const holder = (await tx.query('SELECT id, role, full_name FROM users WHERE lower(email) = lower($1)', [email])).rows[0];
    if (holder.role !== 'owner') throw new ApiError(409, 'holder_is_staff', 'Ця пошта належить службовому обліковому запису.');
    // Інше ПІБ на тій самій пошті означає помилку введення або спільну скриньку: чужа копія не має потрапити в цей кабінет.
    if (holder.full_name !== input.holder.fullName) throw new ApiError(409, 'holder_name_mismatch', 'Ця пошта вже зареєстрована з іншим ПІБ.');
    const { rows } = await tx.query(
      `INSERT INTO certificates (number, document_type, owner_id, programme, level, issued_on, evidence_url, is_public)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [number, input.documentType, holder.id, input.programme, input.level ?? null, input.issuedOn, input.evidenceUrl ?? null, input.publiclyVerifiable ?? true],
    ).catch((e) => {
      if (e.code === '23505') throw new ApiError(409, 'number_taken', 'Сертифікат із таким номером уже існує.');
      throw e;
    });
    const id: string = rows[0].id;
    await addDocument(d, tx, id, { storageKey, mediaType: doc.mediaType }, input.reason, {
      number, documentType: input.documentType, issuer: ISSUER_NAME, issuedOn: input.issuedOn, expiresOn: input.expiresOn ?? null,
      version: 1, documentSha256: sha256(doc.data),
    });
    await d.audit.append({ type: 'CERTIFICATE_ISSUED', certificateId: id, actorKind: 'issuer', actorId: actor.id, details: { documentType: input.documentType } }, tx);
    return id;
  }, { actorId: actor.id, reason: input.reason }));
}

const lockCertificate = async (tx: Tx, id: string) => {
  const { rows } = await tx.query('SELECT * FROM certificates WHERE id = $1 FOR UPDATE', [id]);
  if (!rows[0]) throw new ApiError(404, 'not_found', 'Запис не знайдено.');
  return rows[0];
};

export function changeStatus(d: Deps, actor: UserSubject, id: string, to: StoredStatus, reason: string) {
  return withTx(d.db, async (tx) => {
    const cert = await lockCertificate(tx, id);
    if (!canTransition(cert.status, to)) throw new ApiError(409, 'illegal_transition', `Перехід ${cert.status} → ${to} не дозволено.`);
    await tx.query('UPDATE certificates SET status = $2 WHERE id = $1', [id, to]);
    await d.audit.append({ type: 'STATUS_CHANGED', certificateId: id, actorKind: 'issuer', actorId: actor.id, details: { from: cert.status, to } }, tx);
  }, { actorId: actor.id, reason });
}

export function changeVisibility(d: Deps, actor: UserSubject, id: string, isPublic: boolean, reason: string) {
  return withTx(d.db, async (tx) => {
    const cert = await lockCertificate(tx, id);
    if (cert.is_public === isPublic) return;
    await tx.query('UPDATE certificates SET is_public = $2 WHERE id = $1', [id, isPublic]);
    await d.audit.append({ type: 'VISIBILITY_CHANGED', certificateId: id, actorKind: 'issuer', actorId: actor.id, details: { isPublic } }, tx);
  }, { actorId: actor.id, reason });
}

export async function addVersion(d: Deps, actor: UserSubject, id: string, input: { documentBase64: string; expiresOn?: string; reason: string }): Promise<number> {
  const doc = decodeDocument(input.documentBase64);
  return withStored(d, doc.data, (storageKey) => withTx(d.db, async (tx) => {
    const cert = await lockCertificate(tx, id);
    if (cert.status === 'revoked') throw new ApiError(409, 'certificate_revoked', 'Анульований документ не оновлюється.');
    checkDates(cert.issued_on, input.expiresOn);
    const version = cert.current_version + 1;
    await addDocument(d, tx, id, { storageKey, mediaType: doc.mediaType }, input.reason, {
      number: cert.number, documentType: cert.document_type, issuer: ISSUER_NAME, issuedOn: cert.issued_on, expiresOn: input.expiresOn ?? null,
      version, documentSha256: sha256(doc.data),
    });
    await tx.query('UPDATE certificates SET current_version = $2 WHERE id = $1', [id, version]);
    await d.audit.append({ type: 'VERSION_ADDED', certificateId: id, actorKind: 'issuer', actorId: actor.id, details: { version } }, tx);
    return version;
  }, { actorId: actor.id, reason: input.reason }));
}

export function activateConfiguredKey(d: Deps, actor: UserSubject) {
  return withTx(d.db, async (tx) => {
    const { rows } = await tx.query('SELECT status FROM issuer_keys WHERE kid = $1', [d.signer.kid]);
    if (rows[0]?.status === 'retired') throw new ApiError(409, 'key_retired', 'Виведений ключ не можна активувати повторно.');
    if (rows[0]) return;
    await tx.query('INSERT INTO issuer_keys (kid, public_key) VALUES ($1, $2)', [d.signer.kid, d.signer.publicKey]);
    await d.audit.append({ type: 'KEY_ACTIVATED', actorKind: 'issuer', actorId: actor.id, details: { kid: d.signer.kid } }, tx);
  }, { actorId: actor.id });
}

export function retireKey(d: Deps, actor: UserSubject, kid: string) {
  return withTx(d.db, async (tx) => {
    const { rowCount } = await tx.query(`UPDATE issuer_keys SET status = 'retired', retired_at = now() WHERE kid = $1 AND status = 'active'`, [kid]);
    if (!rowCount) throw new ApiError(404, 'not_found', 'Активний ключ не знайдено.');
    await d.audit.append({ type: 'KEY_RETIRED', actorKind: 'issuer', actorId: actor.id, details: { kid } }, tx);
  }, { actorId: actor.id });
}

/** Виправляє пошту власника й завершує всі його сеанси та незавершені входи зі старої адреси. */
export function changeHolderEmail(d: Deps, actor: UserSubject, certificateId: string, email: string) {
  return withTx(d.db, async (tx) => {
    const cert = await lockCertificate(tx, certificateId);
    await tx.query('UPDATE users SET email = $2 WHERE id = $1', [cert.owner_id, email]).catch((e) => {
      if (e.code === '23505') throw new ApiError(409, 'email_taken', 'Ця пошта вже належить іншому обліковому запису.');
      throw e;
    });
    await tx.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [cert.owner_id]);
    await tx.query('UPDATE login_challenges SET consumed_at = now() WHERE user_id = $1 AND consumed_at IS NULL', [cert.owner_id]);
    await d.audit.append({ type: 'HOLDER_EMAIL_CHANGED', certificateId, actorKind: 'issuer', actorId: actor.id }, tx);
  }, { actorId: actor.id });
}
