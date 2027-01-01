import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { createHarness, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await createHarness();
  await h.issue('CIP-0030/082022');
  await h.issue('CIP-0031/082022', 'anna@example.org', { publiclyVerifiable: false });
});
after(() => h.close());

const num = (i: number) => `CIP-${String(i).padStart(4, '0')}/082022`;

test('неіснуючий і прихований записи дають однакову відповідь', async () => {
  const [missing, hidden] = [await h.verify('CIP-9999/082022'), await h.verify('CIP-0031/082022')];
  assert.deepEqual([missing.statusCode, hidden.statusCode], [404, 404]);
  assert.equal(missing.body, hidden.body);
});

test('перебір номерів з однієї адреси блокується й не розкриває існуючий запис', async () => {
  const ip = h.newIp();
  const codes: number[] = [];
  for (let i = 9000; i < 9012; i++) codes.push((await h.verify(num(i), { ip })).statusCode);
  assert.deepEqual(codes.slice(0, 4), [404, 404, 404, 404]);
  assert.ok(codes.slice(4).every((c) => c === 429));
  const blocked = await h.verify('CIP-0030/082022', { ip });
  assert.equal(blocked.statusCode, 429);
  assert.ok(Number(blocked.headers['retry-after']) > 0);
  assert.equal((await h.verify('CIP-0030/082022')).statusCode, 200); // інші користувачі не постраждали
});

test('паралельний перебір не обходить лічильник', async () => {
  const ip = h.newIp();
  const res = await Promise.all(Array.from({ length: 50 }, (_, i) => h.verify(num(8000 + i), { ip })));
  assert.ok(res.filter((r) => r.statusCode !== 429).length <= h.deps.config.limits.verifySoft);
});

test('підроблений X-Forwarded-For поза довіреним проксі не змінює адресу', async () => {
  const res = await h.app.inject({ method: 'POST', url: '/api/v1/verify', remoteAddress: '198.51.100.7', headers: { 'x-forwarded-for': '1.1.1.1' }, payload: { number: num(1) } });
  assert.equal(res.statusCode, 404);
  const hits = async (ip: string) => {
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await h.app.inject({ method: 'POST', url: '/api/v1/verify', remoteAddress: '198.51.100.7', headers: { 'x-forwarded-for': `${ip}.${i}` }, payload: { number: num(100 + i) } })).statusCode);
    return codes;
  };
  assert.equal((await hits('1.1.1')).at(-1), 429);
});

test('капча: потрібна після підозрілої активності; розподілений перебір вмикає її для всіх', async () => {
  const c = await createHarness({ captcha: { siteKey: 'k', verify: async (t) => t === 'good' }, limits: { VERIFY_GLOBAL_MISS_LIMIT: '6' } });
  try {
    await c.issue('CIP-0030/082022');
    const ip = c.newIp();
    for (let i = 0; i < 4; i++) await c.verify(num(7000 + i), { ip });
    const challenged = await c.verify('CIP-0030/082022', { ip });
    assert.deepEqual([challenged.statusCode, challenged.json().error.code], [403, 'captcha_required']);
    assert.equal((await c.verify('CIP-0030/082022', { ip, captchaToken: 'bad' })).statusCode, 403);
    assert.equal((await c.verify('CIP-0030/082022', { ip, captchaToken: 'good' })).statusCode, 200);
    assert.equal((await c.verify('CIP-0030/082022')).statusCode, 200);
    await c.verify(num(1)); await c.verify(num(2)); // ще два промахи з різних адрес: усього 6
    assert.equal((await c.verify('CIP-0030/082022')).statusCode, 403);
  } finally { await c.close(); }
});

test('вхід: відповідь не розкриває існування власника; код одноразовий з лімітом спроб', async () => {
  const ask = async (identifier: string) => (await h.call('POST', '/auth/request-code', { identifier }));
  const before = h.mails.length;
  const unknown = await ask('nobody@example.org');
  assert.equal(h.mails.length, before);
  const known = await ask('anna@example.org');
  const shape = (r: any) => [r.statusCode, Object.keys(r.json()), r.json().message];
  assert.deepEqual(shape(unknown), shape(known));

  const code = h.mails.at(-1)!.text.match(/\b\d{6}\b/)![0];
  const { challengeId } = known.json();
  const wrong = code === '000000' ? '000001' : '000000';
  const attempt = (c: string) => h.call('POST', '/auth/verify-code', { challengeId, code: c });
  for (let i = 0; i < 5; i++) assert.equal((await attempt(wrong)).statusCode, 401);
  assert.equal((await attempt(code)).statusCode, 401); // спроби вичерпано

  const second = (await ask('anna@example.org')).json().challengeId;
  const good = h.mails.at(-1)!.text.match(/\b\d{6}\b/)![0];
  const use = () => h.call('POST', '/auth/verify-code', { challengeId: second, code: good });
  const results = (await Promise.all([use(), use(), use()])).map((r) => r.statusCode).sort();
  assert.deepEqual(results, [200, 401, 401]);

  await ask('anna@example.org');
  const sent = h.mails.length;
  assert.equal((await ask('anna@example.org')).statusCode, 202); // четвертий лист за 15 хв не надсилається
  assert.equal(h.mails.length, sent);
});

test('cookie сесії захищена; логи й помилки без PII і внутрішніх деталей', async () => {
  await h.verify('CIP-0030/082022', { ip: '203.0.99.99' });
  const all = h.logs.join('');
  assert.ok(all.includes('/api/v1/verify'));
  assert.doesNotMatch(all, /anna@|CIP-0030|203\.0\.|gc_session=/);

  const original = h.deps.qip.findByNumber;
  h.deps.qip.findByNumber = async () => { throw new Error('/secret/path/key.pem'); };
  const res = await h.verify('CIP-0030/082022');
  h.deps.qip.findByNumber = original;
  assert.equal(res.statusCode, 500);
  assert.doesNotMatch(res.body, /secret|stack/);
  assert.match(String(res.headers['content-security-policy']), /default-src 'none'/);
});
