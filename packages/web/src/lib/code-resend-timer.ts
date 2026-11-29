import { createSignal, onCleanup } from 'solid-js';
import { CODE_REQUEST_WINDOW_MS } from '@plainspace/shared';

export function createCodeResendTimer() {
  const [wait, setWait] = createSignal('');
  let timer: number | undefined;

  function start(requestedAt = Date.now()) {
    window.clearInterval(timer);
    const until = requestedAt + CODE_REQUEST_WINDOW_MS;
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setWait(
        seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '',
      );
      if (!seconds) window.clearInterval(timer);
    };
    tick();
    if (wait()) timer = window.setInterval(tick, 1000);
  }

  onCleanup(() => window.clearInterval(timer));
  return { wait, start };
}
