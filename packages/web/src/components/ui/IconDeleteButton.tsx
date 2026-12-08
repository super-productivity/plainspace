import styles from './IconDeleteButton.module.css';

interface IconDeleteButtonProps {
  onClick: () => void;
  /** Used for both aria-label and the native tooltip, e.g. "Delete poll". */
  label: string;
  disabled?: boolean;
  testId?: string;
}

/** The trash glyph shared by IconDeleteButton and the list-item delete actions. */
export function TrashIcon(props: { size: number }) {
  return (
    <svg
      width={props.size}
      height={props.size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    </svg>
  );
}

// A small, muted trash-icon button for compact headers.
export default function IconDeleteButton(props: IconDeleteButtonProps) {
  return (
    <button
      type="button"
      class={styles.button}
      onClick={() => props.onClick()}
      disabled={props.disabled}
      aria-label={props.label}
      title={props.label}
      data-testid={props.testId}
    >
      <TrashIcon size={14} />
    </button>
  );
}
