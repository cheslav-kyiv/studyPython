import pg from 'pg';

pg.types.setTypeParser(1082, (v) => v); // date → 'YYYY-MM-DD' без зсуву часового поясу
pg.types.setTypeParser(20, Number); // bigint (seq, count) у межах безпечних цілих

export type Db = pg.Pool;
export type Tx = pg.PoolClient;
export type Queryable = pg.Pool | pg.PoolClient;

export const createPool = (connectionString: string, role?: string): Db =>
  new pg.Pool({ connectionString, max: 10, ...(role ? { options: `-c role=${role}` } : {}) });

/** actor/reason потрапляють у налаштування транзакції, які перевіряють тригери БД. */
export async function withTx<T>(db: Db, fn: (tx: Tx) => Promise<T>, ctx: { actorId?: string; reason?: string } = {}): Promise<T> {
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    await tx.query(`SELECT set_config('gc.actor_id', $1, true), set_config('gc.reason', $2, true)`, [ctx.actorId ?? '', ctx.reason ?? '']);
    const result = await fn(tx);
    await tx.query('COMMIT');
    return result;
  } catch (e) {
    await tx.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    tx.release();
  }
}

/** Застосунок не повинен мати змоги переписати журнал навіть у разі помилки в коді. */
export async function runtimeRoleIsSafe(db: Db): Promise<boolean> {
  const { rows } = await db.query(`
    SELECT NOT (has_table_privilege(current_user, 'audit_logs', 'UPDATE')
             OR has_table_privilege(current_user, 'audit_logs', 'DELETE')
             OR has_table_privilege(session_user, 'audit_logs', 'DELETE')) AS safe`);
  return rows[0].safe;
}
