import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';

const serverDir = fileURLToPath(new URL('../..', import.meta.url));
const journal = JSON.parse(
  readFileSync(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8'),
) as { entries: unknown[] };

// Runs the real `db:migrate` entrypoint against a throwaway database.
describe('db/migrate', () => {
  it('applies every migration to an empty database and is idempotent', async () => {
    const base = new URL(process.env.DATABASE_URL!);
    const dbName = `${base.pathname.slice(1)}_migrate`;
    const adminUrl = new URL(base);
    adminUrl.pathname = '/postgres';
    const admin = postgres(adminUrl.toString(), { max: 1 });
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}"`);
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    const target = new URL(base);
    target.pathname = `/${dbName}`;
    const run = () =>
      promisify(execFile)('npx', ['tsx', 'src/db/migrate.ts'], {
        cwd: serverDir,
        env: { ...process.env, DATABASE_URL: target.toString() },
      });

    try {
      expect((await run()).stdout).toContain('Migrations complete.');
      expect((await run()).stdout).toContain('Migrations complete.');

      const sql = postgres(target.toString(), { max: 1 });
      const [{ n }] = await sql<
        { n: number }[]
      >`select count(*)::int as n from drizzle.__drizzle_migrations`;
      const [{ exists }] = await sql<
        { exists: boolean }[]
      >`select to_regclass('public.members') is not null as exists`;
      await sql.end();
      expect(n).toBe(journal.entries.length);
      expect(exists).toBe(true);
    } finally {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);
});
