const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

// Tabbable descendants of `root`, in DOM order. getClientRects() is empty for
// elements in a display:none subtree (e.g. a collapsed [hidden] section), which
// can't be focused; excluding them keeps a Tab wrap-around anchored to
// reachable elements so focus stays trapped.
export function getFocusableElements(root: HTMLElement | undefined): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.tabIndex !== -1 && el.getClientRects().length > 0,
  );
}

// Keep Tab / Shift+Tab inside `root` by wrapping at either end. Focus outside
// `root` is left alone: it may sit in a layer stacked on top (a Popover opened
// from inside a Dialog), whose own trap handles it.
export function trapTab(e: KeyboardEvent, root: HTMLElement | undefined) {
  if (e.key !== 'Tab' || !root) return;
  const focusable = getFocusableElements(root);
  const active = document.activeElement;
  const index = focusable.indexOf(active as HTMLElement);
  // Focus on the container itself (a click on blank space) counts as inside.
  if (focusable.length && active !== root && index !== (e.shiftKey ? 0 : focusable.length - 1))
    return;
  e.preventDefault();
  (focusable.at(e.shiftKey ? -1 : 0) ?? root).focus();
}
