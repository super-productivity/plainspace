import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { useLocation, useNavigate, useParams, useSearchParams } from '@solidjs/router';
import { createCodeResendTimer } from '../lib/code-resend-timer';
import { api, ApiError } from '../lib/api';
import { useDocumentTitle } from '../lib/document-title';
import {
  getMemberId,
  getPlainspaceEmail,
  hasIdentity,
  saveIdentity,
  savePlainspaceEmail,
  saveVerifiedWitnessSlug,
  SIGN_IN_CHANNEL,
} from '../lib/identity';
import { Button, FormCard, LegalNotice, TextField } from '../components/ui';
import NotFound from './NotFound';
import styles from './Home.module.css';

type Mode = 'join' | 'recover-email' | 'recover-verify';

export default function Join() {
  const params = useParams<{ slug: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const failedLink = useLocation<{ failedLink?: { email: string; message: string } }>().state
    ?.failedLink;
  const [displayName, setDisplayName] = createSignal('');
  const [recoverEmail, setRecoverEmail] = createSignal(failedLink?.email ?? getPlainspaceEmail());
  const [recoverCode, setRecoverCode] = createSignal('');
  const [devCode, setDevCode] = createSignal<string | undefined>(undefined);
  const [pending, setPending] = createSignal<'join' | 'send' | 'verify'>();
  const submitting = () => pending() !== undefined;
  const [error, setError] = createSignal(failedLink?.message ?? '');
  const [codeError, setCodeError] = createSignal('');
  const [sentTo, setSentTo] = createSignal('');
  const resend = createCodeResendTimer();
  const hasRecentCode = () =>
    !!resend.wait() && sentTo().toLowerCase() === recoverEmail().trim().toLowerCase();
  const [mode, setMode] = createSignal<Mode>(searchParams.recover ? 'recover-email' : 'join');
  const [projectInfo, setProjectInfo] = createSignal<{ name: string; sharingMode: string } | null>(
    null,
  );
  const [loading, setLoading] = createSignal(true);
  const [notFound, setNotFound] = createSignal(false);
  let displayNameInput: HTMLInputElement | undefined;
  let recoverEmailInput: HTMLInputElement | undefined;
  let recoverCodeInput: HTMLInputElement | undefined;
  let signInHeading: HTMLHeadingElement | undefined;
  let firstView = true;

  useDocumentTitle(() => {
    const action = mode() === 'join' ? 'Join' : 'Sign in to';
    return `${action} ${projectInfo()?.name || 'a Space'} — Plainspace`;
  });

  onMount(async () => {
    // Already a member in this browser — likely re-opened the join link.
    // Skip the join form so the user doesn't accidentally create a duplicate.
    if (!failedLink && hasIdentity(params.slug)) {
      navigate(`/${params.slug}`, { replace: true });
      return;
    }
    try {
      const projectData = await api.getProjectInfo(params.slug);
      setProjectInfo(projectData);
      if (projectData.sharingMode === 'private') setMode('recover-email');
    } catch (err) {
      // A dead or mistyped link gets the 404 page, not a join form that can
      // never succeed; only transient failures keep the form usable.
      if (err instanceof ApiError && err.status === 404) setNotFound(true);
      else setError('Could not load this Space. Please try again.');
    }
    setLoading(false);
  });

  const isPrivate = () => projectInfo()?.sharingMode === 'private';

  createEffect(() => {
    if (loading() || notFound()) return;
    const activeMode = mode();
    if (activeMode === 'recover-email') (firstView ? signInHeading : recoverEmailInput)?.focus();
    else if (activeMode === 'recover-verify') recoverCodeInput?.focus();
    else displayNameInput?.focus();
    firstView = false;
  });

  function startRecover() {
    setError('');
    setCodeError('');
    if (!recoverEmail().trim()) setRecoverEmail(getPlainspaceEmail());
    setMode('recover-email');
  }

  function backToJoin() {
    setError('');
    setCodeError('');
    setMode('join');
  }

  function goToSpace() {
    navigate(`/${params.slug}`, { replace: true });
  }

  // The email link usually opens in a second tab. Finish the waiting tab too.
  createEffect(() => {
    if (mode() !== 'recover-verify' || !window.BroadcastChannel) return;
    const channel = new BroadcastChannel(SIGN_IN_CHANNEL);
    channel.onmessage = ({ data }) => {
      if (
        data?.slug === params.slug &&
        data.email === sentTo().toLowerCase() &&
        data.memberId === getMemberId(params.slug)
      )
        goToSpace();
    };
    onCleanup(() => channel.close());
  });

  async function handleSubmit(e: Event) {
    e.preventDefault();
    if (submitting() || !displayName().trim()) return;

    setPending('join');
    setError('');
    setCodeError('');

    try {
      const result = await api.joinProject(params.slug, {
        displayName: displayName().trim(),
      });
      saveIdentity(params.slug, result.token, result.member.id, projectInfo()?.name);
      goToSpace();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to join Space');
      setPending(undefined);
    }
  }

  async function requestCode() {
    const email = recoverEmail().trim();
    if (!email || submitting()) return;
    setError('');
    if (hasRecentCode()) {
      setMode('recover-verify');
      return;
    }

    setPending('send');

    try {
      const res = await api.requestLoginCode(params.slug, { email });
      setDevCode(res.devCode);
      setRecoverCode(res.devCode ?? '');
      setCodeError('');
      setSentTo(email);
      resend.start();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to request code');
      return;
    } finally {
      setPending(undefined);
    }
    if (mode() === 'recover-verify') recoverCodeInput?.focus();
    else setMode('recover-verify');
  }

  async function handleRecoverVerify(e: Event) {
    e.preventDefault();
    if (submitting()) return;
    if (!/^\d{6}$/.test(recoverCode())) {
      setError('');
      setCodeError('Enter the 6-digit code we emailed you.');
      return;
    }

    setPending('verify');
    setError('');
    setCodeError('');

    try {
      const result = await api.verifyLoginCode(params.slug, {
        email: sentTo(),
        code: recoverCode(),
      });
      savePlainspaceEmail(sentTo());
      // This Space's verified token can now prove the email for new Spaces.
      saveVerifiedWitnessSlug(params.slug);
      saveIdentity(params.slug, result.token, result.member.id, projectInfo()?.name);
      // One verification reopened every Space sharing this email; persist their
      // freshly rotated tokens so they're ready on this device too.
      for (const space of result.otherSpaces) {
        saveIdentity(space.slug, space.token, space.memberId, space.name);
      }
      goToSpace();
    } catch (err) {
      // 400 is the "Invalid or expired code" branch of verify-login-code
      // (server routes/auth.ts); 429/422 are operational and stay global.
      // Note Connect's equivalent uses 401 — a different server route.
      if (err instanceof ApiError && err.status === 400) setCodeError(err.message);
      else setError(err instanceof ApiError ? err.message : 'Failed to open Space');
      setPending(undefined);
    }
  }

  return (
    <Show when={!notFound()} fallback={<NotFound />}>
      <main class={`${styles.container} ${styles.spaceEntry}`}>
        <Show
          when={!loading()}
          // No aria-busy on this live region: it would tell AT to withhold the
          // content, which is exactly the message we want announced.
          fallback={
            <div class={styles.hero} role="status">
              <h1 class={styles.title}>Opening Space…</h1>
              <p class={styles.subtitle}>Loading Space details…</p>
            </div>
          }
        >
          <Show when={mode() === 'join'}>
            <div class={styles.hero}>
              <h1 class={styles.title}>Join {projectInfo()?.name || 'Space'}</h1>
              <p class={styles.subtitle}>
                Choose the name people will see. You can add an email later if you want a way back
                in.
              </p>
            </div>

            <FormCard
              onSubmit={handleSubmit}
              aria-busy={submitting() ? 'true' : undefined}
              data-testid="join-form"
            >
              <TextField
                id="display-name"
                label="Your display name"
                type="text"
                autocomplete="name"
                placeholder="e.g. Anna"
                value={displayName()}
                onInput={(e) => setDisplayName(e.currentTarget.value)}
                maxLength={40}
                required
                ref={(element) => (displayNameInput = element)}
                data-testid="join-display-name-input"
              />

              {error() && (
                <p class={styles.error} role="alert">
                  {error()}
                </p>
              )}

              <LegalNotice action="joining this Space" />

              <Button
                class={styles.submit}
                type="submit"
                disabled={submitting() || !displayName().trim()}
                data-testid="join-button"
              >
                {submitting() ? 'Joining...' : 'Join Space'}
              </Button>

              <Button
                type="button"
                variant="ghost"
                disabled={submitting()}
                onClick={startRecover}
                data-testid="recover-link"
              >
                Already a member? Sign in by email
              </Button>
            </FormCard>
          </Show>

          <Show when={mode() === 'recover-email'}>
            <div class={styles.hero}>
              <h1 class={styles.title} ref={(el) => (signInHeading = el)} tabindex="-1">
                Sign in to {isPrivate() ? 'this Space' : projectInfo()?.name || 'this Space'}
              </h1>
              <p class={styles.subtitle}>
                Use the email you connected to this Space in Plainspace or Super Productivity to
                keep your name and access.
              </p>
            </div>

            <FormCard
              onSubmit={(e) => {
                e.preventDefault();
                void requestCode();
              }}
              aria-busy={submitting() ? 'true' : undefined}
              data-testid="recover-email-form"
            >
              <TextField
                id="recover-email"
                label="Your email"
                type="email"
                autocomplete="email"
                readOnly={submitting()}
                placeholder="e.g. you@example.com"
                value={recoverEmail()}
                onInput={(e) => setRecoverEmail(e.currentTarget.value)}
                maxLength={255}
                required
                ref={(element) => (recoverEmailInput = element)}
                data-testid="recover-email-input"
              />

              {error() && (
                <p class={styles.error} role="alert">
                  {error()}
                </p>
              )}

              <Button
                class={styles.submit}
                type="submit"
                disabled={submitting()}
                data-testid="recover-email-button"
              >
                {submitting()
                  ? 'Sending code…'
                  : hasRecentCode()
                    ? 'Enter your code'
                    : 'Email me a sign-in link'}
              </Button>
            </FormCard>
            <Show
              when={!failedLink || !hasIdentity(params.slug)}
              fallback={
                <Button variant="ghost" onClick={goToSpace}>
                  Continue with this browser’s current sign-in
                </Button>
              }
            >
              <Show
                when={!isPrivate()}
                fallback={<p class={styles.ctaNote}>Joining is off for this Space.</p>}
              >
                <div class={styles.entryAlternative}>
                  <span>New to this Space?</span>
                  <Button variant="ghost" disabled={submitting()} onClick={backToJoin}>
                    Join with your name
                  </Button>
                </div>
              </Show>
            </Show>
          </Show>

          <Show when={mode() === 'recover-verify'}>
            <div class={styles.hero}>
              <h1 class={styles.title}>Check your email</h1>
              <p class={styles.subtitle} role="status">
                If this email is connected to the Space, check <strong>{sentTo()}</strong>. Open the
                sign-in link or enter the 6-digit code here.
              </p>
            </div>

            <FormCard
              onSubmit={handleRecoverVerify}
              aria-busy={submitting() ? 'true' : undefined}
              data-testid="recover-verify-form"
            >
              <TextField
                id="recover-code"
                label="6-digit code"
                type="text"
                inputMode="numeric"
                readOnly={submitting()}
                autocomplete="one-time-code"
                placeholder="123456"
                value={recoverCode()}
                onInput={(e) => {
                  e.currentTarget.value = e.currentTarget.value.replace(/\D/g, '').slice(0, 6);
                  setRecoverCode(e.currentTarget.value);
                  setCodeError('');
                }}
                required
                ref={(element) => (recoverCodeInput = element)}
                data-testid="recover-code-input"
                helperText={devCode() ? `Dev code: ${devCode()}` : undefined}
                error={codeError()}
              />

              {error() && (
                <p class={styles.error} role="alert">
                  {error()}
                </p>
              )}

              <Button
                class={styles.submit}
                type="submit"
                disabled={submitting() || recoverCode().length !== 6}
                data-testid="recover-verify-button"
              >
                {pending() === 'verify' ? 'Opening…' : 'Open Space'}
              </Button>

              <div class={styles.codeActions}>
                <Button
                  variant="ghost"
                  disabled={submitting() || !!resend.wait()}
                  onClick={requestCode}
                >
                  {pending() === 'send'
                    ? 'Sending…'
                    : resend.wait()
                      ? `Resend in ${resend.wait()}`
                      : 'Resend code'}
                </Button>
                <Button variant="ghost" disabled={submitting()} onClick={startRecover}>
                  Change email
                </Button>
              </div>
            </FormCard>
          </Show>
        </Show>
      </main>
    </Show>
  );
}
