import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { sseManager } from '../services/sse-manager.js';
import { authedMember, createProject } from '../../test/helpers.js';

const app = createApp();

describe('GET /events (SSE)', () => {
  it('streams initial presence, registers the member, and unregisters on close', async () => {
    const { project } = await createProject();
    const { member, token } = await authedMember(project.id);

    const res = await app.request(`/api/projects/${project.slug}/events`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('x-accel-buffering')).toBe('no');

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let received = '';
    while (!received.includes(member.id)) {
      const { value, done } = await reader.read();
      if (done) break;
      received += decoder.decode(value);
    }
    expect(received).toContain('event: presence');
    expect(sseManager.getOnlineMemberIds(project.id)).toEqual([member.id]);

    await reader.cancel();
    await expect.poll(() => sseManager.getOnlineMemberIds(project.id)).toEqual([]);
  });

  it('401s without a token and registers nothing', async () => {
    const { project } = await createProject();
    expect((await app.request(`/api/projects/${project.slug}/events`)).status).toBe(401);
    expect(sseManager.getClientCount(project.id)).toBe(0);
  });
});
