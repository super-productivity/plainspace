import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sendDsaNoticeAck, sendDsaNoticeToOperator } = vi.hoisted(() => ({
  sendDsaNoticeAck: vi.fn(),
  sendDsaNoticeToOperator: vi.fn(),
}));

vi.mock('../services/email.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/email.js')>()),
  sendDsaNoticeAck,
  sendDsaNoticeToOperator,
}));

import { eq } from 'drizzle-orm';
import { createApp } from '../app.js';
import { db } from '../db/connection.js';
import { dsaNotices } from '../db/schema.js';
import { decryptEmail } from '../lib/email-crypto.js';

const app = createApp();

// Fresh client IP per test so the module-level per-IP limiter doesn't leak.
let ipCounter = 1;
function post(body: unknown, ip = `203.0.113.${ipCounter++}`) {
  return app.request(
    '/api/dsa/notice',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    { incoming: { socket: { remoteAddress: ip, remotePort: 1 } } } as unknown as Parameters<
      typeof app.request
    >[2],
  );
}

const valid = {
  contentLocation: 'https://plainspace.org/abc',
  category: 'copyright',
  reason: 'This item reproduces my copyrighted text verbatim.',
  submitterEmail: 'Reporter@Example.com',
  goodFaithConfirmed: true,
};

beforeEach(() => {
  sendDsaNoticeAck.mockReset().mockResolvedValue(undefined);
  sendDsaNoticeToOperator.mockReset().mockResolvedValue(undefined);
});

describe('POST /api/dsa/notice', () => {
  it('stores the notice with an encrypted, lowercased email and notifies both sides', async () => {
    const res = await post(valid);
    expect(res.status).toBe(201);
    const { noticeId } = (await res.json()) as { noticeId: string };

    const row = await db.query.dsaNotices.findFirst({ where: eq(dsaNotices.id, noticeId) });
    expect(row).toMatchObject({ category: 'copyright', goodFaithConfirmed: true });
    expect(decryptEmail(row!.submitterEmailCiphertext!, row!.submitterEmailIv!)).toBe(
      'reporter@example.com',
    );
    expect(sendDsaNoticeToOperator).toHaveBeenCalledWith(expect.objectContaining({ noticeId }));
    expect(sendDsaNoticeAck).toHaveBeenCalledWith(expect.objectContaining({ noticeId }));
  });

  it('accepts an anonymous CSAM notice but requires an email for other categories', async () => {
    const { submitterEmail: _omit, ...anon } = valid;
    expect((await post(anon)).status).toBe(422);

    const res = await post({ ...anon, category: 'csam' });
    expect(res.status).toBe(201);
    const { noticeId } = (await res.json()) as { noticeId: string };
    const row = await db.query.dsaNotices.findFirst({ where: eq(dsaNotices.id, noticeId) });
    expect(row?.submitterEmailCiphertext).toBeNull();
    expect(sendDsaNoticeAck).not.toHaveBeenCalled();
  });

  it('keeps the notice when operator mail fails', async () => {
    sendDsaNoticeToOperator.mockRejectedValue(new Error('SMTP send failed'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await post(valid)).status).toBe(201);
      expect(await db.select().from(dsaNotices)).toHaveLength(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('rate-limits well-formed notices per IP, without counting invalid ones', async () => {
    const ip = '203.0.113.250';
    expect((await post({ ...valid, goodFaithConfirmed: false }, ip)).status).toBe(422);
    for (let i = 0; i < 5; i++) expect((await post(valid, ip)).status).toBe(201);
    expect((await post(valid, ip)).status).toBe(429);
  });
});
