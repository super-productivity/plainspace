import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../app.js';
import { db } from '../db/connection.js';
import { pushSubscriptions } from '../db/schema.js';
import { authedMember, createProject } from '../../test/helpers.js';

const app = createApp();
const endpoint = 'https://fcm.googleapis.com/fcm/send/shared-browser';

function call(slug: string, token: string, method: 'PUT' | 'DELETE', body: unknown) {
  return app.request(`/api/projects/${slug}/push/subscription`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('DELETE /api/projects/:slug/push/subscription', () => {
  it("removes only the caller's subscription for that endpoint", async () => {
    const { project } = await createProject();
    const alice = await authedMember(project.id);
    const bob = await authedMember(project.id);
    const sub = { endpoint, keys: { p256dh: 'p', auth: 'a' } };
    expect((await call(project.slug, alice.token, 'PUT', sub)).status).toBe(204);
    expect((await call(project.slug, bob.token, 'PUT', sub)).status).toBe(204);

    expect((await call(project.slug, alice.token, 'DELETE', { endpoint })).status).toBe(204);

    const rows = await db
      .select({ memberId: pushSubscriptions.memberId })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, endpoint));
    expect(rows).toEqual([{ memberId: bob.member.id }]);
  });

  it('rejects a missing endpoint', async () => {
    const { project } = await createProject();
    const { token } = await authedMember(project.id);
    expect((await call(project.slug, token, 'DELETE', {})).status).toBe(422);
  });
});
