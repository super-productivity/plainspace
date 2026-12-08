import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@solidjs/testing-library';
import AddPanelButton from './AddPanelButton';

describe('AddPanelButton row editor', () => {
  // `<Index>` keeps row nodes by position: removing a middle row shifts the
  // values up and unmounts the last input, so focus belongs on the input that
  // now sits at the removed row's position.
  it('focuses the row that takes the removed row’s place', async () => {
    render(() => <AddPanelButton slug="s" />);
    fireEvent.click(screen.getByTestId('add-panel-button'));
    fireEvent.click(await screen.findByTestId('add-panel-type-poll'));
    fireEvent.click(screen.getByTestId('add-panel-add-option'));
    const rows = screen.getAllByTestId('add-panel-option') as HTMLInputElement[];
    rows.forEach((row, i) => fireEvent.input(row, { target: { value: `opt ${i}` } }));

    fireEvent.click(screen.getByRole('button', { name: 'Remove option 2' }));

    await vi.waitFor(() => {
      const active = document.activeElement as HTMLInputElement;
      expect(active).toBe(screen.getAllByTestId('add-panel-option')[1]);
      expect(active.value).toBe('opt 2');
    });
  });
});
