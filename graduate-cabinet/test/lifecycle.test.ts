import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { createHarness, pdf, type Harness } from './harness.ts';

let h: Harness;
before(async () => { h = await createHarness(); });
after(() => h.close());

test('active → suspended → revoked видно у Verifier View, Кабінеті та за токеном', async () => {
  const number = 'CIP-0100/092026';
  const id = await h.issue(number);
  const cookie = await h.login('anna@example.org');
  const share = await h.call('POST', `/cabinet/certificates/${id}/shares`, { scope: 'full_copy', purpose: 'commission', ttlHours: 24 }, { cookie });
  const token = share.json().url.split('#')[1];
  const details = async () => (await h.call('GET', `/cabinet/certificates/${id}`, undefined, { cookie })).json();
  const expectStatus = async (status: string) => {
    assert.equal((await h.verify(number)).json().status, status);
    assert.equal((await details()).status, status);
    assert.equal((await h.call('POST', '/share/view', { token })).json().status, status);
  };
  await expectStatus('active');
  assert.equal((await h.setStatus(id, 'suspended')).statusCode, 204);
  await expectStatus('suspended');
  assert.equal((await h.call('POST', '/share/copy', { token })).statusCode, 403);
  assert.equal((await h.setStatus(id, 'revoked')).statusCode, 204);
  await expectStatus('revoked');
  assert.equal((await h.setStatus(id, 'active')).statusCode, 409); // revoked термінальний

  const { history } = await details();
  assert.deepEqual(history.map((e: any) => [e.type, e.fromStatus, e.toStatus]), [
    ['CERTIFICATE_ISSUED', null, 'active'], ['STATUS_CHANGED', 'active', 'suspended'], ['STATUS_CHANGED', 'suspended', 'revoked'],
  ]);
  assert.equal(history[2].reason, 'Причина: revoked');
  // Причина рішення не розкривається публічно, а власник зберігає доступ до своєї копії.
  assert.doesNotMatch((await h.verify(number)).body, /Причина/);
  assert.equal((await h.call('GET', `/cabinet/certificates/${id}/copy`, undefined, { cookie })).statusCode, 200);
});

test('expired обчислюється, нова версія поновлює строк, попередня лишається', async () => {
  const number = 'CIP-0101/092026';
  const id = await h.issue(number, 'anna@example.org', { expiresOn: '2026-02-01' });
  assert.equal((await h.verify(number)).json().status, 'expired');
  const res = await h.call('POST', `/admin/certificates/${id}/versions`, { documentBase64: pdf('v2').toString('base64'), expiresOn: '2099-01-01', reason: 'Поновлення' }, { cookie: h.issuer });
  assert.equal(res.json().version, 2);
  const now = (await h.verify(number)).json();
  assert.deepEqual([now.status, now.version], ['active', 2]);
  assert.equal((await h.root.query('SELECT 1 FROM certificate_documents WHERE certificate_id = $1', [id])).rowCount, 2);
});

test('видача: дублікат, не-PDF, чужа пошта; збій не лишає файлів', async () => {
  const before = readdirSync(h.dir).length;
  await assert.rejects(h.issue('CIP-0101/092026'), /number_taken/);
  await assert.rejects(h.issue('CIP-0102/092026', 'issuer@example.org'), /holder_is_staff/);
  await assert.rejects(h.issue('CIP-0102/092026', 'anna@example.org', { holder: { email: 'anna@example.org', fullName: 'Інша Особа' } }), /holder_name_mismatch/);
  await assert.rejects(h.issue('CIP-0102/092026', 'anna@example.org', { documentBase64: Buffer.from('<html>hello').toString('base64') }), /invalid_document/);
  await assert.rejects(h.issue('CIP-0102/092026', 'anna@example.org', { evidenceUrl: 'javascript:alert(1)' }), /bad_request/);
  assert.equal(readdirSync(h.dir).length, before);
});

test('оригінал у JPEG видається зі своїм типом', async () => {
  const jpg = Buffer.from('ffd8ffe000104a464946', 'hex');
  const id = await h.issue('CIP-0106/092026', 'anna@example.org', { documentBase64: jpg.toString('base64') });
  const res = await h.call('GET', `/cabinet/certificates/${id}/copy`, undefined, { cookie: await h.login('anna@example.org') });
  assert.equal(res.headers['content-type'], 'image/jpeg');
  assert.match(String(res.headers['content-disposition']), /_v1\.jpg"/);
  assert.deepEqual(res.rawPayload, jpg);
});

test('оригінали зашифровані на диску', () => {
  for (const f of readdirSync(h.dir)) assert.ok(!readFileSync(join(h.dir, f)).includes('%PDF'));
});

test('журнал містить обов’язкові події, не містить PII, а втручання виявляється', async () => {
  const share = await h.root.query('SELECT id FROM share_tokens LIMIT 1');
  const cookie = await h.login('anna@example.org');
  await h.call('DELETE', `/cabinet/shares/${share.rows[0].id}`, undefined, { cookie });
  const { rows } = await h.root.query('SELECT * FROM audit_logs ORDER BY seq');
  const types = new Set(rows.map((r) => r.type));
  for (const t of ['CERTIFICATE_ISSUED', 'STATUS_CHANGED', 'FULL_COPY_DOWNLOADED', 'SHARE_TOKEN_CREATED', 'SHARE_TOKEN_REVOKED', 'VERIFY_QUERIED']) assert.ok(types.has(t), t);
  assert.doesNotMatch(JSON.stringify(rows), /anna@|Ім'я|203\.0\.|CIP-0100/);

  const integrity = async () => (await h.call('GET', '/ops/audit/integrity', undefined, { cookie: h.issuer })).json();
  assert.equal((await integrity()).intact, true);
  await h.root.query('ALTER TABLE audit_logs DISABLE TRIGGER USER');
  await h.root.query(`UPDATE audit_logs SET details = '{"to":"active"}' WHERE seq = 3`);
  await h.root.query('ALTER TABLE audit_logs ENABLE TRIGGER USER');
  assert.deepEqual([(await integrity()).intact, (await integrity()).firstBrokenSeq], [false, 3]);
});

test('паралельні події не розривають ланцюг', async () => {
  const fresh = await createHarness();
  try {
    await fresh.issue('CIP-0001/092026');
    await Promise.all(Array.from({ length: 40 }, () => fresh.verify('CIP-0001/092026')));
    const r = await fresh.deps.audit.integrity();
    assert.deepEqual([r.intact, r.headSeq], [true, 42]);
  } finally { await fresh.close(); }
});

test('підміна даних напряму в БД: запис більше не підтверджується', async () => {
  const number = 'CIP-0103/092026';
  const id = await h.issue(number);
  await h.root.query('ALTER TABLE certificate_documents DISABLE TRIGGER USER');
  await h.root.query(`UPDATE certificate_documents SET expires_on = '2099-01-01' WHERE certificate_id = $1`, [id]);
  assert.equal((await h.verify(number)).statusCode, 404);
});

test('тікети: апеляція власника, звернення перевіряльника, закриття емітентом', async () => {
  const cookie = await h.login('anna@example.org');
  const id = (await h.call('GET', '/cabinet/certificates', undefined, { cookie })).json().certificates[0].id;
  const appeal = await h.call('POST', `/cabinet/certificates/${id}/appeals`, { message: 'Помилка в назві програми' }, { cookie });
  assert.match(appeal.json().ref, /^VAG-\d{4}-[2-9A-Z]{8}$/);
  const pub = await h.call('POST', '/tickets', { contactEmail: 'hr@example.org', message: 'Не можу перевірити номер' });
  assert.equal(pub.statusCode, 201);
  assert.ok(h.mails.some((m) => m.to === 'tourguidesua@gmail.com' && m.subject.includes(pub.json().ref)));
  const close = () => h.call('POST', `/admin/tickets/${pub.json().ref}/close`, { status: 'resolved', resolution: 'Відповідь надано' }, { cookie: h.issuer });
  assert.equal((await close()).statusCode, 204);
  assert.equal((await close()).statusCode, 404);
});

test('експорт CSV знешкоджує формули', async () => {
  await h.issue('CIP-0104/092026', 'evil@example.org', { programme: '=HYPERLINK("http://x")' });
  const res = await h.call('GET', '/admin/export.csv', undefined, { cookie: h.issuer });
  assert.match(res.body, /"'=HYPERLINK\(""http:\/\/x""\)"/);
});

test('виведений ключ: нові підписи заборонені, старі чинні', async () => {
  const kid = h.deps.signer.kid;
  assert.equal((await h.call('POST', `/admin/keys/${kid}/retire`, {}, { cookie: h.issuer })).statusCode, 204);
  await assert.rejects(h.issue('CIP-0105/092026'), /signing_key_inactive/);
  assert.equal((await h.verify('CIP-0100/092026')).statusCode, 200);
  assert.equal((await h.call('POST', '/admin/keys/activate', {}, { cookie: h.issuer })).statusCode, 409);
});
