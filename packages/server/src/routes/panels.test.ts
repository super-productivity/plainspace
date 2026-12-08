import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../app.js';
import { db } from '../db/connection.js';
import { activity } from '../db/schema.js';
import { authedMember, createProject } from '../../test/helpers.js';

const app = createApp();

function call(slug: string, token: string, method: string, path: string, body?: unknown) {
  return app.request(`/api/projects/${slug}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe('DELETE /api/projects/:slug/panels/:panelId', () => {
  it("scrubs a checklist's item text from the activity log", async () => {
    const { project } = await createProject();
    const { token } = await authedMember(project.id);

    const created = await call(project.slug, token, 'POST', '/panels', {
      type: 'checklist',
      title: 'Packing',
    });
    expect(created.status).toBe(201);
    const { panel } = (await created.json()) as { panel: { id: string; listId: string } };
    const added = await call(project.slug, token, 'POST', '/items', {
      text: 'Passport number 123',
      listId: panel.listId,
    });
    const { item } = (await added.json()) as { item: { id: string } };

    expect((await call(project.slug, token, 'DELETE', `/panels/${panel.id}`)).status).toBe(204);

    const rows = await db.select().from(activity).where(eq(activity.targetId, item.id));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.meta).toEqual({});
  });
});
