import type { Role } from '../../domain/verification/policy.ts';
import type { DocumentType, EffectiveStatus, StoredStatus } from '../../domain/verification/status.ts';
import type { Queryable } from '../db.ts';

/**
 * Межа з QIP (Tier 2). Решта коду знає лише ці інтерфейси.
 * Тут навмисно немає методів запису станів і жодного звернення до EIP Core:
 * команди емітента живуть окремо, у src/api/registry.ts.
 */
export interface QipReadModel {
  findByNumber(number: string): Promise<CertificateState | null>;
  findById(id: string): Promise<CertificateState | null>;
  listByOwner(ownerId: string): Promise<CertificateState[]>;
  listAll(): Promise<CertificateState[]>;
  history(certificateId: string): Promise<LifecycleEvent[]>;
}

export interface AuditTrail {
  /** tx: подія фіксується в тій самій транзакції, що й дія. */
  append(event: AuditEvent, tx?: Queryable): Promise<void>;
  forCertificate(certificateId: string, limit: number): Promise<AuditRecord[]>;
  page(afterSeq: number, limit: number): Promise<AuditRecord[]>;
  integrity(): Promise<{ intact: boolean; firstBrokenSeq: number | null; headSeq: number; headHash: string | null }>;
}

export interface CertificateState {
  id: string;
  number: string;
  documentType: DocumentType;
  ownerId: string;
  ownerName: string;
  programme: string;
  level: string | null;
  issuedOn: string;
  expiresOn: string | null;
  evidenceUrl: string | null;
  storedStatus: StoredStatus;
  status: EffectiveStatus;
  isPublic: boolean;
  version: number;
  storageKey: string;
  mediaType: string;
  sha256: string;
  signature: string;
  kid: string;
  /** Підпис емітента збігається з поточними даними запису. */
  integrityVerified: boolean;
}

export interface LifecycleEvent {
  type: string;
  fromStatus: StoredStatus | null;
  toStatus: StoredStatus;
  version: number;
  reason: string;
  at: Date;
}

export type AuditEventType =
  | 'CERTIFICATE_ISSUED' | 'STATUS_CHANGED' | 'FULL_COPY_DOWNLOADED'
  | 'SHARE_TOKEN_CREATED' | 'SHARE_TOKEN_REVOKED' | 'VERIFY_QUERIED'
  // розширення поверх обов'язкового набору
  | 'VERSION_ADDED' | 'VISIBILITY_CHANGED' | 'TICKET_CREATED' | 'TICKET_CLOSED'
  | 'REGISTRY_EXPORTED' | 'KEY_ACTIVATED' | 'KEY_RETIRED' | 'HOLDER_EMAIL_CHANGED';

export interface AuditEvent {
  type: AuditEventType;
  certificateId?: string | null;
  actorKind: Role | 'verifier' | 'system';
  actorId?: string | null;
  shareTokenId?: string | null;
  ipHash?: string | null;
  /** Без ПІБ, email, IP і повних номерів. */
  details?: Record<string, string | number | boolean | null>;
}
export interface AuditRecord extends Required<AuditEvent> {
  seq: number;
  at: Date;
  hash: string;
}
