import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@solidjs/testing-library';

// Connect.test.tsx mocks addToast; this file keeps the real toast store and
// host so a failure path is proven to reach the user, not just the store.
const { api } = vi.hoisted(() => ({
  api: {
    getApiToken: vi.fn(),
    createApiToken: vi.fn(),
    requestCreationCode: vi.fn(),
    connect: vi.fn(),
    createProject: vi.fn(),
  },
}));

vi.mock('@solidjs/router', () => ({ useSearchParams: () => [{}, vi.fn()] }));
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../lib/api')>('../lib/api');
  return { ApiError: actual.ApiError, api };
});

import Connect from './Connect';
import { ToastHost } from '../components/shared/Toast';
import { ApiError } from '../lib/api';
import { dismissToast, toasts } from '../lib/toast';
import { saveIdentity, saveVerifiedWitnessSlug } from '../lib/identity';

function renderWithToasts() {
  render(() => (
    <>
      <Connect />
      <ToastHost />
    </>
  ));
}

// Returning user lands on the reconnect screen holding a code, then confirms
// regenerate, whose force-connect fails with `regenerateError`.
async function regenerateFailingWith(regenerateError: Error) {
  api.requestCreationCode.mockResolvedValue({ message: 'sent', devCode: '123456' });
  api.connect
    .mockResolvedValueOnce({
      status: 'already-connected',
      apiToken: { id: 't1', createdAt: '', lastUsedAt: null, expiresAt: '' },
      email: 'jo@example.com',
    })
    .mockRejectedValueOnce(regenerateError);
  renderWithToasts();
  await screen.findByTestId('connect-details-form');
  fireEvent.input(screen.getByTestId('connect-name-input'), { target: { value: 'Jo' } });
  fireEvent.input(screen.getByTestId('connect-email-input'), {
    target: { value: 'jo@example.com' },
  });
  fireEvent.click(screen.getByTestId('connect-details-submit'));
  await screen.findByTestId('connect-verify-form');
  fireEvent.click(screen.getByTestId('connect-verify-submit'));
  await screen.findByTestId('connect-reconnect');
  fireEvent.click(screen.getByTestId('connect-regenerate'));
  fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
});
afterEach(() => toasts().forEach((t) => dismissToast(t.id)));

describe('Connect toasts', () => {
  it('shows a toast when one-tap connect fails, and stays on the reconnect screen', async () => {
    saveIdentity('w', 'tok', 'm', 'Witness');
    saveVerifiedWitnessSlug('w');
    api.getApiToken.mockResolvedValueOnce({ token: null }).mockRejectedValueOnce(new Error('down'));
    renderWithToasts();

    fireEvent.click(await screen.findByTestId('connect-onetap'));

    expect(await screen.findByText('Could not connect. Please try again.')).toBeTruthy();
    expect(screen.getByTestId('connect-reconnect')).toBeTruthy();
  });

  it('tells the user a fresh code was sent when the held code expired', async () => {
    await regenerateFailingWith(new ApiError(401, { error: 'expired' }));
    expect(await screen.findByText('Your code expired – we sent a new one.')).toBeTruthy();
    expect(screen.getByTestId('connect-verify-form')).toBeTruthy();
  });

  it('shows a toast when regenerating the key fails outright', async () => {
    await regenerateFailingWith(new Error('down'));
    expect(await screen.findByText('Could not generate a new key. Please try again.')).toBeTruthy();
    expect(screen.getByTestId('connect-reconnect')).toBeTruthy();
  });
});
