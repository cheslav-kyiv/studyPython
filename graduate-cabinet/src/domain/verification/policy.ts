import type { EffectiveStatus } from './status.ts';

export type Role = 'owner' | 'operator' | 'issuer';
export type ShareScope = 'status' | 'full_copy';

export type Subject =
  | { kind: 'anonymous' }
  | { kind: 'share'; certificateId: string; scope: ShareScope }
  | { kind: 'user'; id: string; role: Role };

/** Дії над конкретним сертифікатом (ABAC: потрібні атрибути ресурсу). */
export type CertificateAction =
  | 'certificate:verify'
  | 'certificate:read'
  | 'certificate:download_full_copy'
  | 'certificate:share'
  | 'certificate:appeal';

/** Дії, що залежать лише від ролі (RBAC). */
export type RoleAction =
  | 'certificate:issue'
  | 'certificate:change_status'
  | 'registry:export'
  | 'audit:read_full'
  | 'audit:read_technical'
  | 'keys:manage'
  | 'tickets:manage'
  | 'ops:metrics';

export interface CertificateAttributes {
  id: string;
  ownerId: string;
  status: EffectiveStatus;
}

const ROLE_ACTIONS: Record<Role, ReadonlySet<RoleAction>> = {
  owner: new Set(),
  operator: new Set(['audit:read_technical', 'ops:metrics']),
  issuer: new Set([
    'certificate:issue', 'certificate:change_status', 'registry:export', 'audit:read_full',
    'audit:read_technical', 'keys:manage', 'tickets:manage', 'ops:metrics',
  ]),
};

export const canRole = (subject: Subject, action: RoleAction) =>
  subject.kind === 'user' && ROLE_ACTIONS[subject.role].has(action);

export function canCertificate(subject: Subject, action: CertificateAction, cert: CertificateAttributes): boolean {
  if (action === 'certificate:verify') return true;
  switch (subject.kind) {
    case 'anonymous':
      return false;
    case 'share':
      // Призупинений або анульований документ за посиланням не поширюється: видно лише статус.
      return (
        action === 'certificate:download_full_copy' &&
        subject.certificateId === cert.id &&
        subject.scope === 'full_copy' &&
        (cert.status === 'active' || cert.status === 'expired')
      );
    case 'user':
      if (subject.role === 'owner') return subject.id === cert.ownerId;
      if (subject.role === 'issuer') return action === 'certificate:read' || action === 'certificate:download_full_copy';
      return false; // оператор не має прикладного доступу до документів
  }
}
