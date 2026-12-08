import path from 'node:path';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { MIGRATION_LOCK, migrateWithLock } from './migrator.js';

const folder = path.resolve(import.meta.dirname, '../../drizzle');
const client = () => postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });

describe('migrateWithLock', () => {
  it('waits for a concurrent migrator to release the lock, then releases its own', async () => {
    const holder = client();
    const migrator = client();
    try {
      await holder`select pg_advisory_lock(${MIGRATION_LOCK})`;
      let done = false;
      const run = migrateWithLock(migrator, folder).then(() => (done = true));
      await new Promise((r) => setTimeout(r, 200));
      expect(done).toBe(false);

      await holder`select pg_advisory_unlock(${MIGRATION_LOCK})`;
      await run;
      // Released afterwards: another session can take it immediately.
      const [row] = await holder`select pg_try_advisory_lock(${MIGRATION_LOCK}) as locked`;
      expect(row?.locked).toBe(true);
    } finally {
      await holder.end();
      await migrator.end();
    }
  });
});
