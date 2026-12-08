import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../db/connection.js';
import { creationVerifications, dsaNotices, members, projects } from '../db/schema.js';
import { encryptedEmailFields, hashCode } from '../lib/email-crypto.js';
import { addMember, createProject } from '../../test/helpers.js';

const script = fileURLToPath(new URL('./erase-email.ts', import.meta.url));
const run = (...args: string[]) =>
  promisify(execFile)('npx', ['tsx', script, ...args], { env: process.env });

const EMAIL = 'erase-me@example.com';

// One membership of each kind the script distinguishes, plus loose rows.
async function seed() {
  const joined = await createProject('Joined');
  await addMember(joined.project.id, { displayName: 'Keeper' });
  const membership = await addMember(joined.project.id, { email: EMAIL });

  const solo = await createProject('Solo');
  const soloCreator = await addMember(solo.project.id, { email: EMAIL });
  await db.update(members).set({ isCreator: true }).where(eq(members.id, soloCreator.id));

  const shared = await createProject('Shared');
  const sharedCreator = await addMember(shared.project.id, { email: EMAIL });
  await db.update(members).set({ isCreator: true }).where(eq(members.id, sharedCreator.id));
  await addMember(shared.project.id);

  const email = encryptedEmailFields(EMAIL);
  await db
    .insert(creationVerifications)
    .values({ ...email, codeHash: hashCode('123456'), expiresAt: new Date(Date.now() + 60_000) });
  await db.insert(dsaNotices).values({
    contentLocation: 'x',
    category: 'other',
    reason: 'A notice from the person being erased',
    goodFaithConfirmed: true,
    submitterEmailCiphertext: email.emailCiphertext,
    submitterEmailIv: email.emailIv,
    submitterEmailLookup: email.emailLookup,
  });
  return { membership, solo: solo.project.id, shared: shared.project.id, sharedCreator };
}

const exists = async (table: typeof members | typeof projects, id: string) =>
  (await db.select({ id: table.id }).from(table).where(eq(table.id, id))).length > 0;

describe('scripts/erase-email', () => {
  it('dry run reports the plan and deletes nothing', async () => {
    const s = await seed();
    const { stdout } = await run(EMAIL);

    expect(stdout).toContain('remove membership');
    expect(stdout).toContain('DELETE SPACE (sole member)');
    expect(stdout).toContain('SKIP: creator, 1 other member(s)');
    expect(stdout).toContain('Dry run');
    expect(await exists(members, s.membership.id)).toBe(true);
    expect(await exists(projects, s.solo)).toBe(true);
    expect(await db.select().from(creationVerifications)).toHaveLength(1);
  }, 30_000);

  it('--yes removes memberships and sole-member Spaces, skips shared creators, keeps DSA notices', async () => {
    const s = await seed();
    await run(EMAIL, '--yes');

    expect(await exists(members, s.membership.id)).toBe(false);
    expect(await exists(projects, s.solo)).toBe(false);
    expect(await exists(projects, s.shared)).toBe(true);
    expect(await exists(members, s.sharedCreator.id)).toBe(true);
    expect(await db.select().from(creationVerifications)).toHaveLength(0);
    expect(await db.select().from(dsaNotices)).toHaveLength(1);
  }, 30_000);

  it('rejects a missing or malformed email', async () => {
    await expect(run('not-an-email')).rejects.toThrow(/usage/);
  }, 30_000);
});
