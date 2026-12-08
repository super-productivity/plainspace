import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import type { Member } from '@plainspace/shared';

const { api } = vi.hoisted(() => ({
  api: { connectVerified: vi.fn(), requestVerification: vi.fn(), verifyCode: vi.fn() },
}));
vi.mock('../../lib/api', () => ({ api, ApiError: class extends Error {} }));

import EmailVerify from './EmailVerify';
import { getMemberId, getToken, saveIdentity } from '../../lib/identity';

const SLUG = 'weekend';
const me = { id: 'm-self', displayName: 'Maya', emailVerified: true } as Member;
const reload = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, 'location', {
    value: { ...window.location, reload },
    configurable: true,
  });
  saveIdentity(SLUG, 'old-token', 'm-self');
});

describe('EmailVerify session rotation', () => {
  it('saves the fresh token after verifying a code', async () => {
    api.requestVerification.mockResolvedValue({ message: 'sent', devCode: '123456' });
    api.verifyCode.mockResolvedValue({ member: me, token: 'new-token' });
    const onVerified = vi.fn();
    render(() => (
      <EmailVerify slug={SLUG} currentEmail="maya@example.com" onVerified={onVerified} />
    ));

    fireEvent.click(screen.getByTestId('email-verify-send-button'));
    fireEvent.click(await screen.findByTestId('email-verify-confirm-button'));

    await waitFor(() => expect(onVerified).toHaveBeenCalledWith(me));
    expect(getToken(SLUG)).toBe('new-token');
  });

  it('saves the fresh token and continues without a reload when connect-verified keeps us', async () => {
    localStorage.setItem('spaces:plainspaceEmail', 'maya@example.com');
    saveIdentity('witness', 'proof', 'm-witness');
    localStorage.setItem('spaces:verifiedWitness', 'witness');
    api.connectVerified.mockResolvedValue({ member: me, token: 'new-token' });
    const onVerified = vi.fn();
    render(() => <EmailVerify slug={SLUG} currentEmail={null} onVerified={onVerified} />);

    fireEvent.click(screen.getByTestId('email-quick-connect-button'));

    await waitFor(() => expect(onVerified).toHaveBeenCalledWith(me));
    expect(getToken(SLUG)).toBe('new-token');
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads as the canonical member when connect-verified merged us away', async () => {
    localStorage.setItem('spaces:plainspaceEmail', 'maya@example.com');
    saveIdentity('witness', 'proof', 'm-witness');
    localStorage.setItem('spaces:verifiedWitness', 'witness');
    const canonical = { ...me, id: 'm-canonical' };
    api.connectVerified.mockResolvedValue({ member: canonical, token: 'merged-token' });
    const onVerified = vi.fn();
    render(() => <EmailVerify slug={SLUG} currentEmail={null} onVerified={onVerified} />);

    fireEvent.click(screen.getByTestId('email-quick-connect-button'));

    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(getToken(SLUG)).toBe('merged-token');
    expect(getMemberId(SLUG)).toBe('m-canonical');
    expect(onVerified).not.toHaveBeenCalled();
  });
});
