import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { ipBucket } from '../src/adapters/rate-limit.ts';
import { maskCertificateNumber, parseCertificateNumber } from '../src/domain/verification/certificate-number.ts';
import { canCertificate, canRole, type RoleAction, type Subject } from '../src/domain/verification/policy.ts';
import { canTransition, effectiveStatus, kyivToday } from '../src/domain/verification/status.ts';

test('номер: нормалізація, кирилична розкладка, хибні формати', () => {
  assert.equal(parseCertificateNumber(' cip-0030/082022 '), 'CIP-0030/082022');
  assert.equal(parseCertificateNumber('СІР–0030/082022'), 'CIP-0030/082022'); // кирилиця й тире
  for (const bad of ['', 'CIP-0030', 'CIP-0030/132022', 'CIP-0030/082022;--', "' OR 1=1"]) assert.equal(parseCertificateNumber(bad), null);
  assert.equal(maskCertificateNumber('CIP-0030/082022'), 'CIP-****/082022');
});

test('статуси: похідний expired, пріоритет рішень емітента, термінальний revoked', () => {
  assert.equal(effectiveStatus('active', '2026-05-01', '2026-05-01'), 'active');
  assert.equal(effectiveStatus('active', '2026-05-01', '2026-05-02'), 'expired');
  assert.equal(effectiveStatus('revoked', '2026-05-01', '2026-05-02'), 'revoked');
  assert.equal(effectiveStatus('active', null, '2099-01-01'), 'active');
  assert.equal(kyivToday(new Date('2026-07-01T22:30:00Z')), '2026-07-02');
  assert.ok(canTransition('suspended', 'active'));
  for (const to of ['active', 'suspended', 'revoked'] as const) assert.equal(canTransition('revoked', to), false);
});

test('RBAC: матриця рольових дій', () => {
  const user = (role: 'owner' | 'operator' | 'issuer'): Subject => ({ kind: 'user', id: 'u', role });
  const all: RoleAction[] = ['certificate:issue', 'certificate:change_status', 'registry:export', 'audit:read_full', 'audit:read_technical', 'keys:manage', 'tickets:manage', 'ops:metrics'];
  const allowed = (s: Subject) => all.filter((a) => canRole(s, a));
  assert.deepEqual(allowed({ kind: 'anonymous' }), []);
  assert.deepEqual(allowed({ kind: 'share', certificateId: 'c', scope: 'full_copy' }), []);
  assert.deepEqual(allowed(user('owner')), []);
  assert.deepEqual(allowed(user('operator')), ['audit:read_technical', 'ops:metrics']);
  assert.deepEqual(allowed(user('issuer')), all);
});

test('ABAC: повна копія залежить від власника, області токена й статусу', () => {
  const cert = { id: 'c', ownerId: 'u', status: 'active' } as const;
  const dl = (s: Subject, c: Parameters<typeof canCertificate>[2] = cert) => canCertificate(s, 'certificate:download_full_copy', c);
  assert.equal(dl({ kind: 'anonymous' }), false);
  assert.equal(dl({ kind: 'user', id: 'u', role: 'owner' }), true);
  assert.equal(dl({ kind: 'user', id: 'other', role: 'owner' }), false);
  assert.equal(dl({ kind: 'user', id: 'u', role: 'operator' }), false);
  assert.equal(dl({ kind: 'share', certificateId: 'c', scope: 'status' }), false);
  assert.equal(dl({ kind: 'share', certificateId: 'x', scope: 'full_copy' }), false);
  assert.equal(dl({ kind: 'share', certificateId: 'c', scope: 'full_copy' }), true);
  assert.equal(dl({ kind: 'share', certificateId: 'c', scope: 'full_copy' }, { ...cert, status: 'revoked' }), false);
});

test('IP: IPv6 групується за /64', () => {
  assert.equal(ipBucket('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(ipBucket('2001:db8:1:2:3:4:5:6'), ipBucket('2001:db8:1:2::9'));
  assert.notEqual(ipBucket('2001:db8:1:2::1'), ipBucket('2001:db8:1:3::1'));
});

const sources = (dir: string) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).map((f) => ({ f, text: readFileSync(join(dir, f), 'utf8') }));
const src = join(import.meta.dirname, '../src');

test('межі: домен не залежить від адаптерів, адаптер QIP нічого не змінює в реєстрі', () => {
  for (const { f, text } of sources(join(src, 'domain'))) assert.doesNotMatch(text, /from '.*(adapters|api|web)\//, f);
  for (const { f, text } of sources(join(src, 'adapters/qip'))) {
    assert.doesNotMatch(text, /\b(UPDATE|DELETE FROM)\b/, f);
    for (const [, table] of text.matchAll(/INSERT INTO (\w+)/g)) assert.equal(table, 'audit_logs', f);
  }
});

test('форма: CIP-0030/082022 лише у placeholder', () => {
  const uses = sources(join(src, 'web')).flatMap(({ text }) => text.split('\n').filter((l) => l.includes('CIP-0030')));
  assert.equal(uses.length, 1);
  assert.match(uses[0]!, /placeholder="CIP-0030\/082022"/);
  assert.doesNotMatch(uses[0]!, /(defaultValue|value)=/);
});
