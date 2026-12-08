import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createApp } from '../app.js';
import { db } from '../db/connection.js';
import { creationVerifications } from '../db/schema.js';
import { encryptedEmailFields, hashCode } from '../lib/email-crypto.js';

const app = createApp();
type ConnEnv = Parameters<typeof app.request>[2];

// Rate limits are active under NODE_ENV=test; a fresh client IP per request
// keeps the per-IP bucket out of the way so the per-email cap is what's tested.
let ipCounter = 1;
function freshConnEnv(): ConnEnv {
  return {
    incoming: {
      socket: { remoteAddress: `10.88.${ipCounter >> 8}.${ipCounter++ & 255}`, remotePort: 1 },
    },
  } as unknown as ConnEnv;
}

async function create(email: string, code: string): Promise<Response> {
  return app.request(
    '/api/projects',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'S', displayName: 'Ann', email, code }),
    },
    freshConnEnv(),
  );
}

async function plantCode(email: string, code: string): Promise<void> {
  await db.insert(creationVerifications).values({
    ...encryptedEmailFields(email),
    codeHash: hashCode(code),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });
}

const uniqueEmail = () => `create-${randomBytes(5).toString('hex')}@example.com`;

describe('POST /api/projects', () => {
  it('creates the Space with a valid creation code', async () => {
    const email = uniqueEmail();
    await plantCode(email, '123456');
    const res = await create(email, '123456');
    expect(res.status).toBe(201);
  });

  it('answers a wrong code with a JSON 401, not a 500', async () => {
    const email = uniqueEmail();
    await plantCode(email, '123456');
    const res = await create(email, '654321');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Invalid or expired verification code' });
  });

  it('caps code guesses per email regardless of client IP', async () => {
    const email = uniqueEmail();
    await plantCode(email, '123456');
    for (let i = 0; i < 5; i++) expect((await create(email, '000000')).status).toBe(401);
    // Even the right code is refused once the per-email budget is spent.
    expect((await create(email, '123456')).status).toBe(429);
  });
});
