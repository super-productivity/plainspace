import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { MAX_POLL_OPTIONS } from '@plainspace/shared';

const { api } = vi.hoisted(() => ({ api: { createPanel: vi.fn() } }));
vi.mock('../../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api')>('../../lib/api');
  return { ApiError: actual.ApiError, api };
});

import AddPanelButton from './AddPanelButton';
import { ApiError } from '../../lib/api';

function openAs(type: 'poll' | 'timeslot' | 'checklist') {
  render(() => <AddPanelButton slug="abc" />);
  fireEvent.click(screen.getByTestId('add-panel-button'));
  fireEvent.click(screen.getByTestId(`add-panel-type-${type}`));
}

function type(el: HTMLElement, value: string) {
  fireEvent.input(el, { target: { value } });
}

beforeEach(() => {
  api.createPanel.mockReset().mockResolvedValue(undefined);
});

describe('AddPanelButton', () => {
  it('creates a poll with trimmed text and blank options dropped, then closes', async () => {
    openAs('poll');
    const submit = screen.getByTestId('add-panel-submit') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    type(screen.getByTestId('add-panel-question'), '  Lunch?  ');
    const [o1, o2] = screen.getAllByTestId('add-panel-option');
    type(o1, ' Pizza ');
    expect(submit.disabled).toBe(true); // needs two non-blank options
    fireEvent.click(screen.getByTestId('add-panel-add-option'));
    type(o2, 'Sushi');
    expect(submit.disabled).toBe(false);

    fireEvent.click(submit);

    await waitFor(() => expect(screen.queryByTestId('add-panel-dialog')).toBeNull());
    expect(api.createPanel).toHaveBeenCalledWith('abc', {
      type: 'poll',
      question: 'Lunch?',
      options: ['Pizza', 'Sushi'],
    });
  });

  it('creates a checklist from just a title', async () => {
    openAs('checklist');
    expect(screen.queryByTestId('add-panel-option')).toBeNull();
    type(screen.getByTestId('add-panel-title'), 'Packing');
    fireEvent.click(screen.getByTestId('add-panel-checklist-submit'));

    await waitFor(() =>
      expect(api.createPanel).toHaveBeenCalledWith('abc', { type: 'checklist', title: 'Packing' }),
    );
  });

  it('caps rows at the max and never removes below the min', () => {
    openAs('poll');
    expect(screen.queryByLabelText('Remove option 1')).toBeNull();
    for (let i = 2; i < MAX_POLL_OPTIONS; i++) {
      fireEvent.click(screen.getByTestId('add-panel-add-option'));
    }
    expect(screen.getAllByTestId('add-panel-option')).toHaveLength(MAX_POLL_OPTIONS);
    expect(screen.queryByTestId('add-panel-add-option')).toBeNull();

    fireEvent.click(screen.getByLabelText('Remove option 1'));
    expect(screen.getAllByTestId('add-panel-option')).toHaveLength(MAX_POLL_OPTIONS - 1);
  });

  it('keeps the dialog open and shows the server error on failure', async () => {
    api.createPanel.mockRejectedValue(new ApiError(422, { error: 'Too many panels' }));
    openAs('timeslot');
    type(screen.getByTestId('add-panel-title'), 'Meetup');
    const [s1, s2] = screen.getAllByTestId('add-panel-slot');
    type(s1, 'Mon');
    type(s2, 'Tue');
    fireEvent.click(screen.getByTestId('add-panel-timeslot-submit'));

    expect((await screen.findByRole('alert')).textContent).toBe('Too many panels');
    expect(screen.queryByTestId('add-panel-dialog')).not.toBeNull();
  });

  it('keeps typed values when going back to the chooser', () => {
    openAs('checklist');
    type(screen.getByTestId('add-panel-title'), 'Draft');
    fireEvent.click(screen.getByTestId('add-panel-back'));
    fireEvent.click(screen.getByTestId('add-panel-type-checklist'));
    expect((screen.getByTestId('add-panel-title') as HTMLInputElement).value).toBe('Draft');
  });
});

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
