// npm run create-staff -- issuer commission@example.org "Ім'я Прізвище"
// Виконується власником схеми БД: застосунок сам службові ролі видавати не може.
import { createPool } from '../adapters/db.ts';

const [role, email, fullName] = process.argv.slice(2);
if (!['issuer', 'operator'].includes(role ?? '') || !email?.includes('@') || !fullName) {
  console.error('usage: create-staff <issuer|operator> <email> <full name>');
  process.exit(1);
}
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error('Set MIGRATION_DATABASE_URL (schema owner)');
const db = createPool(url);
try {
  await db.query('INSERT INTO users (email, full_name, role) VALUES ($1, $2, $3)', [email, fullName, role]);
  console.log(`${role} created`);
} finally {
  await db.end();
}
