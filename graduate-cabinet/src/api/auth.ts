import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hmac } from '../adapters/crypto.ts';
import type { Role, Subject } from '../domain/verification/policy.ts';
import { parseCertificateNumber } from '../domain/verification/certificate-number.ts';
import { hashToken, isTokenShape, newToken } from '../domain/verification/share-token.ts';
import { ApiError, enforceLimit, ipKey, requireUser, type Deps } from './context.ts';
import { sendInBackground } from './tickets.ts';

const CODE_TTL_MIN = 10;
const MAX_ATTEMPTS = 5;
const SESSION_HOURS: Record<Role, number> = { owner: 12, issuer: 4, operator: 4 };

const cookieName = (d: Deps) => (d.config.production ? '__Host-gc_session' : 'gc_session');
const cookieOptions = (d: Deps) => ({ path: '/', httpOnly: true, sameSite: 'strict', secure: d.config.production }) as const;

export async function resolveSubject(d: Deps, req: FastifyRequest): Promise<Subject> {
  const token = req.cookies[cookieName(d)];
  if (!token || !isTokenShape(token)) return { kind: 'anonymous' };
  const { rows } = await d.db.query(
    `SELECT u.id, u.role FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.is_active`, [hashToken(token)]);
  return rows[0] ? { kind: 'user', id: rows[0].id, role: rows[0].role } : { kind: 'anonymous' };
}

export function authRoutes(app: FastifyInstance, d: Deps) {
  const codeHash = (challengeId: string, code: string) => hmac(d.config.appSecret, 'login', challengeId, code);

  async function findUser(identifier: string): Promise<{ id: string; email: string } | null> {
    const number = parseCertificateNumber(identifier);
    const { rows } = number
      ? await d.db.query('SELECT u.id, u.email FROM certificates c JOIN users u ON u.id = c.owner_id WHERE c.number = $1 AND u.is_active', [number])
      : await d.db.query('SELECT id, email FROM users WHERE lower(email) = lower($1) AND is_active', [identifier.trim()]);
    return rows[0] ?? null;
  }

  /** Відповідь завжди однакова: не розкриває, чи є такий випускник. */
  app.post<{ Body: { identifier: string } }>('/api/v1/auth/request-code', {
    schema: { body: { type: 'object', required: ['identifier'], properties: { identifier: { type: 'string', minLength: 3, maxLength: 254 } } } },
  }, async (req, reply) => {
    await enforceLimit(d, `code-ip:${ipKey(d, req)}`, 15, 900);
    const user = await findUser(req.body.identifier);
    const id = randomUUID();
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    await d.db.query(`DELETE FROM login_challenges WHERE expires_at < now() - interval '1 day'`);
    await d.db.query(`INSERT INTO login_challenges (id, user_id, code_hash, expires_at) VALUES ($1, $2, $3, now() + make_interval(mins => $4))`,
      [id, user?.id ?? null, codeHash(id, code), CODE_TTL_MIN]);
    if (user) {
      const [short, daily] = await Promise.all([d.limiter.hit(`code:${user.id}`, 900), d.limiter.hit(`code-day:${user.id}`, 86400)]);
      if (short <= 3 && daily <= 10) {
        sendInBackground(d, req, {
          to: user.email, subject: 'Код входу до Кабінету випускника ВАГ',
          text: `Ваш код: ${code}\nДіє ${CODE_TTL_MIN} хвилин. Нікому його не повідомляйте. Якщо ви не входили в кабінет, проігноруйте лист.`,
        });
      } else {
        req.log.warn({ event: 'login_code_suppressed', userId: user.id });
      }
    }
    return reply.code(202).send({ challengeId: id, message: 'Якщо дані є в системі, код надіслано на зареєстровану пошту.' });
  });

  app.post<{ Body: { challengeId: string; code: string } }>('/api/v1/auth/verify-code', {
    schema: { body: { type: 'object', required: ['challengeId', 'code'], properties: {
      challengeId: { type: 'string', pattern: '^[0-9a-f-]{36}$' }, code: { type: 'string', pattern: '^\\d{6}$' } } } },
  }, async (req, reply) => {
    await enforceLimit(d, `login:${ipKey(d, req)}`, 30, 900);
    const fail = () => new ApiError(401, 'invalid_code', 'Код хибний або прострочений.');
    // Спробу зараховуємо до порівняння, тож паралельні запити не обходять ліміт.
    const { rows } = await d.db.query(
      `UPDATE login_challenges SET attempts = attempts + 1
       WHERE id = $1 AND consumed_at IS NULL AND expires_at > now() AND attempts < $2 RETURNING user_id, code_hash`,
      [req.body.challengeId, MAX_ATTEMPTS]);
    const row = rows[0];
    const given = Buffer.from(codeHash(req.body.challengeId, req.body.code));
    if (!row || !timingSafeEqual(given, Buffer.from(row.code_hash)) || !row.user_id) throw fail();
    const consumed = await d.db.query('UPDATE login_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL', [req.body.challengeId]);
    if (consumed.rowCount !== 1) throw fail();
    const user = await d.db.query('SELECT role FROM users WHERE id = $1 AND is_active', [row.user_id]);
    const role = user.rows[0]?.role as Role | undefined;
    if (!role) throw fail();
    await startSession(reply, row.user_id, role);
    return { role };
  });

  async function startSession(reply: FastifyReply, userId: string, role: Role) {
    const token = newToken();
    await d.db.query(`DELETE FROM sessions WHERE expires_at < now() - interval '1 day'`);
    await d.db.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))',
      [hashToken(token), userId, SESSION_HOURS[role]]);
    reply.setCookie(cookieName(d), token, { ...cookieOptions(d), maxAge: SESSION_HOURS[role] * 3600 });
  }

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const token = req.cookies[cookieName(d)];
    if (token) await d.db.query('UPDATE sessions SET revoked_at = now() WHERE token_hash = $1', [hashToken(token)]);
    return reply.clearCookie(cookieName(d), cookieOptions(d)).code(204).send();
  });

  app.get('/api/v1/me', async (req) => {
    const user = requireUser(req);
    const { rows } = await d.db.query('SELECT full_name FROM users WHERE id = $1', [user.id]);
    return { role: user.role, fullName: rows[0].full_name };
  });
}
