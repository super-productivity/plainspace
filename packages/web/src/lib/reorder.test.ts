import { describe, expect, it } from 'vitest';
import { MAX_ITEM_POSITION, POSITION_GAP, type Item } from '@plainspace/shared';
import { computeReorderPosition } from './reorder';

const item = (id: string, position: number) => ({ id, position }) as Item;

describe('computeReorderPosition', () => {
  it('appends a gap below the last row on a bottom-drop', () => {
    const sorted = [item('a', 1000), item('b', 2000), item('c', 500)];
    expect(computeReorderPosition(sorted, 'b', null)).toEqual({
      kind: 'single',
      position: 2000 + POSITION_GAP,
    });
  });

  it('renumbers instead of exceeding the server position ceiling on a bottom-drop', () => {
    const sorted = [item('a', 1000), item('b', MAX_ITEM_POSITION), item('c', 500)];
    const result = computeReorderPosition(sorted, 'b', null);
    expect(result).toEqual({
      kind: 'renumber',
      positions: new Map([
        ['a', 1000],
        ['b', 2000],
        ['c', 3000],
      ]),
    });
  });
});
