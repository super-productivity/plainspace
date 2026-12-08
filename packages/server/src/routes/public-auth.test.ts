import { beforeEach, describe, expect, it, vi } from 'vitest';

// Stub only the SMTP send so the magic-link minting runs against the real DB
// without reaching for a mail server. Other email senders keep their real
// implementations (createApp mounts routes that import them).
vi.mock('../services/email.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/email.js')>()),
  sendSpacesList: vi.fn().mockResolvedValue(undefined),
  sendVerificationCode: vi.fn().mockResolvedValue(undefined),
}));

import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { createApp } from '../app.js';
import { db } from '../db/connection.js';
import { loginVerifications, members, memberTokens } from '../db/schema.js';
import { emailIndex, hashCode } from '../lib/email-crypto.js';
import { sendSpacesList, sendVerificationCode } from '../services/email.js';
import { addMember, authedMember, createProject } from '../../test/helpers.js';

const app = createApp();

beforeEach(() => vi.clearAllMocks());

// getClientIp() reads the node-server connection info, which app.request()
// doesn't populate; supply a stub so the rate-limit IP lookup resolves.
const connEnv = {
  incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 1234, remoteFamily: 'IPv4' } },
} as unknown as Parameters<typeof app.request>[2];

async function findSpaces(email: string): Promise<Response> {
  return app.request(
    '/api/auth/find-spaces',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    },
    connEnv,
  );
}

function uniqueEmail(): string {
  return `magic-${randomBytes(5).toString('hex')}@example.com`;
}

async function requestCreationCode(email: string): Promise<Response> {
  return app.request(
    '/api/auth/request-creation-code',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    },
    connEnv,
  );
}

describe('POST /api/auth/request-creation-code — per-inbox code throttle', () => {
  it('throttles +tag aliases of the same inbox so a victim cannot be email-bombed', async () => {
    // Unique base so the module-level in-memory limiter cannot leak across tests.
    const base = uniqueEmail();
    const [local, domain] = base.split('@');
    const plusTagged = `${local}+2@${domain}`;

    const first = await requestCreationCode(base);
    expect(first.status).toBe(200);

    // Same inbox via a +tag alias: distinct exact address, same plus-stripped
    // key — must be throttled, not sent a second code.
    const second = await requestCreationCode(plusTagged);
    expect(second.status).toBe(429);
    expect(sendVerificationCode).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/auth/find-spaces — magic recovery links', () => {
  it.each(['space code', 'emailed links'])(
    'opens an API-created Space as its creator using %s without an existing session',
    async (recoveryMethod) => {
      const email = uniqueEmail();
      const home = await createProject('Original Space');
      const owner = await authedMember(home.project.id, { email });
      const tokenResponse = await app.request(
        `/api/projects/${home.project.slug}/auth/api-tokens`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner.token}` },
        },
      );
      expect(tokenResponse.status).toBe(201);
      const { token } = await tokenResponse.json();
      const created = await app.request('/api/integration/spaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: 'Grocery list' }),
      });
      expect(created.status).toBe(201);
      const { project, memberId } = await created.json();
      expect(
        await db.select().from(memberTokens).where(eq(memberTokens.memberId, memberId)),
      ).toHaveLength(0);

      if (recoveryMethod === 'emailed links') {
        expect((await findSpaces(email)).status).toBe(200);
        await expect.poll(() => vi.mocked(sendSpacesList).mock.calls.length).toBe(1);
        expect(sendSpacesList).toHaveBeenCalledWith(
          email,
          expect.arrayContaining([
            expect.objectContaining({ slug: project.slug, name: 'Grocery list' }),
          ]),
        );
      } else {
        const requested = await app.request(
          `/api/projects/${project.slug}/auth/request-login-code`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email }),
          },
          connEnv,
        );
        expect(requested.status).toBe(200);
      }

      // Codes are stored hashed; take the plaintext from the stubbed send.
      const code =
        recoveryMethod === 'emailed links'
          ? vi.mocked(sendSpacesList).mock.lastCall![1].find((s) => s.slug === project.slug)!.code
          : vi.mocked(sendVerificationCode).mock.lastCall![1];
      const recovered = await app.request(
        `/api/projects/${project.slug}/auth/verify-login-code`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, code }),
        },
        connEnv,
      );
      expect(recovered.status).toBe(200);
      const session = await recovered.json();
      expect(session.member).toMatchObject({ id: memberId, isCreator: true, role: 'admin' });
      const opened = await app.request(`/api/projects/${project.slug}`, {
        headers: { Authorization: `Bearer ${session.token}` },
      });
      expect(opened.status).toBe(200);
      expect((await opened.json()).project.name).toBe('Grocery list');
    },
  );

  it('mints one single-use code per verified Space and never rotates a token', async () => {
    const email = uniqueEmail();
    const a = await createProject('Space A');
    const b = await createProject('Space B');
    const memberA = await addMember(a.project.id, { email });
    const memberB = await addMember(b.project.id, { email });
    // A Space this email is NOT a member of must get no code.
    const c = await createProject('Space C');
    await addMember(c.project.id, { email: uniqueEmail() });

    const sessionHashes = async (memberId: string) =>
      (await db.select().from(memberTokens).where(eq(memberTokens.memberId, memberId))).map(
        (s) => s.tokenHash,
      );
    const beforeA = await sessionHashes(memberA.id);
    const beforeB = await sessionHashes(memberB.id);

    const res = await findSpaces(email);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { message: string; devSpaces?: unknown };
    expect(body.message).toMatch(/if that email is connected/i);
    // The generic response must not leak the matches (devSpaces is dev-only).
    expect(body.devSpaces).toBeUndefined();

    const lookup = emailIndex(email);
    // Minting runs off the response path (timing-oracle defense), so wait for it.
    await expect
      .poll(
        async () =>
          (
            await db
              .select()
              .from(loginVerifications)
              .where(eq(loginVerifications.emailLookup, lookup))
          ).length,
      )
      .toBe(2);

    const rows = await db
      .select()
      .from(loginVerifications)
      .where(eq(loginVerifications.emailLookup, lookup));
    expect(new Set(rows.map((r) => r.projectId))).toEqual(new Set([a.project.id, b.project.id]));
    await expect.poll(() => vi.mocked(sendSpacesList).mock.calls.length).toBe(1);
    const sent = vi.mocked(sendSpacesList).mock.lastCall![1];
    // Stored only as keyed hashes of the emailed codes, never in plaintext.
    expect(new Set(rows.map((r) => r.codeHash))).toEqual(
      new Set(sent.map((s) => hashCode(s.code))),
    );
    for (const row of rows) {
      expect(row.usedAt).toBeNull();
      expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now());
    }

    // The security invariant: minting must not rotate (invalidate) any session,
    // so submitting someone's email can never log them out.
    expect(await sessionHashes(memberA.id)).toEqual(beforeA);
    expect(await sessionHashes(memberB.id)).toEqual(beforeB);

    expect(sendSpacesList).toHaveBeenCalledTimes(1);
  });

  it('mints nothing for an email with no verified membership', async () => {
    const email = uniqueEmail();
    const p = await createProject('Space D');
    const member = await addMember(p.project.id, { email });
    // addMember auto-verifies emailed members; flip it back to unverified.
    await db.update(members).set({ emailVerified: false }).where(eq(members.id, member.id));

    const res = await findSpaces(email);
    expect(res.status).toBe(200);

    // Give any (incorrect) background minting a chance to run, then assert none.
    await new Promise((resolve) => setTimeout(resolve, 75));
    const rows = await db
      .select()
      .from(loginVerifications)
      .where(eq(loginVerifications.emailLookup, emailIndex(email)));
    expect(rows).toHaveLength(0);
  });
});
