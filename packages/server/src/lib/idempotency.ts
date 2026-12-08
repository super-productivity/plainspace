// Replays the response to a create retried with the same `Idempotency-Key`, so
// a lost response plus a client retry doesn't create a duplicate. Keys are
// scoped by the caller (e.g. the API token) and the path, kept for an hour.
// In memory on purpose (single node, see docs/scaling-decision.md): a restart
// only forgets recent keys. Only successes are replayed; a failed attempt
// (validation, rate limit, crash) can be retried with the same key.
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

const TTL_MS = 60 * 60 * 1000;
type Entry = { expiresAt: number; result: Promise<{ status: number; body: string }> };
const entries = new Map<string, Entry>();

export async function idempotent(
  c: Context,
  scope: string,
  run: () => Promise<Response>,
): Promise<Response> {
  const key = c.req.header('Idempotency-Key');
  if (key === undefined) return run();
  if (key.length === 0 || key.length > 255) {
    return c.json({ error: 'Invalid Idempotency-Key' }, 400);
  }
  const id = `${scope}:${c.req.path}:${key}`;
  let entry = entries.get(id);
  if (!entry || entry.expiresAt < Date.now()) {
    // Stored before awaiting, so a concurrent retry joins this attempt.
    const result = run().then(async (res) => ({ status: res.status, body: await res.text() }));
    entry = { expiresAt: Date.now() + TTL_MS, result };
    entries.set(id, entry);
    result.then(
      (r) => r.status >= 300 && entries.delete(id),
      () => entries.delete(id),
    );
  }
  const { status, body } = await entry.result;
  return c.body(body, status as ContentfulStatusCode, { 'Content-Type': 'application/json' });
}

const sweepInterval = setInterval(
  () => {
    const now = Date.now();
    for (const [id, entry] of entries) {
      if (entry.expiresAt < now) entries.delete(id);
    }
  },
  5 * 60 * 1000,
);
sweepInterval.unref();
