import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@solidjs/testing-library';

const sw = vi.hoisted(() => ({ onNeedRefresh: undefined as undefined | (() => void) }));
vi.mock('virtual:pwa-register', () => ({
  registerSW: (options: { onNeedRefresh: () => void }) => {
    sw.onNeedRefresh = options.onNeedRefresh;
    return () => Promise.resolve();
  },
}));

const { setupServiceWorker } = await import('../../lib/sw');
const { ToastHost } = await import('./Toast');
const { addToast } = await import('../../lib/toast');

describe('ToastHost', () => {
  it('stacks the update toast with app toasts in one host', () => {
    Object.defineProperty(navigator, 'serviceWorker', { value: {}, configurable: true });
    setupServiceWorker();
    render(() => <ToastHost />);

    addToast('Saved.');
    sw.onNeedRefresh!();
    const toasts = screen.getAllByTestId('toast');
    expect(toasts).toHaveLength(2);
    expect(toasts[0].parentElement).toBe(toasts[1].parentElement);

    // Dismissing hides it; a later update brings it back.
    fireEvent.click(screen.getAllByRole('button', { name: 'Dismiss' })[1]);
    expect(screen.getAllByTestId('toast')).toHaveLength(1);
    sw.onNeedRefresh!();
    expect(screen.getAllByTestId('toast')).toHaveLength(2);
  });
});
