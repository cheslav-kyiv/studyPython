import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { badgeNumber, importBadges, parseDate, parseTable } from '../src/cli/import-badges.ts';
import { createHarness, pdf, type Harness } from './harness.ts';

let h: Harness;
const files = mkdtempSync(join(tmpdir(), 'gc-import-'));
before(async () => { h = await createHarness(); writeFileSync(join(files, 'a.pdf'), pdf('a')); });
after(async () => { await h.close(); rmSync(files, { recursive: true, force: true }); });

const HEAD = 'guide_id\tbadge_id\tissue_date\tnotes\temail\tfull_name\tfile\texpires_on';
const run = async (lines: string[], apply = true) => importBadges(h.deps, {
  table: [HEAD, ...lines].join('\r\n'), programmes: { 'OB MR': 'Програма MR', 'OB LNT': 'Програма LNT' }, filesDir: files, apply,
  actor: { kind: 'user', role: 'issuer', id: (await h.root.query(`SELECT id FROM users WHERE role = 'issuer'`)).rows[0].id },
});
const row = (guide: string, badge: string, date: string, extra = '') => `${guide}\t${badge}\t${date}\tСертифікат ГС "ВАГ"\t${guide}@example.org\tДемо ${guide}\ta.pdf\t${extra}`;

test('розбір таблиці, дат і номерів', () => {
  assert.equal(parseTable('a\tb\nСертифікат ГС "ВАГ"\t2\n')[0]!.a, 'Сертифікат ГС "ВАГ"');
  assert.deepEqual(parseTable('\uFEFFa;b\r\n"x;""y""";\r\n\r\n'), [{ a: 'x;"y"', b: '' }]);
  assert.equal(parseDate('06.01.2026'), '2026-01-06');
  for (const bad of ['31.02.2026', '2026-01-06', '6.1.2026']) assert.equal(parseDate(bad), null);
  assert.equal(badgeNumber('OB MR', 'guide0001', '2026-01-06'), 'OBMR-0001/012026');
});

test('перевірка без --apply нічого не записує; повторний імпорт безпечний', async () => {
  const lines = [row('guide9001', 'OB MR', '06.01.2026'), row('guide9001', 'OB LNT', '01.02.2026', '01.02.2027')];
  assert.equal((await run(lines, false)).ready.length, 2);
  assert.equal((await h.verify('OBMR-9001/012026')).statusCode, 404);
  assert.equal((await run(lines)).issued.length, 2);
  const again = await run(lines);
  assert.deepEqual([again.issued.length, again.skipped.length, again.errors.length], [0, 2, 0]);
  const unlimited = (await h.verify('OBMR-9001/012026')).json();
  assert.deepEqual([unlimited.status, unlimited.expiresOn], ['active', null]); // строк не вказано = безстроково
  assert.equal((await h.verify('OBLNT-9001/022026')).json().expiresOn, '2027-02-01');
});

test('одна помилка зупиняє весь імпорт', async () => {
  const r = await run([
    row('guide9002', 'OB MR', '06.01.2026'), row('guide9002', 'OB NT', '01.02.2026'), row('guide9003', 'OB MR', '31.02.2026'),
    row('guide9002', 'OB MR', '07.01.2026'), row('guide9004', 'OB MR', '06.01.2026').replace('a.pdf', '../a.pdf'),
  ]);
  assert.equal(r.errors.length, 4);
  assert.match(r.errors[0]!, /рядок 3: невідомий код OB NT/);
  assert.equal(r.issued.length, 0);
  assert.equal((await h.verify('OBMR-9002/012026')).statusCode, 404);
});
