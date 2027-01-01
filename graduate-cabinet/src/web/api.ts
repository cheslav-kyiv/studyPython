import type { DocumentType, EffectiveStatus } from '../domain/verification/status.ts';

export class ApiFailure extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

async function request(method: string, path: string, body?: unknown): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method, credentials: 'same-origin',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiFailure('network', 'Немає зв’язку із сервером. Спробуйте ще раз.');
  }
  if (res.ok) return res;
  const error = (await res.json().catch(() => null))?.error;
  throw new ApiFailure(error?.code ?? 'internal', error?.message ?? 'Сталася помилка. Спробуйте пізніше.');
}

export const get = async <T,>(path: string) => (await request('GET', path)).json() as Promise<T>;
export const post = async <T,>(path: string, body: unknown = {}) => {
  const res = await request('POST', path, body);
  return (res.status === 204 ? undefined : await res.json()) as T;
};
export const del = async (path: string) => void (await request('DELETE', path));

export async function download(method: 'GET' | 'POST', path: string, body?: unknown) {
  const res = await request(method, path, body);
  const name = res.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'certificate';
  const url = URL.createObjectURL(await res.blob());
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Сталася помилка.');

export interface PublicRecord {
  number: string;
  status: EffectiveStatus;
  documentType: DocumentType;
  issuer: string;
  issuedOn: string;
  expiresOn: string | null;
  version: number;
  integrity: { sha256: string; signature: string; kid: string };
}
export interface Card extends PublicRecord {
  id: string;
  holder: string;
  programme: string;
  level: string | null;
  evidenceUrl: string | null;
  publiclyVerifiable: boolean;
  integrityVerified: boolean;
}
export interface Share {
  id: string;
  scope: 'status' | 'full_copy';
  purpose: string;
  label: string;
  expiresAt: string;
  maxViews: number | null;
  viewCount: number;
  downloadCount: number;
  state: 'active' | 'revoked' | 'expired' | 'exhausted';
}
export interface HistoryItem { type: string; fromStatus: EffectiveStatus | null; toStatus: EffectiveStatus; version: number; reason: string; at: string }
export interface CardDetails extends Card {
  history: HistoryItem[];
  accessLog: { type: string; at: string; by: string; shareId: string | null; via: string | null }[];
  shares: Share[];
}
export interface PublicConfig { captchaSiteKey: string | null; supportEmail: string; issuer: string }
