import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { createPool } from '../src/adapters/db.ts';
import { createHarness, ORIGIN, pdf, type Harness } from './harness.ts';

let h: Harness;
before(async () => { h = await createHarness(); });
after(() => h.close());

const shareOf = async (cookie: string, id: string, body: object = {}) => {
  const res = await h.call('POST', `/cabinet/certificates/${id}/shares`, { scope: 'full_copy', purpose: 'employment', ttlHours: 24, ...body }, { cookie });
  assert.equal(res.statusCode, 201, res.body);
  return { id: res.json().id as string, token: (res.json().url as string).split('#')[1]! };
};

test('публічна перевірка віддає лише мінімальний набір полів', async () => {
  await h.issue('CIP-0030/082022');
  const res = await h.verify('cip-0030/082022');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(Object.keys(res.json()).sort(), ['documentType', 'expiresOn', 'integrity', 'issuedOn', 'issuer', 'number', 'status', 'version']);
  assert.doesNotMatch(res.body, /Ім'я|anna@|Секретна|storage/);
});

test('підпис можна перевірити незалежно за відкритим ключем', async () => {
  const { createPublicKey, verify } = await import('node:crypto');
  const r = (await h.verify('CIP-0030/082022')).json();
  const key = (await h.call('GET', '/issuer-keys')).json().keys.find((k: any) => k.kid === r.integrity.kid);
  const msg = JSON.stringify(['vag-statement-v1', r.number, r.documentType, r.issuer, r.issuedOn, r.expiresOn, r.version, r.integrity.sha256]);
  const pub = createPublicKey({ key: Buffer.from(key.publicKeySpki, 'base64'), format: 'der', type: 'spki' });
  assert.ok(verify(null, Buffer.from(msg), pub, Buffer.from(r.integrity.signature, 'base64')));
});

test('повна копія: лише власник, емітент або токен full_copy', async () => {
  const id = await h.issue('CIP-0031/082022');
  await h.issue('CIP-0032/082022', 'bohdan@example.org');
  const [anna, bohdan, operator] = [await h.login('anna@example.org'), await h.login('bohdan@example.org'), await h.login('operator@example.org')];
  const copy = (cookie?: string) => h.call('GET', `/cabinet/certificates/${id}/copy`, undefined, cookie ? { cookie } : {});

  assert.equal((await copy()).statusCode, 401);
  assert.equal((await copy(bohdan)).statusCode, 404);
  assert.equal((await copy(operator)).statusCode, 404);
  const own = await copy(anna);
  assert.equal(own.statusCode, 200);
  assert.deepEqual(own.rawPayload, pdf('CIP-0031/082022'));

  const statusOnly = await shareOf(anna, id, { scope: 'status' });
  assert.equal((await h.call('POST', '/share/view', { token: statusOnly.token })).json().programme, 'Секретна програма');
  assert.equal((await h.call('POST', '/share/copy', { token: statusOnly.token })).statusCode, 404);
  assert.equal((await h.call('POST', '/share/copy', { token: 'A'.repeat(43) })).statusCode, 404);

  const full = await shareOf(anna, id);
  assert.deepEqual((await h.call('POST', '/share/copy', { token: full.token })).rawPayload, pdf('CIP-0031/082022'));
  const view = await h.call('POST', '/share/view', { token: full.token });
  assert.doesNotMatch(view.body, /Ім'я|anna@|storage/);

  const log = (await h.call('GET', `/cabinet/certificates/${id}`, undefined, { cookie: anna })).json();
  assert.equal(log.accessLog.filter((e: any) => e.type === 'FULL_COPY_DOWNLOADED').length, 2);
  assert.doesNotMatch(JSON.stringify(log), /storageKey|token_hash|ipHash/);
});

test('токен: відкликання, строк дії, ліміт переглядів, чужий не відкличе', async () => {
  const anna = await h.login('CIP-0031/082022'); // вхід за номером сертифіката
  const bohdan = await h.login('CIP-0032/082022');
  const id = (await h.call('GET', '/cabinet/certificates', undefined, { cookie: anna })).json().certificates[0].id;
  const view = (token: string) => h.call('POST', '/share/view', { token });

  const revoked = await shareOf(anna, id);
  assert.equal((await h.call('DELETE', `/cabinet/shares/${revoked.id}`, undefined, { cookie: bohdan })).statusCode, 404);
  assert.equal((await view(revoked.token)).statusCode, 200);
  assert.equal((await h.call('DELETE', `/cabinet/shares/${revoked.id}`, undefined, { cookie: anna })).statusCode, 204);
  const expired = await shareOf(anna, id);
  await h.root.query(`UPDATE share_tokens SET expires_at = now() - interval '1 second' WHERE id = $1`, [expired.id]);
  const bodies = await Promise.all([view(revoked.token), view(expired.token), view('B'.repeat(43))]);
  for (const b of bodies) { assert.equal(b.statusCode, 404); assert.equal(b.body, bodies[0]!.body); }
  assert.equal((await h.call('POST', '/share/copy', { token: revoked.token })).statusCode, 404);

  const limited = await shareOf(anna, id, { maxViews: 2 });
  const codes = (await Promise.all(Array.from({ length: 6 }, () => view(limited.token)))).map((r) => r.statusCode);
  assert.equal(codes.filter((c) => c === 200).length, 2);
});

test('багато паралельних переглядів не вичерпують пул з’єднань', async () => {
  const anna = await h.login('anna@example.org');
  const id = (await h.call('GET', '/cabinet/certificates', undefined, { cookie: anna })).json().certificates[0].id;
  const { token } = await shareOf(anna, id, { scope: 'status' });
  const res = await Promise.all(Array.from({ length: 40 }, () => h.call('POST', '/share/view', { token })));
  assert.ok(res.every((r) => r.statusCode === 200));
});

test('статус змінює лише емітент: API', async () => {
  const id = await h.issue('CIP-0033/082022');
  const anna = await h.login('anna@example.org');
  const operator = await h.login('operator@example.org');
  assert.equal((await h.setStatus(id, 'revoked', operator)).statusCode, 403);
  assert.equal((await h.setStatus(id, 'revoked', anna)).statusCode, 403);
  assert.equal((await h.call('POST', `/admin/certificates/${id}/status`, { status: 'revoked', reason: 'без сесії' })).statusCode, 401);
  for (const path of ['/admin/export.csv', '/admin/audit', '/admin/tickets']) {
    assert.equal((await h.call('GET', path, undefined, { cookie: operator })).statusCode, 403, path);
  }
  assert.equal((await h.call('POST', '/admin/certificates', {}, { cookie: operator })).statusCode, 403);
  const ops = await h.call('GET', '/ops/audit', undefined, { cookie: operator });
  assert.deepEqual(Object.keys(ops.json().events[0]).sort(), ['actorKind', 'at', 'hash', 'seq', 'type']);
  assert.equal((await h.verify('CIP-0033/082022')).json().status, 'active');
});

test('статус змінює лише емітент: база даних', async () => {
  const id = (await h.root.query(`SELECT id FROM certificates WHERE number = 'CIP-0033/082022'`)).rows[0].id;
  const operatorId = (await h.root.query(`SELECT id FROM users WHERE role = 'operator'`)).rows[0].id;
  const denied = { code: '42501' };
  const asOperator = createPool(h.url, 'gc_operator');
  try {
    await assert.rejects(asOperator.query(`UPDATE certificates SET status = 'revoked' WHERE id = $1`, [id]), denied);
    await assert.rejects(asOperator.query('SELECT * FROM users'), denied);
    await assert.rejects(asOperator.query('DELETE FROM audit_logs'), denied);
    assert.ok((await asOperator.query('SELECT * FROM operator_certificates')).rowCount);
  } finally { await asOperator.end(); }

  const api = h.deps.db; // роль застосунку
  await assert.rejects(api.query(`UPDATE certificates SET status = 'revoked' WHERE id = $1`, [id]), denied);
  await assert.rejects(api.query(`WITH s AS (SELECT set_config('gc.actor_id', $2, false)) UPDATE certificates SET status = 'revoked' FROM s WHERE id = $1`, [id, operatorId]), denied);
  await assert.rejects(api.query('DELETE FROM audit_logs'), denied);
  await assert.rejects(api.query(`UPDATE audit_logs SET type = 'X'`), denied);
  await assert.rejects(api.query(`INSERT INTO certificate_events (certificate_id, type, to_status, version, reason, actor_id) VALUES ($1, 'STATUS_CHANGED', 'active', 1, 'x', $2)`, [id, operatorId]), denied);
  await assert.rejects(api.query(`INSERT INTO users (email, full_name, role) VALUES ('evil@example.org', 'x', 'issuer')`), denied);
  // append-only тригер діє навіть для суперкористувача
  await assert.rejects(h.root.query('DELETE FROM audit_logs'), denied);
  await assert.rejects(h.root.query('TRUNCATE audit_logs'), denied);
  await assert.rejects(h.root.query('DELETE FROM certificates WHERE id = $1', [id]), denied);
});

test('CSRF: мутація з чужого Origin відхиляється', async () => {
  const cookie = await h.login('CIP-0032/082022');
  const logout = (origin: string) => h.call('POST', '/auth/logout', {}, { cookie, headers: { origin } });
  assert.equal((await logout('https://evil.test')).statusCode, 403);
  assert.equal((await logout(ORIGIN)).statusCode, 204);
  assert.equal((await h.call('GET', '/me', undefined, { cookie })).statusCode, 401);
});
