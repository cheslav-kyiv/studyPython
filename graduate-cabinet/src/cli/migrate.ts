import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPool, withTx } from '../adapters/db.ts';

export async function migrate(connectionString: string) {
  const db = createPool(connectionString);
  try {
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const dir = join(import.meta.dirname, '../../migrations');
    for (const name of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
      const sql = await readFile(join(dir, name), 'utf8');
      await withTx(db, async (tx) => {
        await tx.query('LOCK TABLE schema_migrations');
        if ((await tx.query('SELECT 1 FROM schema_migrations WHERE name = $1', [name])).rowCount) return;
        await tx.query(sql);
        await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      });
    }
  } finally {
    await db.end();
  }
}

if (import.meta.main) {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('Set MIGRATION_DATABASE_URL (schema owner)');
  await migrate(url);
  console.log('migrations applied');
}
