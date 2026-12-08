import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@solidjs/testing-library';
import type { RepeatRule } from '@plainspace/shared';
import ReminderPicker from './ReminderPicker';

// Wed 2026-06-10 10:30 local. Only Date is faked so Solid's scheduling is untouched.
const NOW = new Date(2026, 5, 10, 10, 30);

function open(props: { remindAt?: string | null; repeat?: RepeatRule | null } = {}) {
  const onSet = vi.fn();
  const onClose = vi.fn();
  render(() => (
    <ReminderPicker
      anchor={document.createElement('button')}
      remindAt={props.remindAt ?? null}
      repeat={props.repeat ?? null}
      onSet={onSet}
      onClose={onClose}
    />
  ));
  return { onSet, onClose };
}

const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const save = () => screen.getByTestId('reminder-save') as HTMLButtonElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('ReminderPicker', () => {
  it('commits a preset immediately and offers it as "Same as last" next time', () => {
    const { onSet, onClose } = open();
    click('reminder-preset-1h');

    expect(onSet).toHaveBeenCalledWith(new Date(NOW.getTime() + 3_600_000).toISOString(), null);
    expect(onClose).toHaveBeenCalled();

    open();
    expect(screen.getByTestId('reminder-preset-last').textContent).toMatch(/^Same as last/);
  });

  it('combines a day, a time chip and a repeat option into one rule on Save', () => {
    const { onSet } = open();
    expect(save().disabled).toBe(true);

    click('reminder-day-2026-06-15'); // a Monday
    click('reminder-time-afternoon');
    click('reminder-repeat-weekly');
    click('reminder-save');

    const iso = new Date(2026, 5, 15, 14, 0).toISOString();
    expect(onSet).toHaveBeenCalledWith(
      iso,
      expect.objectContaining({ freq: 'weekly', interval: 1, byWeekday: ['MO'] }),
    );
  });

  it('disables past days and navigating before the current month', () => {
    open();
    expect((screen.getByTestId('reminder-day-2026-06-09') as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByTestId('reminder-month-prev') as HTMLButtonElement).disabled).toBe(true);

    click('reminder-month-next');
    expect((screen.getByTestId('reminder-month-prev') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId('reminder-day-2026-07-31')).not.toBeNull();
  });

  it('rolls a time chip that is already past today over to tomorrow', () => {
    const { onSet } = open();
    click('reminder-time-morning'); // 09:00 < 10:30 now
    click('reminder-save');
    expect(onSet).toHaveBeenCalledWith(new Date(2026, 5, 11, 9, 0).toISOString(), null);
  });

  it('warns that a monthly rule on the 31st skips shorter months', () => {
    open({ remindAt: new Date(2026, 6, 31, 9, 0).toISOString() });
    expect(screen.queryByTestId('reminder-monthly-hint')).toBeNull();
    click('reminder-repeat-monthly');
    expect(screen.getByTestId('reminder-monthly-hint').textContent).toBe(
      'Months without a 31st are skipped',
    );
  });

  it('only offers Clear for an existing reminder, and clears the repeat with it', () => {
    open();
    expect(screen.queryByTestId('reminder-clear')).toBeNull();

    const { onSet } = open({
      remindAt: new Date(2026, 5, 12, 9, 0).toISOString(),
      repeat: { freq: 'daily', interval: 1, tz: 'UTC', anchor: '2026-06-12T07:00:00.000Z' },
    });
    click('reminder-clear');
    expect(onSet).toHaveBeenCalledWith(null, null);
  });
});
