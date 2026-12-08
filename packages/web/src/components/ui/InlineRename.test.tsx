import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import InlineRename from './InlineRename';

function renderRename() {
  const [value, setValue] = createSignal('Groceries');
  const onCommit = vi.fn();
  const onCancel = vi.fn();
  render(() => (
    <InlineRename
      value={value()}
      ariaLabel="Rename checklist"
      testId="rename"
      onCommit={onCommit}
      onCancel={onCancel}
    />
  ));
  return { setValue, onCommit, onCancel, input: screen.getByTestId('rename') };
}

describe('InlineRename', () => {
  it('does not commit an untouched draft over a rename saved elsewhere meanwhile', () => {
    const { setValue, onCommit, onCancel, input } = renderRename();

    setValue('Hardware store');
    fireEvent.blur(input);

    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('commits a changed draft once, even with the unmount blur after Enter', () => {
    const { onCommit, input } = renderRename();

    fireEvent.input(input, { target: { value: ' Market  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);

    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit).toHaveBeenCalledWith('Market');
  });
});
