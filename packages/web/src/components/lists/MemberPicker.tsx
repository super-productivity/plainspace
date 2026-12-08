import { For, onMount } from 'solid-js';
import type { Member } from '@plainspace/shared';
import MemberChip from '../members/MemberChip';
import { Popover } from '../ui';
import styles from './MemberPicker.module.css';

interface MemberPickerProps {
  anchor: HTMLElement;
  members: Member[];
  assignedTo: string | null;
  onSelect: (memberId: string | null) => void;
  onClose: () => void;
}

export default function MemberPicker(props: MemberPickerProps) {
  let firstOption: HTMLButtonElement | undefined;
  onMount(() => {
    // Move focus in, onto the current choice, so keyboard users act on the
    // picker instead of tabbing through rows behind the scrim (Popover returns
    // focus to the trigger on close). Falls back to the first option when the
    // assignee is no longer a member.
    const selected =
      firstOption?.parentElement?.querySelector<HTMLElement>('[aria-pressed="true"]');
    (selected ?? firstOption)?.focus({ preventScroll: true });
  });

  return (
    <Popover
      anchor={props.anchor}
      onClose={props.onClose}
      class={styles.popover}
      ariaLabel="Assign to"
      data-testid="member-picker"
    >
      <button
        ref={firstOption}
        class={`${styles.option} ${props.assignedTo === null ? styles.selected : ''}`}
        aria-pressed={props.assignedTo === null}
        onClick={() => {
          props.onSelect(null);
          props.onClose();
        }}
        data-testid="unassign-option"
      >
        <span class={styles.unassignedIcon} aria-hidden="true">
          ∅
        </span>
        <span class={styles.name}>Unassigned</span>
        {props.assignedTo === null && (
          <span class={styles.check} aria-hidden="true">
            ✓
          </span>
        )}
      </button>
      <For each={props.members}>
        {(member) => (
          <button
            class={`${styles.option} ${props.assignedTo === member.id ? styles.selected : ''}`}
            aria-pressed={props.assignedTo === member.id}
            onClick={() => {
              props.onSelect(member.id);
              props.onClose();
            }}
            data-testid={`assign-option-${member.id}`}
          >
            <MemberChip member={member} small />
            <span class={styles.name}>{member.displayName}</span>
            {props.assignedTo === member.id && (
              <span class={styles.check} aria-hidden="true">
                ✓
              </span>
            )}
          </button>
        )}
      </For>
    </Popover>
  );
}
