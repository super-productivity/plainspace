import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { MAX_SCRATCHPAD_CONTENT_LENGTH } from '@plainspace/shared';
import { createApp } from '../app.js';
import { db } from '../db/connection.js';
import { activity, scratchpads } from '../db/schema.js';
import { authedMember, createProject } from '../../test/helpers.js';

const app = createApp();

// createProject() may already seed the Space's single scratchpad.
async function padFor(projectId: string): Promise<string> {
  await db.insert(scratchpads).values({ projectId }).onConflictDoNothing();
  const pad = await db.query.scratchpads.findFirst({ where: eq(scratchpads.projectId, projectId) });
  return pad!.id;
}

function send(slug: string, token: string, path: string, method: string, body: unknown) {
  return app.request(`/api/projects/${slug}/scratchpads/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('PATCH /scratchpads/:padId', () => {
  it('saves content and coalesces repeat edits into one activity row', async () => {
    const { project } = await createProject();
    const { member, token } = await authedMember(project.id);
    const padId = await padFor(project.id);

    const res = await send(project.slug, token, padId, 'PATCH', { content: 'first' });
    expect(res.status).toBe(200);
    expect((await res.json()).scratchpad).toMatchObject({ id: padId, content: 'first' });
    await send(project.slug, token, padId, 'PATCH', { content: 'second' });

    const row = await db.query.scratchpads.findFirst({ where: eq(scratchpads.id, padId) });
    expect(row).toMatchObject({ content: 'second', updatedBy: member.id });
    const entries = await db.select().from(activity).where(eq(activity.targetId, padId));
    expect(entries).toHaveLength(1);
    expect(entries[0].action).toBe('scratchpad.updated');
  });

  it("404s for another Space's scratchpad and leaves it untouched", async () => {
    const { project } = await createProject();
    const { token } = await authedMember(project.id);
    const other = await createProject('Other');
    const foreignPad = await padFor(other.project.id);

    expect((await send(project.slug, token, foreignPad, 'PATCH', { content: 'x' })).status).toBe(
      404,
    );
    const row = await db.query.scratchpads.findFirst({ where: eq(scratchpads.id, foreignPad) });
    expect(row?.content).toBe('');
  });

  it('rejects over-long content with 422', async () => {
    const { project } = await createProject();
    const { token } = await authedMember(project.id);
    const padId = await padFor(project.id);
    const content = 'x'.repeat(MAX_SCRATCHPAD_CONTENT_LENGTH + 1);

    expect((await send(project.slug, token, padId, 'PATCH', { content })).status).toBe(422);
  });

  it('401s without a token', async () => {
    const { project } = await createProject();
    const padId = await padFor(project.id);
    const res = await app.request(`/api/projects/${project.slug}/scratchpads/${padId}`, {
      method: 'PATCH',
      body: JSON.stringify({ content: 'x' }),
    });
    expect(res.status).toBe(401);
  });
});

describe('POST /scratchpads/:padId/editing', () => {
  it('204s for own pad, 404s for a foreign pad, 422s for a bad body', async () => {
    const { project } = await createProject();
    const { token } = await authedMember(project.id);
    const padId = await padFor(project.id);
    const foreignPad = await padFor((await createProject('Other')).project.id);

    expect(
      (await send(project.slug, token, `${padId}/editing`, 'POST', { editing: true })).status,
    ).toBe(204);
    expect(
      (await send(project.slug, token, `${foreignPad}/editing`, 'POST', { editing: true })).status,
    ).toBe(404);
    expect(
      (await send(project.slug, token, `${padId}/editing`, 'POST', { editing: 'yes' })).status,
    ).toBe(422);
  });
});
