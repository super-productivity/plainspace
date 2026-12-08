import { describe, expect, it, vi } from 'vitest';

// Stub only the SMTP send: under NODE_ENV=test it fails, and request-login-code's
// failure handler then deletes the code row out from under the test.
vi.mock('../services/email.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/email.js')>()),
  sendVerificationCode: vi.fn().mockResolvedValue(undefined),
}));

import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { TOS_VERSION } from '@plainspace/shared';
import { createApp } from '../app.js';
import { db } from '../db/connection.js';
import { loginVerifications, members, memberTokens } from '../db/schema.js';
import { hashToken } from '../lib/crypto.js';
import {
  isSessionLive,
  MEMBER_SESSION_MAX_AGE_MS,
  MEMBER_SESSION_TTL_MS,
} from '../lib/member-tokens.js';
import { encryptedEmailFields, hashCode } from '../lib/email-crypto.js';
import { sendVerificationCode } from '../services/email.js';
import { createProject } from '../../test/helpers.js';

const app = createApp();

// Codes are stored hashed, so read the plaintext from the stubbed send.
const emailedCode = (): string => vi.mocked(sendVerificationCode).mock.lastCall![1];

// getClientIp() reads node-server connection info that app.request() doesn't
// populate; supply a stub so the rate-limit IP lookup resolves.
const connEnv = {
  incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 1234, remoteFamily: 'IPv4' } },
} as unknown as Parameters<typeof app.request>[2];

// A verified member with a KNOWN bearer token, so the test can both recover its
// email and check whether that pre-existing token still authenticates.
async function verifiedMemberWithToken(
  projectId: string,
  email: string,
): Promise<{ id: string; token: string }> {
  const token = randomBytes(16).toString('hex');
  const [row] = await db
    .insert(members)
    .values({
      projectId,
      displayName: 'Owner',
      color: '#000000',
      avatarIndex: 0,
      ...encryptedEmailFields(email),
      emailVerified: true,
      tosVersion: TOS_VERSION,
      tosAcceptedAt: new Date(),
    })
    .returning();
  await db.insert(memberTokens).values({ tokenHash: hashToken(token), memberId: row.id });
  return { id: row.id, token };
}

// terms-status is the cheapest authenticated GET; a 200 means the token is live.
async function authed(slug: string, token: string): Promise<Response> {
  return app.request(
    `/api/projects/${slug}/auth/terms-status`,
    { headers: { Authorization: `Bearer ${token}` } },
    connEnv,
  );
}

describe('POST /api/projects/:slug/auth/verify-login-code — additive sessions', () => {
  it('issues a new session without invalidating the existing one (no cross-device logout)', async () => {
    const email = `additive-${randomBytes(4).toString('hex')}@example.com`;
    const { project } = await createProject('Recover Space');
    const { id: memberId, token: existing } = await verifiedMemberWithToken(project.id, email);

    // Device A's session works before any recovery happens.
    expect((await authed(project.slug, existing)).status).toBe(200);

    // Device B recovers by email: request a code (test mode doesn't echo it, so
    // read it from the DB) and redeem it.
    const reqRes = await app.request(
      `/api/projects/${project.slug}/auth/request-login-code`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      },
      connEnv,
    );
    expect(reqRes.status).toBe(200);
    const code = emailedCode();
    // Stored only as its keyed hash, never in plaintext.
    const [pending] = await db
      .select()
      .from(loginVerifications)
      .where(eq(loginVerifications.projectId, project.id));
    expect(pending.codeHash).toBe(hashCode(code));
    expect(pending.codeHash).not.toContain(code);

    const verifyRes = await app.request(
      `/api/projects/${project.slug}/auth/verify-login-code`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code }),
      },
      connEnv,
    );
    expect(verifyRes.status).toBe(200);
    const fresh = (await verifyRes.json()) as { token: string };
    expect(fresh.token).toBeTruthy();
    expect(fresh.token).not.toBe(existing);

    // The fix: device B's new session works AND device A's pre-existing session
    // is still valid. Both members.member_tokens rows authenticate.
    expect((await authed(project.slug, fresh.token)).status).toBe(200);
    expect((await authed(project.slug, existing)).status).toBe(200);

    // Two live sessions for the one member, not a single rotated slot.
    const sessions = await db
      .select()
      .from(memberTokens)
      .where(eq(memberTokens.memberId, memberId));
    expect(sessions).toHaveLength(2);
  });
});

describe('POST /api/projects/:slug/auth/verify-login-code — failure paths', () => {
  let ip = 1;
  const verify = (slug: string, body: object) =>
    app.request(
      `/api/projects/${slug}/auth/verify-login-code`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      {
        incoming: {
          socket: { remoteAddress: `10.89.0.${ip++}`, remotePort: 1, remoteFamily: 'IPv4' },
        },
      } as unknown as Parameters<typeof app.request>[2],
    );
  const plant = (projectId: string, email: string, opts: { expiresAt?: Date; usedAt?: Date }) =>
    db.insert(loginVerifications).values({
      projectId,
      ...encryptedEmailFields(email),
      codeHash: hashCode('123456'),
      expiresAt: opts.expiresAt ?? new Date(Date.now() + 60_000),
      usedAt: opts.usedAt ?? null,
    });
  const freshEmail = () => `fail-${randomBytes(4).toString('hex')}@example.com`;

  it('422s a malformed email or code', async () => {
    const { project } = await createProject();
    expect((await verify(project.slug, { email: 'nope', code: '123456' })).status).toBe(422);
    expect((await verify(project.slug, { email: freshEmail(), code: '12ab56' })).status).toBe(422);
  });

  it('400s a wrong, expired or already-used code without issuing a session', async () => {
    const { project } = await createProject();
    const wrong = freshEmail();
    const expired = freshEmail();
    const used = freshEmail();
    for (const email of [wrong, expired, used]) await verifiedMemberWithToken(project.id, email);
    await plant(project.id, wrong, {});
    await plant(project.id, expired, { expiresAt: new Date(Date.now() - 1000) });
    await plant(project.id, used, { usedAt: new Date() });
    const before = await db.select().from(memberTokens);

    expect((await verify(project.slug, { email: wrong, code: '654321' })).status).toBe(400);
    expect((await verify(project.slug, { email: expired, code: '123456' })).status).toBe(400);
    expect((await verify(project.slug, { email: used, code: '123456' })).status).toBe(400);
    expect(await db.select().from(memberTokens)).toHaveLength(before.length);
  });

  it('400s a valid code when no verified member owns the email, and burns the code', async () => {
    const { project } = await createProject();
    const email = freshEmail();
    await plant(project.id, email, {});

    expect((await verify(project.slug, { email, code: '123456' })).status).toBe(400);
    const [row] = await db
      .select()
      .from(loginVerifications)
      .where(eq(loginVerifications.projectId, project.id));
    expect(row.usedAt).not.toBeNull();
  });

  it('a code is single-use: replaying a redeemed code fails', async () => {
    const { project } = await createProject();
    const email = freshEmail();
    await verifiedMemberWithToken(project.id, email);
    await plant(project.id, email, {});

    expect((await verify(project.slug, { email, code: '123456' })).status).toBe(200);
    expect((await verify(project.slug, { email, code: '123456' })).status).toBe(400);
  });
});

describe('login-code rate limits', () => {
  let ip = 1;
  const freshEnv = () =>
    ({
      incoming: {
        socket: { remoteAddress: `10.88.0.${ip++}`, remotePort: 1, remoteFamily: 'IPv4' },
      },
    }) as unknown as Parameters<typeof app.request>[2];
  const post = (slug: string, path: string, body: object) =>
    app.request(
      `/api/projects/${slug}/auth/${path}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      freshEnv(),
    );

  it("a stranger's Space can't lock a victim out of email sign-in", async () => {
    const email = `victim-${randomBytes(4).toString('hex')}@example.com`;
    const { project: home } = await createProject('Victim Space');
    await verifiedMemberWithToken(home.id, email);
    const { project: attacker } = await createProject('Attacker Space');

    // Burn attempts against the victim's email from a Space they're not in.
    expect((await post(attacker.slug, 'request-login-code', { email })).status).toBe(200);
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      statuses.push(
        (await post(attacker.slug, 'verify-login-code', { email, code: '000000' })).status,
      );
    }
    expect(statuses.at(-1)).toBe(429);

    // The victim still gets a code and can redeem it.
    expect((await post(home.slug, 'request-login-code', { email })).status).toBe(200);
    const res = await post(home.slug, 'verify-login-code', { email, code: emailedCode() });
    expect(res.status).toBe(200);
  });
  it('refunds the per-email slot when the code email fails to send', async () => {
    const email = `smtp-${randomBytes(4).toString('hex')}@example.com`;
    const { project } = await createProject('Flaky SMTP');
    await verifiedMemberWithToken(project.id, email);
    const send = vi.mocked(sendVerificationCode);
    send.mockClear();
    send.mockRejectedValueOnce(new Error('SMTP send failed'));

    expect((await post(project.slug, 'request-login-code', { email })).status).toBe(200);
    // The failure handler runs off the response path; wait for it to drop the row.
    await expect
      .poll(
        async () =>
          (
            await db
              .select()
              .from(loginVerifications)
              .where(eq(loginVerifications.projectId, project.id))
          ).length,
      )
      .toBe(0);

    // An immediate retry gets a fresh code instead of waiting out the window.
    expect((await post(project.slug, 'request-login-code', { email })).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
    const res = await post(project.slug, 'verify-login-code', { email, code: emailedCode() });
    expect(res.status).toBe(200);
  });
});

describe('member session lifecycle', () => {
  it('rejects a bearer token once its idle window has lapsed', async () => {
    const { project } = await createProject('Expired session');
    const { token } = await verifiedMemberWithToken(project.id, 'expired@example.com');
    await db
      .update(memberTokens)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(memberTokens.tokenHash, hashToken(token)));

    expect((await authed(project.slug, token)).status).toBe(401);
  });

  it('slides the expiry forward for a session past its halfway mark', async () => {
    const { project } = await createProject('Sliding session');
    const { token } = await verifiedMemberWithToken(project.id, 'sliding@example.com');
    const stale = new Date(Date.now() + MEMBER_SESSION_TTL_MS / 4);
    await db
      .update(memberTokens)
      .set({ expiresAt: stale })
      .where(eq(memberTokens.tokenHash, hashToken(token)));

    expect((await authed(project.slug, token)).status).toBe(200);

    const [row] = await db
      .select()
      .from(memberTokens)
      .where(eq(memberTokens.tokenHash, hashToken(token)));
    // Renewed to a full window rather than merely surviving the request.
    expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now() + MEMBER_SESSION_TTL_MS - 60 * 1000);
  });

  it('never slides a session past its absolute age ceiling', async () => {
    const { project } = await createProject('Capped session');
    const { token } = await verifiedMemberWithToken(project.id, 'capped@example.com');
    // Issued 80 days ago and still live: renewal is due, but only 10 days of
    // headroom remain before the 90-day ceiling.
    const createdAt = new Date(Date.now() - 80 * 24 * 60 * 60 * 1000);
    await db
      .update(memberTokens)
      .set({ createdAt, expiresAt: new Date(Date.now() + MEMBER_SESSION_TTL_MS / 4) })
      .where(eq(memberTokens.tokenHash, hashToken(token)));

    expect((await authed(project.slug, token)).status).toBe(200);

    const [row] = await db
      .select()
      .from(memberTokens)
      .where(eq(memberTokens.tokenHash, hashToken(token)));
    const ceiling = createdAt.getTime() + MEMBER_SESSION_MAX_AGE_MS;
    expect(row.expiresAt.getTime()).toBe(ceiling);
    // The ceiling binds, so this is well short of a full TTL from now.
    expect(row.expiresAt.getTime()).toBeLessThan(Date.now() + MEMBER_SESSION_TTL_MS);
  });

  it('rejects a session that has reached its absolute age ceiling', async () => {
    const { project } = await createProject('Aged out session');
    const { token } = await verifiedMemberWithToken(project.id, 'aged@example.com');
    // Live by expires_at, but issued longer ago than the ceiling allows: the
    // capped renewal can never have produced this, so it must not authenticate.
    await db
      .update(memberTokens)
      .set({
        createdAt: new Date(Date.now() - MEMBER_SESSION_MAX_AGE_MS - 1000),
        expiresAt: new Date(Date.now() + MEMBER_SESSION_TTL_MS),
      })
      .where(eq(memberTokens.tokenHash, hashToken(token)));

    expect((await authed(project.slug, token)).status).toBe(401);
  });

  it('does not rewrite a session already pinned at its ceiling', async () => {
    const { project } = await createProject('Pinned session');
    const { token } = await verifiedMemberWithToken(project.id, 'pinned@example.com');
    const createdAt = new Date(Date.now() - 85 * 24 * 60 * 60 * 1000);
    const pinned = new Date(createdAt.getTime() + MEMBER_SESSION_MAX_AGE_MS);
    await db
      .update(memberTokens)
      .set({ createdAt, expiresAt: pinned })
      .where(eq(memberTokens.tokenHash, hashToken(token)));

    expect((await authed(project.slug, token)).status).toBe(200);

    const [row] = await db
      .select()
      .from(memberTokens)
      .where(eq(memberTokens.tokenHash, hashToken(token)));
    // Inside the halfway window but at the ceiling: no write, or every request
    // in the final stretch would rewrite the same timestamp.
    expect(row.expiresAt.getTime()).toBe(pinned.getTime());
  });

  it('leaves a fresh session untouched, keeping authentication read-only', async () => {
    const { project } = await createProject('Fresh session');
    const { token } = await verifiedMemberWithToken(project.id, 'fresh@example.com');
    const [before] = await db
      .select()
      .from(memberTokens)
      .where(eq(memberTokens.tokenHash, hashToken(token)));

    expect((await authed(project.slug, token)).status).toBe(200);

    const [after] = await db
      .select()
      .from(memberTokens)
      .where(eq(memberTokens.tokenHash, hashToken(token)));
    expect(after.expiresAt.getTime()).toBe(before.expiresAt.getTime());
  });

  it('logs out only the current device session', async () => {
    const { project } = await createProject('Two devices');
    const { id: memberId, token: current } = await verifiedMemberWithToken(
      project.id,
      'devices@example.com',
    );
    const other = randomBytes(16).toString('hex');
    await db.insert(memberTokens).values({ tokenHash: hashToken(other), memberId });

    const logout = await app.request(
      `/api/projects/${project.slug}/auth/session`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${current}` },
      },
      connEnv,
    );

    expect(logout.status).toBe(204);
    expect((await authed(project.slug, current)).status).toBe(401);
    expect((await authed(project.slug, other)).status).toBe(200);
  });

  it('allows logout without forcing acceptance of updated terms', async () => {
    const { project } = await createProject('Terms changed');
    const { id: memberId, token } = await verifiedMemberWithToken(
      project.id,
      'stale-terms@example.com',
    );
    await db.update(members).set({ tosVersion: 'stale' }).where(eq(members.id, memberId));

    const logout = await app.request(
      `/api/projects/${project.slug}/auth/session`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      },
      connEnv,
    );

    expect(logout.status).toBe(204);
  });
});

// isSessionLive backs the SSE post-registration re-check that closes the
// logout/connect race: a stream registered under a token that was revoked or
// expired in the race window must read as not-live so it can be dropped.
describe('isSessionLive', () => {
  it('is true for a live token, false once revoked', async () => {
    const { project } = await createProject('Live session');
    const { token } = await verifiedMemberWithToken(project.id, 'live@example.com');
    const tokenHash = hashToken(token);

    expect(await isSessionLive(tokenHash)).toBe(true);

    await db.delete(memberTokens).where(eq(memberTokens.tokenHash, tokenHash));
    expect(await isSessionLive(tokenHash)).toBe(false);
  });

  it('is false for an expired token', async () => {
    const { project } = await createProject('Expired live-check');
    const { token } = await verifiedMemberWithToken(project.id, 'expired-live@example.com');
    const tokenHash = hashToken(token);
    await db
      .update(memberTokens)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(memberTokens.tokenHash, tokenHash));

    expect(await isSessionLive(tokenHash)).toBe(false);
  });
});
