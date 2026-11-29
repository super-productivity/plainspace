import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import type { JSX } from 'solid-js';

// --- Boundary mocks -------------------------------------------------------
const { api, navigate, searchParams } = vi.hoisted(() => ({
  api: {
    getProjectInfo: vi.fn(),
    joinProject: vi.fn(),
    requestLoginCode: vi.fn(),
    verifyLoginCode: vi.fn(),
  },
  navigate: vi.fn(),
  searchParams: { value: {} as Record<string, string> },
}));

vi.mock('@solidjs/router', () => ({
  useLocation: () => ({ state: null }),
  useParams: () => ({ slug: 'ghost-slug' }),
  useNavigate: () => navigate,
  useSearchParams: () => [searchParams.value, vi.fn()],
  A: (props: { href: string; children?: JSX.Element }) => <a href={props.href}>{props.children}</a>,
}));

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../lib/api')>('../lib/api');
  return { ApiError: actual.ApiError, api };
});

import Join from './Join';
import { ApiError } from '../lib/api';

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  document.title = 'Previous page';
  searchParams.value = {};
});

describe('Join', () => {
  it('announces loading inside the main landmark', () => {
    api.getProjectInfo.mockReturnValue(new Promise(() => {}));

    render(() => <Join />);

    expect(document.title).toBe('Join a Space — Plainspace');
    expect(screen.getByRole('main')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: /opening space/i })).toBeTruthy();
    const status = screen.getByRole('status');
    expect(status.textContent).toMatch(/loading space details/i);
    // aria-busy would tell AT to withhold exactly this message.
    expect(status.getAttribute('aria-busy')).toBeNull();
  });

  it('shows the not-found page (no join form) when the Space does not exist', async () => {
    api.getProjectInfo.mockRejectedValue(new ApiError(404, { error: 'Not found' }));

    render(() => <Join />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: /page not found/i })).toBeTruthy();
    });
    expect(screen.queryByTestId('join-form')).toBeNull();
    expect(screen.queryByTestId('join-button')).toBeNull();
    expect(screen.getByRole('link', { name: /go to plainspace/i }).getAttribute('href')).toBe(
      '/spaces',
    );
  });

  it.each([false, true])(
    'keeps joining available after a transient failure (sign-in first: %s)',
    async (signInFirst) => {
      if (signInFirst) searchParams.value = { recover: '1' };
      api.getProjectInfo.mockRejectedValue(new ApiError(500, { error: 'boom' }));

      render(() => <Join />);

      expect(await screen.findByRole('alert')).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toMatch(/could not load this space/i);
      if (signInFirst) fireEvent.click(screen.getByRole('button', { name: 'Join with your name' }));
      expect(screen.getByTestId('join-form')).toBeTruthy();
    },
  );

  it('renders the join form for an existing open Space', async () => {
    api.getProjectInfo.mockResolvedValue({ name: 'Weekend', sharingMode: 'open' });

    render(() => <Join />);

    await waitFor(() => {
      expect(screen.getByText(/join weekend/i)).toBeTruthy();
    });
    expect(document.title).toBe('Join Weekend — Plainspace');
    expect(screen.getByRole('main')).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByTestId('join-form')).toBeTruthy();
    const name = screen.getByTestId('join-display-name-input');
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(name.getAttribute('autocomplete')).toBe('name');
  });

  it('does not overwrite the next route title when loading finishes after unmount', async () => {
    let resolveProject!: (project: { name: string; sharingMode: 'open' }) => void;
    const request = new Promise<{ name: string; sharingMode: 'open' }>((resolve) => {
      resolveProject = resolve;
    });
    api.getProjectInfo.mockReturnValue(request);

    const { unmount } = render(() => <Join />);
    unmount();
    document.title = 'Next route — Plainspace';

    resolveProject({ name: 'Weekend', sharingMode: 'open' });
    await request;
    await Promise.resolve();

    expect(document.title).toBe('Next route — Plainspace');
  });

  it('focuses and announces each open-by-email step', async () => {
    api.getProjectInfo.mockResolvedValue({ name: 'Weekend', sharingMode: 'open' });
    api.requestLoginCode.mockResolvedValue({ message: 'sent' });
    render(() => <Join />);
    await screen.findByTestId('join-form');

    fireEvent.click(screen.getByTestId('recover-link'));
    const email = screen.getByTestId('recover-email-input');
    await waitFor(() => expect(document.activeElement).toBe(email));
    expect(email.getAttribute('autocomplete')).toBe('email');
    fireEvent.input(email, { target: { value: 'jo@example.com' } });
    fireEvent.click(screen.getByTestId('recover-email-button'));

    const code = await screen.findByTestId('recover-code-input');
    expect(document.activeElement).toBe(code);
    expect(screen.getByRole('status').textContent).toMatch(/check jo@example.com/i);
  });

  it('focuses the sign-in heading on arrival so both entry paths precede the keyboard', async () => {
    searchParams.value = { recover: '1' };
    api.getProjectInfo.mockResolvedValue({ name: 'Weekend', sharingMode: 'open' });

    render(() => <Join />);

    await screen.findByTestId('recover-email-form');
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: 'Sign in to Weekend' }),
    );
  });

  it('keeps the submitted email fixed and lets the member return to a pending code', async () => {
    searchParams.value = { recover: '1' };
    api.getProjectInfo.mockResolvedValue({ name: 'Weekend', sharingMode: 'open' });
    let finish!: () => void;
    api.requestLoginCode.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ message: 'sent' });
      }),
    );
    render(() => <Join />);
    const email = await screen.findByLabelText<HTMLInputElement>('Your email');
    fireEvent.input(email, { target: { value: 'owner@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Email me a sign-in link' }));
    expect(email.readOnly).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Join with your name' }).disabled,
    ).toBe(true);
    // Mobile keyboards decide whether to open at the instant the field receives focus.
    let editableOnFocus = false;
    document.addEventListener(
      'focusin',
      (event) => {
        const input = event.target;
        editableOnFocus =
          input instanceof HTMLInputElement && input.id === 'recover-code' && !input.readOnly;
      },
      { once: true },
    );
    finish();
    await screen.findByLabelText('6-digit code');
    expect(editableOnFocus).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Resend in/ }).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change email' }));
    expect(screen.getByLabelText<HTMLInputElement>('Your email').value).toBe('owner@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Enter your code' }));
    expect(api.requestLoginCode).toHaveBeenCalledTimes(1);
    const code = screen.getByLabelText<HTMLInputElement>('6-digit code');
    fireEvent.input(code, { target: { value: '123 456' } });
    expect(code.value).toBe('123456');
    api.verifyLoginCode.mockRejectedValueOnce(
      new ApiError(400, { error: 'Invalid or expired code' }),
    );
    fireEvent.click(screen.getByTestId('recover-verify-button'));
    await screen.findByRole('alert');
    expect(api.verifyLoginCode).toHaveBeenCalledWith('ghost-slug', {
      email: 'owner@example.com',
      code: '123456',
    });
    expect(screen.getByRole('status').textContent).toMatch(/if this email.*owner@example.com/i);
  });

  it('associates a verification error with the recovery code field', async () => {
    api.getProjectInfo.mockResolvedValue({ name: 'Weekend', sharingMode: 'open' });
    api.requestLoginCode.mockResolvedValue({ message: 'sent' });
    api.verifyLoginCode.mockRejectedValue(new ApiError(400, { error: 'That code has expired.' }));

    render(() => <Join />);
    await screen.findByTestId('join-form');
    fireEvent.click(screen.getByTestId('recover-link'));
    fireEvent.input(screen.getByTestId('recover-email-input'), {
      target: { value: 'jo@example.com' },
    });
    fireEvent.click(screen.getByTestId('recover-email-button'));

    const input = await screen.findByTestId('recover-code-input');
    fireEvent.input(input, { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('recover-verify-button'));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('That code has expired.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toContain(alert.id);
  });

  it('announces a recovery failure without marking the code invalid', async () => {
    api.getProjectInfo.mockResolvedValue({ name: 'Weekend', sharingMode: 'open' });
    api.requestLoginCode.mockResolvedValue({ message: 'sent' });
    api.verifyLoginCode.mockRejectedValue(new ApiError(500, { error: 'Please try again later.' }));

    render(() => <Join />);
    await screen.findByTestId('join-form');
    fireEvent.click(screen.getByTestId('recover-link'));
    fireEvent.input(screen.getByTestId('recover-email-input'), {
      target: { value: 'jo@example.com' },
    });
    fireEvent.click(screen.getByTestId('recover-email-button'));

    const input = await screen.findByTestId('recover-code-input');
    fireEvent.input(input, { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('recover-verify-button'));

    expect((await screen.findByRole('alert')).textContent).toBe('Please try again later.');
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(input.getAttribute('aria-describedby')).toBeNull();
  });
});
