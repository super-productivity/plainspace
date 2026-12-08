import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@solidjs/testing-library';
import { Show, createSignal } from 'solid-js';
import Popover from './Popover';

function rect(r: Partial<DOMRect>): DOMRect {
  return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, ...r } as DOMRect;
}

function setup(opts: { align?: 'start' | 'end'; anchorRect?: Partial<DOMRect> } = {}) {
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  anchor.getBoundingClientRect = () =>
    rect(opts.anchorRect ?? { top: 100, bottom: 120, left: 50, right: 150 });
  const [open, setOpen] = createSignal(true);
  const onClose = vi.fn(() => setOpen(false));
  render(() => (
    <Show when={open()}>
      <Popover anchor={anchor} onClose={onClose} align={opts.align} data-testid="pop">
        <button data-testid="inside">Inside</button>
      </Popover>
    </Show>
  ));
  return { anchor, onClose, pop: () => screen.queryByTestId('pop') };
}

describe('Popover', () => {
  afterEach(() => document.body.replaceChildren());

  it('closes on Escape but not on a click inside', () => {
    const { onClose, pop } = setup();

    fireEvent.click(screen.getByTestId('inside'));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(pop()).toBeNull();
  });

  it('closes when the backdrop scrim is clicked', () => {
    const { onClose } = setup();
    fireEvent.click(document.querySelector('[role="presentation"]')!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('opens below the anchor, edge-anchored to the chosen side', () => {
    const { pop } = setup({ align: 'start' });
    // jsdom has no layout (size 0), so the edge-anchored fallback applies.
    expect(pop()!.style.top).toBe('124px');
    expect(pop()!.style.left).toBe('50px');
  });

  it('flips above the anchor when it would run past the bottom edge', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(60);
    try {
      const bottom = window.innerHeight - 10;
      const { pop } = setup({ anchorRect: { top: bottom - 20, bottom, left: 50, right: 150 } });
      expect(pop()!.style.top).toBe(`${bottom - 20 - 4 - 200}px`);
      // align=end: the 60px popover's right edge lines up with the anchor's (150).
      expect(pop()!.style.left).toBe('90px');
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('returns focus to the anchor when it closes while focused inside', () => {
    const { anchor } = setup();
    screen.getByTestId('inside').focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(anchor);
  });
});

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

describe('Popover a11y', () => {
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
