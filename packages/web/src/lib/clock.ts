import { createSignal } from 'solid-js';

// Coarse reactive "now" for time-relative UI (e.g. a reminder turning overdue)
// so an open tab re-evaluates it. One shared minute tick, not a timer per row.
const [now, setNow] = createSignal(Date.now());
setInterval(() => setNow(Date.now()), 60_000);

export { now };
