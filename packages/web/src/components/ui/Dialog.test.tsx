import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@solidjs/testing-library';
import Dialog from './Dialog';

function renderDialog() {
  const onClose = vi.fn();
  render(() => (
    <Dialog ariaLabel="Edit" onClose={onClose} data-testid="dialog">
      <input aria-label="Name" />
    </Dialog>
  ));
  const dialog = screen.getByTestId('dialog');
  return { onClose, dialog, overlay: dialog.parentElement! };
}

describe('Dialog backdrop', () => {
  it('closes on a click that starts and ends on the backdrop', () => {
    const { onClose, overlay } = renderDialog();

    fireEvent.pointerDown(overlay);
    fireEvent.click(overlay);

    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stays open when a text-selection drag from inside ends on the backdrop', () => {
    const { onClose, overlay } = renderDialog();

    fireEvent.pointerDown(screen.getByRole('textbox', { name: 'Name' }));
    // The click of a drag lands on the common ancestor: the overlay.
    fireEvent.click(overlay);

    expect(onClose).not.toHaveBeenCalled();
  });
});
