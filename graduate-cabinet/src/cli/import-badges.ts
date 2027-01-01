// Масова видача з таблиці. Без --apply лише перевіряє файл і нічого не записує.
//   npm run import -- data.tsv --programmes programmes.json --files ./originals --issuer commission@example.org [--apply]
// Колонки: guide_id, badge_id, issue_date (ДД.ММ.РРРР), full_name, email, file; необов'язкові: notes, expires_on.
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { ApiError, type Deps, type UserSubject } from '../api/context.ts';
import { issueCertificate, type IssueInput } from '../api/registry.ts';
import { loadConfig } from '../config.ts';
import { parseCertificateNumber } from '../domain/verification/certificate-number.ts';
import { createDeps } from '../server.ts';

const REQUIRED = ['guide_id', 'badge_id', 'issue_date', 'full_name', 'email', 'file'];

/** CSV/TSV. Лапки мають значення лише на початку поля, тож «Сертифікат ГС "ВАГ"» без екранування читається дослівно. */
export function parseTable(text: string): Record<string, string>[] {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const header = src.slice(0, src.indexOf('\n') + 1 || undefined);
  const sep = ['\t', ';', ','].find((c) => header.includes(c)) ?? ',';
  const rows: string[][] = [[]];
  let i = 0;
  while (i < src.length) {
    let value = '';
    if (src[i] === '"') {
      for (i++; i < src.length; i++) {
        if (src[i] !== '"') value += src[i];
        else if (src[i + 1] === '"') { value += '"'; i++; } else break;
      }
      i++;
    }
    while (i < src.length && src[i] !== sep && src[i] !== '\n') value += src[i++];
    rows.at(-1)!.push(value.trim());
    if (src[i] === '\n' && i + 1 < src.length) rows.push([]);
    i++;
  }
  const [names = [], ...data] = rows;
  return data.filter((r) => r.some(Boolean)).map((r) => Object.fromEntries(names.map((n, k) => [n.toLowerCase(), r[k] ?? ''])));
}

/** ДД.ММ.РРРР → РРРР-ММ-ДД; неіснуючі дати на зразок 31.02 відхиляються. */
export function parseDate(value: string): string | null {
  const m = value.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(iso) ? iso : null;
}

/** OB MR + guide0001 + 2026-01-06 → OBMR-0001/012026 */
export function badgeNumber(badgeId: string, guideId: string, issuedOn: string): string | null {
  const guide = guideId.match(/^guide(\d+)$/i)?.[1];
  return guide ? parseCertificateNumber(`${badgeId}-${guide}/${issuedOn.slice(5, 7)}${issuedOn.slice(0, 4)}`) : null;
}

export interface ImportOptions { table: string; programmes: Record<string, string>; filesDir: string; actor: UserSubject; apply: boolean }
export interface ImportReport { ready: string[]; issued: string[]; skipped: string[]; errors: string[] }

export async function importBadges(d: Deps, o: ImportOptions): Promise<ImportReport> {
  const report: ImportReport = { ready: [], issued: [], skipped: [], errors: [] };
  const inputs: IssueInput[] = [];
  const seen = new Set<string>();
  for (const [i, row] of parseTable(o.table).entries()) {
    const line = i + 2;
    const fail = (message: string) => void report.errors.push(`рядок ${line}: ${message}`);
    const missing = REQUIRED.filter((c) => !row[c]);
    if (missing.length) { fail(`немає даних: ${missing.join(', ')}`); continue; }
    const programme = Object.hasOwn(o.programmes, row.badge_id!) ? o.programmes[row.badge_id!] : undefined;
    if (!programme) { fail(`невідомий код ${row.badge_id}`); continue; }
    const issuedOn = parseDate(row.issue_date!);
    if (!issuedOn) { fail(`хибна дата видачі ${row.issue_date}`); continue; }
    const expiresOn = row.expires_on ? parseDate(row.expires_on) : undefined; // порожньо = безстроково
    if (expiresOn === null || (expiresOn && expiresOn < issuedOn)) { fail(`хибний строк дії ${row.expires_on}`); continue; }
    if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(row.email!)) { fail('хибний email'); continue; }
    const number = badgeNumber(row.badge_id!, row.guide_id!, issuedOn);
    if (!number) { fail(`не вдалося утворити номер із ${row.guide_id} / ${row.badge_id}`); continue; }
    if (seen.has(number)) { fail(`повтор ${number}`); continue; }
    seen.add(number);
    const file = row.file!;
    const data = basename(file) === file ? await readFile(join(o.filesDir, file)).catch(() => null) : null;
    if (!data) { fail(`немає файлу ${file}`); continue; }
    if (await d.qip.findByNumber(number)) { report.skipped.push(number); continue; }
    report.ready.push(number);
    inputs.push({
      number, documentType: 'school_certificate', holder: { email: row.email!, fullName: row.full_name! }, programme, issuedOn,
      ...(expiresOn ? { expiresOn } : {}), documentBase64: data.toString('base64'), reason: `Імпорт: ${row.notes || 'перенесення з реєстру ВАГ'}`,
    });
  }
  // Помилка хоча б в одному рядку зупиняє весь імпорт до першого запису.
  if (!o.apply || report.errors.length) return report;
  for (const input of inputs) {
    try {
      await issueCertificate(d, o.actor, input);
      report.issued.push(input.number);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      report.errors.push(`${input.number}: ${e.message}`);
    }
  }
  return report;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { programmes: { type: 'string' }, files: { type: 'string' }, issuer: { type: 'string' }, apply: { type: 'boolean', default: false } },
  });
  if (!positionals[0] || !values.programmes || !values.files || !values.issuer) {
    console.error('usage: import <table> --programmes <json> --files <dir> --issuer <email> [--apply]');
    process.exit(1);
  }
  const d = createDeps(loadConfig(process.env));
  try {
    const { rows } = await d.db.query(`SELECT id FROM users WHERE lower(email) = lower($1) AND role = 'issuer' AND is_active`, [values.issuer]);
    if (!rows[0]) throw new Error('Активного емітента з такою поштою немає');
    const r = await importBadges(d, {
      table: await readFile(positionals[0], 'utf8'), programmes: JSON.parse(await readFile(values.programmes, 'utf8')),
      filesDir: values.files, actor: { kind: 'user', role: 'issuer', id: rows[0].id }, apply: values.apply,
    });
    for (const e of r.errors) console.error(`ПОМИЛКА ${e}`);
    console.log(`Готові: ${r.ready.length}. Уже в реєстрі: ${r.skipped.length}. Видано: ${r.issued.length}. Помилок: ${r.errors.length}.`);
    if (!values.apply) console.log('Перевірка без запису. Щоб видати, додайте --apply.');
    if (r.errors.length) process.exitCode = 1;
  } finally {
    await d.db.end();
  }
}
