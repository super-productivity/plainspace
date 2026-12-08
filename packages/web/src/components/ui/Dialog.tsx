import type { JSX } from 'solid-js';
import { onCleanup, onMount } from 'solid-js';
import { Portal } from 'solid-js/web';
import styles from './Dialog.module.css';
import { getFocusableElements, trapTab } from './focusable';

// Open dialogs, in mount order. With nested dialogs (e.g. a ConfirmDialog
// opened from inside a side panel) every instance gets the document keydown,
// so Escape must only act on the topmost one or both would close at once.
const openDialogs: HTMLElement[] = [];

interface DialogProps {
  onClose: () => void;
  ariaLabel?: string;
  class?: string;
  placement?: 'center' | 'side';
  children: JSX.Element;
  'data-testid'?: string;
}

export default function Dialog(props: DialogProps) {
  let dialogRef: HTMLDivElement | undefined;
  let previousActiveElement: HTMLElement | null = null;

  function handleKey(e: KeyboardEvent) {
    if (dialogRef !== openDialogs[openDialogs.length - 1]) return;
    if (e.key === 'Escape') props.onClose();
    trapTab(e, dialogRef);
  }

  onMount(() => {
    if (dialogRef) openDialogs.push(dialogRef);
    previousActiveElement =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.addEventListener('keydown', handleKey);
    queueMicrotask(() => {
      const [first] = getFocusableElements(dialogRef);
      (first ?? dialogRef)?.focus();
    });
  });
  onCleanup(() => {
    const index = dialogRef ? openDialogs.indexOf(dialogRef) : -1;
    if (index !== -1) openDialogs.splice(index, 1);
    document.removeEventListener('keydown', handleKey);
    previousActiveElement?.focus();
  });

  const isSidePanel = () => props.placement === 'side';
  // A text-selection drag that starts inside the dialog and is released over
  // the backdrop also fires a click on the overlay. Only a press that began on
  // the backdrop itself means "dismiss" (else the form is wiped mid-selection).
  let pressedOnOverlay = false;

  return (
    <Portal>
      <div
        class={`${styles.overlay} ${isSidePanel() ? styles.sideOverlay : ''}`}
        onPointerDown={(e) => (pressedOnOverlay = e.target === e.currentTarget)}
        onClick={() => {
          if (pressedOnOverlay) props.onClose();
        }}
        role="presentation"
      >
        <div
          ref={(el) => (dialogRef = el)}
          class={`${styles.dialog} ${isSidePanel() ? styles.sideDialog : ''} ${props.class ?? ''}`}
          role="dialog"
          aria-modal="true"
          aria-label={props.ariaLabel}
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          data-testid={props['data-testid']}
        >
          {props.children}
        </div>
      </div>
    </Portal>
  );
}
