import type { DocumentType } from './status.ts';

export const ISSUER_NAME = 'ГС «ВАГ»';

/** Підписане твердження емітента. Містить лише те, що перевіряльник і так бачить, тому підпис можна перевірити незалежно. */
export interface IssuerStatement {
  number: string;
  documentType: DocumentType;
  issuer: string;
  issuedOn: string;
  expiresOn: string | null;
  version: number;
  documentSha256: string;
}

/** Канонічна форма: JSON-масив із фіксованим порядком полів. */
export const canonicalStatement = (s: IssuerStatement) =>
  JSON.stringify(['vag-statement-v1', s.number, s.documentType, s.issuer, s.issuedOn, s.expiresOn, s.version, s.documentSha256]);
