import { randomInt } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { withTx } from '../adapters/db.ts';
import type { Mail } from '../adapters/mailer.ts';
import type { Deps } from './context.ts';

interface NewTicket {
  kind: 'verification' | 'appeal';
  contactEmail: string;
  claimedNumber: string | null;
  message: string;
  certificateId?: string;
  actorKind: 'owner' | 'verifier';
  actorId?: string;
}

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const newRef = () => `VAG-${new Date().getUTCFullYear()}-${Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`;

/** Тікет спершу фіксується в БД; збій пошти його не втрачає. */
export async function createTicket(d: Deps, req: FastifyRequest, t: NewTicket): Promise<string> {
  const ref = newRef();
  await withTx(d.db, async (tx) => {
    await tx.query(
      `INSERT INTO tickets (ref, kind, certificate_id, created_by, contact_email, claimed_number, message) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [ref, t.kind, t.certificateId ?? null, t.actorId ?? null, t.contactEmail, t.claimedNumber, t.message]);
    await d.audit.append({
      type: 'TICKET_CREATED', certificateId: t.certificateId ?? null, actorKind: t.actorKind, actorId: t.actorId ?? null, details: { ref, kind: t.kind },
    }, tx);
  });
  sendInBackground(d, req, {
    to: d.config.supportEmail,
    subject: `[${ref}] ${t.kind === 'appeal' ? 'Апеляція випускника' : 'Звернення щодо перевірки'}`,
    text: `Номер звернення: ${ref}\nКонтакт: ${t.contactEmail}\nСертифікат: ${t.claimedNumber ?? 'не вказано'}\n\n${t.message}`,
  });
  return ref;
}

export function sendInBackground(d: Deps, req: FastifyRequest, mail: Mail) {
  d.mailer.send(mail).catch((err) => req.log.error({ event: 'mail_failed', code: err?.code ?? 'unknown' }, 'mail delivery failed'));
}
