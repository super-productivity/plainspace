import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import type { Sql } from 'postgres';

// Distinct from the sweeper keys in lib/advisory-lock.ts.
export const MIGRATION_LOCK = 3;

// Drizzle's migrator takes no lock, and entrypoint.sh migrates on every boot,
// so two containers booting together (deploy overlap, a RUN_SWEEPERS=0
// replica) would race on the same migration. A session-level advisory lock
// serializes them: the second waits, then finds nothing left to apply.
// `sql` must be a `max: 1` client so lock, migration and unlock share one
// session; the lock also drops if the process dies mid-migration.
export async function migrateWithLock(sql: Sql, migrationsFolder: string): Promise<void> {
  await sql`select pg_advisory_lock(${MIGRATION_LOCK})`;
  try {
    await migrate(drizzle(sql), { migrationsFolder });
  } finally {
    await sql`select pg_advisory_unlock(${MIGRATION_LOCK})`;
  }
}
