// Вигадані дані для локального запуску. У production не працює.
import { createPool } from '../adapters/db.ts';
import { activateConfiguredKey, changeStatus, issueCertificate, type IssueInput } from '../api/registry.ts';
import { loadConfig } from '../config.ts';
import { createDeps } from '../server.ts';

const config = loadConfig(process.env);
if (config.production) throw new Error('seed:demo is for development only');

const owner = createPool(process.env.MIGRATION_DATABASE_URL!);
const staff = async (role: string, email: string) =>
  (await owner.query(`INSERT INTO users (email, full_name, role) VALUES ($1, $2, $3)
    ON CONFLICT (lower(email)) DO UPDATE SET full_name = excluded.full_name RETURNING id`, [email, `Демо ${role}`, role])).rows[0].id;
const issuer = { kind: 'user', role: 'issuer', id: await staff('issuer', 'issuer@example.org') } as const;
await staff('operator', 'operator@example.org');
await owner.end();

const d = createDeps(config);
await activateConfiguredKey(d, issuer);
const pdf = (n: string) => Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 420 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length ${39 + n.length}>>stream
BT /F1 20 Tf 40 150 Td (DEMO ${n}) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`).toString('base64');
const issue = (number: string, extra: Partial<IssueInput> = {}) => issueCertificate(d, issuer, {
  number, documentType: 'school_certificate', holder: { email: 'graduate@example.org', fullName: 'Демо Випускник' },
  programme: 'Демонстраційна програма', issuedOn: '2026-09-01', documentBase64: pdf(number), reason: 'Демо-видача', ...extra,
});
await issue('DEMO-0001/092026', { level: 'Базовий' });
await issue('DEMO-0002/092026', { documentType: 'qualification_record', expiresOn: '2029-09-01', evidenceUrl: 'https://example.org/badge.json' });
await changeStatus(d, issuer, await issue('DEMO-0003/092026'), 'suspended', 'Демо: перевірка даних');
await changeStatus(d, issuer, await issue('DEMO-0004/092026'), 'revoked', 'Демо: помилкова видача');
await issue('DEMO-0005/092026', { expiresOn: '2026-10-01' });
await d.db.end();
console.log('demo data: graduate@example.org, issuer@example.org, operator@example.org');
