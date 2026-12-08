import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';

const { api } = vi.hoisted(() => ({ api: { getApiToken: vi.fn() } }));
vi.mock('../../lib/api', () => ({ api }));
vi.mock('../../lib/toast', () => ({ addToast: vi.fn() }));

import ApiTokens from './ApiTokens';

describe('ApiTokens', () => {
  it('loads the existing token once the email is verified while mounted', async () => {
    api.getApiToken.mockResolvedValue({
      token: { id: 't1', createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null },
    });
    const [verified, setVerified] = createSignal(false);
    render(() => <ApiTokens slug="weekend" emailVerified={verified()} />);
    expect(api.getApiToken).not.toHaveBeenCalled();

    setVerified(true);

    // The existing key shows, so "Generate" can't silently revoke it.
    expect(await screen.findByTestId('api-token-row')).toBeTruthy();
    expect(screen.queryByTestId('generate-token-button')).toBeNull();
    expect(api.getApiToken).toHaveBeenCalledWith('weekend');
  });
});
