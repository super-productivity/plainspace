import { Index, Show, createEffect, createSignal, on, type JSX } from 'solid-js';
import Popover from './Popover';
import styles from './Menu.module.css';

export interface MenuItem {
  label: string;
  onSelect: (trigger: HTMLButtonElement) => void;
  icon?: JSX.Element;
  /** Render in the danger color (e.g. a Delete action). */
  danger?: boolean;
  testId?: string;
}

interface MenuProps {
  /** aria-label + native tooltip for the trigger, e.g. "Checklist actions". */
  label: string;
  items: MenuItem[];
  class?: string;
  menuTestId?: string;
  triggerTestId?: string;
  onOpen?: () => void;
  onTriggerPointerDown?: JSX.EventHandler<HTMLButtonElement, PointerEvent>;
}

// A "⋯ more" trigger that opens a popover list of actions. Shared so card
// headers (checklist panels today) don't each re-implement the trigger button,
// the popover wiring, and the menu-item styling.
export default function Menu(props: MenuProps) {
  // The trigger element stays mounted the whole time, so it's a stable anchor.
  // (Anchoring on a signal that goes null on close makes Popover's onCleanup
  // read a stale value as the menu tears down.)
  let triggerRef: HTMLButtonElement | undefined;
  const itemRefs: HTMLButtonElement[] = [];
  const [open, setOpen] = createSignal(false);

  // Items are keyed by position, so if the count changes while open (e.g. a
  // collaborator's reorder adds or drops "Move up"), the focused slot would
  // silently hold a different action. Close instead; Popover returns focus to
  // the trigger.
  createEffect(
    on(
      () => open() && props.items.length,
      (count, prev) => {
        if (count && prev && count !== prev) setOpen(false);
      },
    ),
  );

  function openMenu() {
    props.onOpen?.();
    setOpen(true);
    queueMicrotask(() => itemRefs[0]?.focus());
  }

  function handleMenuKeyDown(event: KeyboardEvent) {
    // The menu is portalled to the end of <body>, so Tab would walk out of the
    // document entirely — leaving focus on <body> and the menu still open, with
    // its backdrop silently eating every click. Close instead; Popover's cleanup
    // hands focus back to the trigger.
    if (event.key === 'Tab') {
      setOpen(false);
      return;
    }
    const items = itemRefs.slice(0, props.items.length);
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number | undefined;
    if (event.key === 'ArrowDown') next = (current + 1) % items.length;
    if (event.key === 'ArrowUp') next = (current - 1 + items.length) % items.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = items.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    items[next]?.focus();
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        class={`${styles.trigger} ${props.class ?? ''}`}
        onClick={() => (open() ? setOpen(false) : openMenu())}
        onPointerDown={(event) => props.onTriggerPointerDown?.(event)}
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={open()}
        title={props.label}
        data-testid={props.triggerTestId}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="19" cy="12" r="1.8" />
        </svg>
      </button>
      <Show when={open()}>
        <Popover
          anchor={triggerRef!}
          onClose={() => setOpen(false)}
          class={styles.menu}
          role="menu"
          ariaLabel={props.label}
          data-testid={props.menuTestId}
        >
          <div onKeyDown={handleMenuKeyDown}>
            {/* Keyed by position, not identity: callers build fresh item
                objects on every read, so <For> would remount every button on
                any reactive change (e.g. a collaborator's edit) and drop the
                focused item to <body>. */}
            <Index each={props.items}>
              {(item, index) => (
                <button
                  ref={(element) => (itemRefs[index] = element)}
                  type="button"
                  role="menuitem"
                  // Arrow keys move between items (APG); only the trigger is in
                  // the tab sequence.
                  tabindex="-1"
                  class={`${styles.item} ${item().danger ? styles.danger : ''}`}
                  onClick={() => {
                    // Close first so the popover's focus-return runs before the
                    // action moves focus (e.g. Rename focuses the title input).
                    setOpen(false);
                    item().onSelect(triggerRef!);
                  }}
                  data-testid={item().testId}
                >
                  <Show when={item().icon}>
                    <span class={styles.icon}>{item().icon}</span>
                  </Show>
                  {item().label}
                </button>
              )}
            </Index>
          </div>
        </Popover>
      </Show>
    </>
  );
}
