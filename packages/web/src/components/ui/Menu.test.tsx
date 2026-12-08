import { describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { fireEvent, render, screen } from '@solidjs/testing-library';
import Menu from './Menu';

function renderMenu() {
  const onSelect = vi.fn();
  render(() => (
    <Menu
      label="Row actions"
      triggerTestId="menu-trigger"
      items={[
        { label: 'First', onSelect, testId: 'menu-first' },
        { label: 'Second', onSelect, testId: 'menu-second' },
      ]}
    />
  ));
  return { trigger: screen.getByTestId('menu-trigger'), onSelect };
}

describe('Menu keyboard behaviour', () => {
  it('opens onto its first item', async () => {
    const { trigger } = renderMenu();

    fireEvent.click(trigger);
    const first = await screen.findByTestId('menu-first');

    await vi.waitFor(() => expect(document.activeElement).toBe(first));
  });

  // The menu is portalled to the end of <body>, so an unhandled Tab walks out of
  // the document: focus lands on <body> and the menu stays open, with its
  // backdrop swallowing every click on the page.
  it('closes and returns focus to the trigger on Tab', async () => {
    const { trigger } = renderMenu();

    fireEvent.click(trigger);
    const first = await screen.findByTestId('menu-first');
    await vi.waitFor(() => expect(document.activeElement).toBe(first));

    fireEvent.keyDown(first, { key: 'Tab' });

    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  // Only the trigger is in the tab sequence; arrows move between items.
  it('keeps its items out of the tab order', async () => {
    const { trigger } = renderMenu();

    fireEvent.click(trigger);
    const first = await screen.findByTestId('menu-first');

    expect(first.getAttribute('tabindex')).toBe('-1');
    expect(screen.getByTestId('menu-second').getAttribute('tabindex')).toBe('-1');
  });

  // Callers build fresh item objects on every read, so any reactive change
  // (a collaborator's edit) hands the menu new objects. The focused item must
  // survive that instead of being remounted and dropping focus to <body>.
  it('keeps focus on the active item when the items are rebuilt', async () => {
    const [label, setLabel] = createSignal('Second');
    render(() => (
      <Menu
        label="Row actions"
        triggerTestId="menu-trigger"
        items={[
          { label: 'First', onSelect: () => {}, testId: 'menu-first' },
          { label: label(), onSelect: () => {}, testId: 'menu-second' },
        ]}
      />
    ));
    fireEvent.click(screen.getByTestId('menu-trigger'));
    const first = await screen.findByTestId('menu-first');
    await vi.waitFor(() => expect(document.activeElement).toBe(first));
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    const second = screen.getByTestId('menu-second');
    expect(document.activeElement).toBe(second);

    setLabel('Second (renamed)');

    expect(second.textContent).toBe('Second (renamed)');
    expect(screen.getByTestId('menu-second')).toBe(second);
    expect(document.activeElement).toBe(second);
  });

  // With positional keying, a changed item count would leave focus on a slot
  // that now holds a different action (Enter could hit Delete). Close instead.
  it('closes and refocuses the trigger when the item count changes while open', async () => {
    const [canMove, setCanMove] = createSignal(true);
    render(() => (
      <Menu
        label="Row actions"
        triggerTestId="menu-trigger"
        items={[
          ...(canMove() ? [{ label: 'Move up', onSelect: () => {}, testId: 'menu-move' }] : []),
          { label: 'Delete', onSelect: () => {}, testId: 'menu-delete' },
        ]}
      />
    ));
    const trigger = screen.getByTestId('menu-trigger');
    fireEvent.click(trigger);
    const first = await screen.findByTestId('menu-move');
    await vi.waitFor(() => expect(document.activeElement).toBe(first));

    setCanMove(false);

    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
