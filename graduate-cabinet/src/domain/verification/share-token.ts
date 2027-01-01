import { createHash, randomBytes } from 'node:crypto';

export const SHARE_TTL_HOURS = { min: 1, max: 24 * 90 } as const;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** 256 біт ентропії; у БД зберігається лише SHA-256. */
export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const isTokenShape = (token: string) => TOKEN.test(token);

export interface ShareTokenState {
  expiresAt: Date;
  revokedAt: Date | null;
  maxViews: number | null;
  viewCount: number;
}
export type ShareState = 'active' | 'revoked' | 'expired' | 'exhausted';

export function shareState(t: ShareTokenState, now = new Date()): ShareState {
  if (t.revokedAt) return 'revoked';
  if (t.expiresAt <= now) return 'expired';
  if (t.maxViews !== null && t.viewCount >= t.maxViews) return 'exhausted';
  return 'active';
}
