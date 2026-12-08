import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@solidjs/testing-library';
import Popover from './Popover';

// jsdom has no layout, so every element reports zero client rects and would be
// filtered out as unfocusable; give the buttons a box.
function visible(el: HTMLElement) {
  el.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList;
  return el;
}

function renderPopover() {
  const anchor = document.createElement('button');
  document.body.append(anchor);
  render(() => (
    <Popover anchor={anchor} onClose={() => {}} ariaLabel="Set reminder">
      <button ref={visible} data-testid="first">
        First
      </button>
      <button ref={visible} data-testid="last">
        Last
      </button>
    </Popover>
  ));
  return { first: screen.getByTestId('first'), last: screen.getByTestId('last') };
}

describe('Popover', () => {
  it('is a labelled modal dialog', () => {
    renderPopover();
    const dialog = screen.getByRole('dialog', { name: 'Set reminder' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
  });

  // The popover is portalled to the end of <body>: an unhandled Tab would walk
  // the page behind the scrim (or out of the document) while the scrim keeps
  // swallowing clicks.
  it('wraps Tab and Shift+Tab inside the popover', () => {
    const { first, last } = renderPopover();

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  // tabIndex=-1 lets a click on blank space focus the container itself; that
  // is inside the popover, so Shift+Tab must wrap rather than escape.
  it('wraps Shift+Tab from the focused container', () => {
    const { last } = renderPopover();
    const dialog = screen.getByRole('dialog');
    dialog.focus();

    const notPrevented = fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });

    expect(notPrevented).toBe(false);
    expect(document.activeElement).toBe(last);
  });
});
