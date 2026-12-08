import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { TOS_VERSION, type PanelView } from '@plainspace/shared';
import { createApp } from '../app.js';
import { db } from '../db/connection.js';
import { creationVerifications } from '../db/schema.js';
import { encryptedEmailFields, hashCode } from '../lib/email-crypto.js';
import { addItem, addMember, authedMember, createProject } from '../../test/helpers.js';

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

describe('GET /api/projects/:slug — full load', () => {
  it('assembles members, live items, every panel type with its content, and defaults', async () => {
    const { project, listId } = await createProject('Trip');
    const { member, token } = await authedMember(project.id, { displayName: 'Ann' });
    await addMember(project.id, { displayName: 'Bob' });
    const live = await addItem(listId, project.id, { text: 'Book train' });
    await addItem(listId, project.id, { text: 'Gone', deletedAt: new Date() });

    const call = (method: string, path: string, body?: unknown) =>
      app.request(`/api/projects/${project.slug}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const created = async (body: unknown) => {
      const res = await call('POST', '/panels', body);
      expect(res.status).toBe(201);
      return ((await res.json()) as { panel: PanelView }).panel;
    };
    const poll = (await created({ type: 'poll', question: 'Where?', options: ['A', 'B'] })) as {
      id: string;
      options: { id: string }[];
    };
    const slot = (await created({ type: 'timeslot', title: 'When?', slots: ['Mon', 'Tue'] })) as {
      id: string;
      slots: { id: string }[];
    };
    await created({ type: 'checklist', title: 'Pack' });
    expect(
      (await call('POST', `/panels/${poll.id}/vote`, { optionId: poll.options[1].id })).status,
    ).toBe(204);
    expect(
      (
        await call('POST', `/panels/${slot.id}/respond`, {
          slotId: slot.slots[0].id,
          available: true,
        })
      ).status,
    ).toBe(204);

    const res = await call('GET', '');
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.project).toMatchObject({ id: project.id, name: 'Trip' });
    expect(body.list.id).toBe(listId);
    expect(body.items.map((i: { id: string }) => i.id)).toEqual([live.id]);
    expect(body.members.map((m: { displayName: string }) => m.displayName).sort()).toEqual([
      'Ann',
      'Bob',
    ]);
    // The Space's scratchpad is present; attachments stay disabled.
    expect(body.scratchpad).toMatchObject({ projectId: project.id, content: '' });
    expect(body.attachments).toEqual([]);
    // Panels arrive in creation order with their per-type content.
    expect(body.panels.map((p: PanelView) => p.type)).toEqual(['poll', 'timeslot', 'checklist']);
    expect(body.panels[0].votes).toEqual([
      expect.objectContaining({ memberId: member.id, optionId: poll.options[1].id }),
    ]);
    expect(body.panels[1].responses).toEqual([
      expect.objectContaining({ memberId: member.id, slotId: slot.slots[0].id }),
    ]);
    expect(body.panels[2]).toMatchObject({ title: 'Pack', listId: expect.any(String) });
    expect(body.terms).toMatchObject({ currentVersion: TOS_VERSION, acceptanceRequired: false });
  });

  it('returns an empty panels array for a Space without panels', async () => {
    const { project } = await createProject();
    const { token } = await authedMember(project.id);
    const res = await app.request(`/api/projects/${project.slug}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).panels).toEqual([]);
  });
});
