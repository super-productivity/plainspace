import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createApp } from '../app.js';
import { db } from '../db/connection.js';
import { activity } from '../db/schema.js';
import { authedMember, createProject } from '../../test/helpers.js';

const app = createApp();

describe('GET /nudge', () => {
  it('summarises the last 24h of adds, completions and joins', async () => {
    const { project } = await createProject('Garden');
    const { member, token } = await authedMember(project.id, { displayName: 'Ann' });
    const base = { projectId: project.id, memberId: member.id, targetId: randomUUID() };
    await db.insert(activity).values([
      { ...base, action: 'item.created', targetType: 'item', meta: { text: 'Water' } },
      { ...base, action: 'item.checked', targetType: 'item', meta: { text: 'Weed' } },
      { ...base, action: 'member.joined', targetType: 'member', meta: { displayName: 'Bob' } },
      // Scrubbed (deleted item) meta is skipped, not printed as "undefined".
      { ...base, action: 'item.created', targetType: 'item', meta: {} },
      // Older than 24h: excluded.
      {
        ...base,
        action: 'item.created',
        targetType: 'item',
        meta: { text: 'Stale' },
        createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      },
    ]);

    const res = await app.request(`/api/projects/${project.slug}/nudge`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const { text } = (await res.json()) as { text: string };
    expect(text).toContain(`"Garden"`);
    expect(text).toContain('- Ann added "Water"');
    expect(text).toContain('- Ann completed "Weed"');
    expect(text).toContain('- Bob joined');
    expect(text).toContain('1 item done, 1 added today.');
    expect(text).toContain(project.slug);
    expect(text).not.toContain('undefined');
    expect(text).not.toContain('Stale');
  });

  it('401s without a token', async () => {
    const { project } = await createProject();
    expect((await app.request(`/api/projects/${project.slug}/nudge`)).status).toBe(401);
  });
});
