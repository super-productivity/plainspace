// Stand-in for vite-plugin-pwa's `virtual:pwa-register` (only the real Vite
// config provides it). Tests drive `onNeedRefresh` through vi.mock.
export function registerSW(_options?: { onNeedRefresh?: () => void }) {
  return () => Promise.resolve();
}
