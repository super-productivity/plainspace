import { createSignal } from 'solid-js';
import { registerSW } from 'virtual:pwa-register';

// equals:false so every onNeedRefresh notifies, even while already true: a
// later update must re-show a toast the user dismissed for an earlier one.
const [updateReady, setUpdateReady] = createSignal(false, { equals: false });

let applyUpdate: (() => Promise<void>) | null = null;

export function setupServiceWorker() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  applyUpdate = registerSW({
    onNeedRefresh() {
      setUpdateReady(true);
    },
  }) as unknown as () => Promise<void>;
}

export { updateReady };

export function reloadForUpdate() {
  setUpdateReady(false);
  void applyUpdate?.();
}
