// Generates missing instance keys on first boot; see lib/instance-keys.ts.
//   tsx packages/server/src/scripts/ensure-keys.ts
import postgres from 'postgres';
import { ensureKeys } from '../lib/instance-keys.js';

const dir = process.env.PLAINSPACE_KEYS_DIR || '/keys';

// Only reached when a key is missing, so deployments that pass every key in the
// environment never connect here.
const databaseHasData = async (): Promise<boolean> => {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL must be set (see .env.example)');
  const sql = postgres(connectionString, { max: 1 });
  try {
    const [row] = await sql<{ found: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
      ) AS found`;
    return row.found;
  } finally {
    await sql.end();
  }
};

try {
  const generated = await ensureKeys({ env: process.env, dir, databaseHasData });
  if (generated.length > 0) {
    console.log(`Generated ${generated.join(', ')} in ${dir}. Back up this directory now.`);
  }
} catch (err: unknown) {
  console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
