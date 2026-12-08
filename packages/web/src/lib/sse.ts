import { getToken, getMemberId, clearIdentity } from './identity';
import { clearPushSubscription } from './push';
import { createSSEParser } from './sse-parser';
import { SSE_KEEPALIVE_MS, type SSEEvent } from '@plainspace/shared';
import {
  addItem,
  updateItem,
  removeItem,
  restoreItem as restoreItemInStore,
  updateProject,
  addMember,
  updateMember as updateMemberInStore,
  removeMember,
  updateScratchpad,
  setScratchpadEditing,
  addAttachment,
  removeAttachment,
  addPanel,
  updatePanel,
  removePanel,
  setPollVote,
  setTimeSlotResponse,
  setPresence,
  addActivity,
  setConnected,
} from './store';

type SSEEventName = SSEEvent['event'];
type SSEEventData<E extends SSEEventName> = Extract<SSEEvent, { event: E }>['data'];
type SSEEventHandlers = {
  [E in Exclude<SSEEventName, 'ping'>]?: (data: SSEEventData<E>) => void;
};

let streamAbort: AbortController | null = null;
let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
// Tracked so the `member.removed` handler can detect self-removal and clear
// the local token. The connectSSE/disconnectSSE pair guarantees exactly one
// active slug at a time.
let currentSlug: string | null = null;
// Fired after a *re-established* connection (not the first connect). The
// stream carries no event ids and the server buffers nothing, so any
// mutation during the disconnect window is missed; the consumer uses this to
// re-fetch a full project snapshot and reconcile the store.
let onReconnect: (() => void) | null = null;
// Fired when the stream is refused with 428: the member must re-accept updated
// legal terms, which the consumer's own load flow gates on.
let onTermsRequired: (() => void) | null = null;
// Set by `stream.evicted`: the server is closing this stream because the same
// member opened a newer one past its per-member cap. Reconnecting promptly
// would evict that newer stream in turn (forever, across 4+ tabs/devices).
let evicted = false;
// The server pings every SSE_KEEPALIVE_MS. Silence well past that means a
// half-open connection (mobile sleep, NAT timeout) that would otherwise show
// "connected" while missing every event.
const STALE_STREAM_MS = SSE_KEEPALIVE_MS * 2.5;
const SCRATCHPAD_EDITOR_STALE_MS = 6_500;
const scratchpadEditorTimers = new Map<string, ReturnType<typeof setTimeout>>();

function handleScratchpadEditing(data: { memberId: string; editing: boolean }) {
  const existingTimer = scratchpadEditorTimers.get(data.memberId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    scratchpadEditorTimers.delete(data.memberId);
  }

  setScratchpadEditing(data.memberId, data.editing);

  if (data.editing) {
    scratchpadEditorTimers.set(
      data.memberId,
      setTimeout(() => {
        scratchpadEditorTimers.delete(data.memberId);
        setScratchpadEditing(data.memberId, false);
      }, SCRATCHPAD_EDITOR_STALE_MS),
    );
  }
}

// The creator deleted the whole Space (possibly while we were offline); this
// device's token is already dead (cascade). Drop local state and leave — home,
// not /join, since the slug no longer resolves.
function leaveDeletedSpace(slug: string) {
  void clearPushSubscription(slug);
  clearIdentity(slug);
  window.location.assign('/');
}

const EVENT_HANDLERS: SSEEventHandlers = {
  'item.created': (d) => addItem(d.item),
  'item.updated': (d) => updateItem(d.item),
  'item.deleted': (d) => removeItem(d.itemId),
  'item.restored': (d) => restoreItemInStore(d.item),
  'member.joined': (d) => addMember(d.member),
  'member.updated': (d) => updateMemberInStore(d.member),
  'member.removed': (d) => {
    // If the server just removed *us*, the join token is already invalid.
    // Drop it locally and bounce to /join instead of letting the SPA carry
    // a dead credential until the next 401.
    if (currentSlug && getMemberId(currentSlug) === d.memberId) {
      // Best-effort: drop the browser's PushSubscription before the redirect
      // so the next user on a shared browser doesn't inherit this one.
      void clearPushSubscription(currentSlug);
      clearIdentity(currentSlug);
      window.location.assign(`/${currentSlug}/join`);
      return;
    }
    removeMember(d.memberId);
  },
  'project.updated': (d) => updateProject(d.project),
  'project.deleted': () => {
    if (currentSlug) leaveDeletedSpace(currentSlug);
  },
  'scratchpad.updated': (d) => updateScratchpad(d.scratchpad),
  'scratchpad.editing': (d) => handleScratchpadEditing(d),
  'attachment.created': (d) => addAttachment(d.attachment),
  'attachment.deleted': (d) => removeAttachment(d.attachmentId),
  'panel.created': (d) => addPanel(d.panel),
  'panel.updated': (d) => updatePanel(d.panel),
  'panel.deleted': (d) => removePanel(d.panelId),
  'poll.vote': (d) => setPollVote(d.panelId, d.memberId, d.optionId),
  'timeslot.response': (d) => setTimeSlotResponse(d.panelId, d.memberId, d.slotId, d.available),
  presence: (d) => setPresence(d.online),
  'stream.evicted': () => {
    evicted = true;
  },
  activity: (d) => addActivity(d.entry),
};

function dispatchSSEEvent(eventName: string, data: string) {
  if (eventName === 'ping') return;
  const handler = EVENT_HANDLERS[eventName as Exclude<SSEEventName, 'ping'>];
  if (!handler) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return; // malformed wire data; skip the event
  }
  try {
    (handler as (d: unknown) => void)(parsed);
  } catch (err) {
    // A throwing store handler is a real bug, not wire noise — surface it
    // instead of silently diverging from server state (but keep the read
    // loop alive).
    console.error(`SSE handler for "${eventName}" failed`, err);
  }
}

// A refusal no retry can fix: 401 (token dead), 404 (Space deleted) or 428
// (updated legal terms await acceptance).
class FatalStatusError extends Error {
  constructor(readonly status: number) {
    super(`SSE refused with ${status}`);
  }
}

async function readEventStream(slug: string, token: string, controller: AbortController) {
  const res = await fetch(`/api/projects/${slug}/events`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: controller.signal,
  });

  if (res.status === 401 || res.status === 404 || res.status === 428) {
    throw new FatalStatusError(res.status);
  }

  if (!res.ok || !res.body) {
    throw new Error('SSE connection failed');
  }

  // A successful read after one or more failed attempts means we just
  // recovered a dropped stream; reconcile the snapshot the gap may have
  // skipped. The first connect (attempts === 0) is paired with the initial
  // project load, so it needs no resync.
  const wasReconnect = reconnectAttempts > 0;
  reconnectAttempts = 0;
  setConnected(true);
  if (wasReconnect) onReconnect?.();

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSSEParser();
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const armWatchdog = () => {
    clearTimeout(watchdog);
    // Leaves streamAbort pointing at this controller, so openStream's catch
    // reconnects instead of reading this as an intentional teardown.
    watchdog = setTimeout(() => controller.abort(), STALE_STREAM_MS);
  };

  try {
    armWatchdog();
    while (true) {
      const { value, done } = await reader.read();
      armWatchdog();
      const chunk = decoder.decode(value, { stream: !done });
      for (const ev of parser.feed(chunk)) dispatchSSEEvent(ev.event, ev.data);
      if (done) break;
    }
  } finally {
    clearTimeout(watchdog);
    reader.releaseLock();
  }

  throw new Error('SSE stream closed');
}

// Reconnect an evicted stream once its tab is visible again. Counted as a
// reconnect so the onReconnect resync heals what the idle gap missed.
function resumeAfterEviction() {
  if (document.visibilityState !== 'visible' || !currentSlug) return;
  document.removeEventListener('visibilitychange', resumeAfterEviction);
  reconnectAttempts++;
  openStream(currentSlug);
}

function scheduleReconnect(slug: string) {
  setConnected(false);
  const base = Math.min(1000 * 2 ** reconnectAttempts, 30000);
  const delay = base * (0.5 + Math.random() / 2);
  reconnectAttempts++;
  // Reuse openStream (not connectSSE) so the reconnect keeps the registered
  // onReconnect callback instead of resetting it.
  reconnectTimeout = setTimeout(() => openStream(slug), delay);
}

// Shared recovery for "this device's token is no longer valid" (member
// removed, merged away, identity cleared) — the single place that clears
// credentials and redirects, whether the 401 came from the stream or a
// project load. Offer existing-member sign-in even if this device forgot the email.
export function handleUnauthorized(slug: string) {
  setConnected(false);
  void clearPushSubscription(slug);
  clearIdentity(slug);
  // replace, not assign: Back must not return to the broken /{slug} URL,
  // which would just 401-redirect here again.
  window.location.replace(`/${slug}/join?recover=1`);
}

function openStream(slug: string): void {
  const token = getToken(slug);
  if (!token) {
    // Identity was cleared out from under a live session (e.g. another tab
    // left the Space). Without this the reconnect chain would dead-end with
    // a permanent "Reconnecting…" banner; recover the same way as a 401.
    handleUnauthorized(slug);
    return;
  }

  // Abort any in-flight stream but keep timers / currentSlug / onReconnect,
  // so a reconnect doesn't tear down the session bookkeeping.
  streamAbort?.abort();
  const controller = new AbortController();
  streamAbort = controller;
  evicted = false;

  readEventStream(slug, token, controller).catch((err) => {
    // Replaced or torn down on purpose (the stale-stream watchdog aborts
    // without replacing, so it falls through to a reconnect).
    if (streamAbort !== controller) return;
    if (err instanceof FatalStatusError) {
      // A 401 for a token that was rotated meanwhile (email verified here or in
      // another tab) is no sign-out: retry with the stored one.
      if (err.status === 401 && getToken(slug) !== token) scheduleReconnect(slug);
      else if (err.status === 401) handleUnauthorized(slug);
      else if (err.status === 404) leaveDeletedSpace(slug);
      else {
        setConnected(false);
        onTermsRequired?.();
      }
      return;
    }
    if (evicted) {
      // A hidden tab waits until it's looked at; a visible one retries at the
      // slowest backoff, so only 4+ visible streams can evict each other.
      if (document.visibilityState === 'hidden') {
        setConnected(false);
        document.addEventListener('visibilitychange', resumeAfterEviction);
        return;
      }
      reconnectAttempts = Math.max(reconnectAttempts, 5);
    }
    scheduleReconnect(slug);
  });
}

export function connectSSE(
  slug: string,
  onReconnectResync?: () => void,
  onTermsRequiredCallback?: () => void,
): void {
  disconnectSSE();
  currentSlug = slug;
  onReconnect = onReconnectResync ?? null;
  onTermsRequired = onTermsRequiredCallback ?? null;
  openStream(slug);
}

export function disconnectSSE(): void {
  streamAbort?.abort();
  streamAbort = null;
  if (reconnectTimeout) {
    clearTimeout(reconnectTimeout);
    reconnectTimeout = null;
  }
  document.removeEventListener('visibilitychange', resumeAfterEviction);
  scratchpadEditorTimers.forEach((timer) => clearTimeout(timer));
  scratchpadEditorTimers.clear();
  reconnectAttempts = 0;
  evicted = false;
  currentSlug = null;
  onReconnect = null;
  onTermsRequired = null;
  setConnected(false);
}
