export type StoredStatus = 'active' | 'suspended' | 'revoked';
export type EffectiveStatus = StoredStatus | 'expired';
export type DocumentType = 'school_certificate' | 'qualification_record';

const TRANSITIONS: Record<StoredStatus, readonly StoredStatus[]> = {
  active: ['suspended', 'revoked'],
  suspended: ['active', 'revoked'],
  revoked: [], // термінальний стан: новий документ = новий номер
};

export const canTransition = (from: StoredStatus, to: StoredStatus) => TRANSITIONS[from].includes(to);

/** Поточна дата (YYYY-MM-DD) за Києвом: строк дії рахується за місцем видачі. */
export const kyivToday = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

/** Рішення емітента (revoked/suspended) важливіше за сплив строку. Останній день строку ще чинний. */
export function effectiveStatus(stored: StoredStatus, expiresOn: string | null, today = kyivToday()): EffectiveStatus {
  return stored === 'active' && expiresOn !== null && expiresOn < today ? 'expired' : stored;
}
