import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { createHarness, type Harness } from './harness.ts';

let h: Harness;
before(async () => { h = await createHarness(); });
after(() => h.close());

test('реєстр емітента: оператор, власник і гість його не бачать', async () => {
  const id = await h.issue('CIP-0300/012027');
  await h.issue('CIP-0301/012027', 'bohdan@example.org');
  const [anna, operator] = [await h.login('anna@example.org'), await h.login('operator@example.org')];
  for (const path of ['/admin/certificates', `/admin/certificates/${id}`, '/admin/keys']) {
    assert.equal((await h.call('GET', path)).statusCode, 401, path);
    for (const cookie of [anna, operator]) assert.equal((await h.call('GET', path, undefined, { cookie })).statusCode, 403, path);
  }
  const list = (await h.call('GET', '/admin/certificates', undefined, { cookie: h.issuer })).json().certificates;
  assert.deepEqual(list.map((c: any) => c.number), ['CIP-0301/012027', 'CIP-0300/012027']);
  const one = await h.call('GET', `/admin/certificates/${id}`, undefined, { cookie: h.issuer });
  assert.equal(one.json().holderEmail, 'anna@example.org');
  assert.doesNotMatch(one.body, /storageKey/);
});

test('виправлення пошти: лише емітент; старі сеанси й коди більше не діють', async () => {
  const id = (await h.root.query(`SELECT id FROM certificates WHERE number = 'CIP-0300/012027'`)).rows[0].id;
  const [anna, operator] = [await h.login('anna@example.org'), await h.login('operator@example.org')];
  const change = (email: string, cookie: string) => h.call('POST', `/admin/certificates/${id}/holder-email`, { email }, { cookie });
  assert.equal((await change('x@example.org', operator)).statusCode, 403);
  assert.equal((await change('x@example.org', anna)).statusCode, 403);
  assert.equal((await change('BOHDAN@example.org', h.issuer)).statusCode, 409);
  await assert.rejects(h.deps.db.query(`UPDATE users SET email = 'evil@example.org' WHERE email = 'anna@example.org'`), { code: '42501' });

  const { challengeId } = (await h.call('POST', '/auth/request-code', { identifier: 'anna@example.org' })).json();
  const code = h.mails.at(-1)!.text.match(/\b\d{6}\b/)![0];
  assert.equal((await change('anna.new@example.org', h.issuer)).statusCode, 204);
  assert.equal((await h.call('GET', '/me', undefined, { cookie: anna })).statusCode, 401);
  assert.equal((await h.call('POST', '/auth/verify-code', { challengeId, code })).statusCode, 401);
  const fresh = await h.login('anna.new@example.org');
  assert.equal((await h.call('GET', '/cabinet/certificates', undefined, { cookie: fresh })).json().certificates.length, 1);
  const log = JSON.stringify((await h.root.query(`SELECT * FROM audit_logs WHERE type = 'HOLDER_EMAIL_CHANGED'`)).rows);
  assert.match(log, /HOLDER_EMAIL_CHANGED/);
  assert.doesNotMatch(log, /@/);
});
