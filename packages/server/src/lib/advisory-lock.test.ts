import { describe, expect, it, vi } from 'vitest';
import { withAdvisoryLock } from './advisory-lock.js';

// An arbitrary key the real sweepers don't use.
const KEY = 9_999;

describe('withAdvisoryLock', () => {
  it('skips a concurrent run of the same job and releases the lock afterwards', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const started = new Promise<void>((r) => (entered = r));

    const first = withAdvisoryLock(KEY, async () => {
      entered();
      await held;
    });
    await started;
    try {
      const second = vi.fn(async () => {});
      await withAdvisoryLock(KEY, second);
      expect(second).not.toHaveBeenCalled();

      // A different key is not blocked.
      const other = vi.fn(async () => {});
      await withAdvisoryLock(KEY + 1, other);
      expect(other).toHaveBeenCalledOnce();
    } finally {
      release();
      await first;
    }
    const third = vi.fn(async () => {});
    await withAdvisoryLock(KEY, third);
    expect(third).toHaveBeenCalledOnce();
  });

  it('releases the lock when the job throws', async () => {
    await expect(
      withAdvisoryLock(KEY, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const next = vi.fn(async () => {});
    await withAdvisoryLock(KEY, next);
    expect(next).toHaveBeenCalledOnce();
  });
});
