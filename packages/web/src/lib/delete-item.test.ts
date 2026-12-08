import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item } from '@plainspace/shared';

const { api, addToast } = vi.hoisted(() => ({
  api: { deleteItem: vi.fn(), restoreItem: vi.fn() },
  addToast: vi.fn(),
}));
vi.mock('./api', () => ({ api }));
vi.mock('./toast', () => ({ addToast }));

import { deleteItemWithUndo } from './delete-item';
import { addItem, resetState, state, updateProject } from './store';

const task = { id: 'i1', projectId: 'p1', listId: 'l1', text: 'Buy milk' } as Item;

function loadSpace(id: string) {
  resetState();
  updateProject({ id, updatedAt: '2026-01-01T00:00:00.000Z' } as never);
}

async function deleteAndGetUndo() {
  await deleteItemWithUndo('weekend', 'i1');
  return addToast.mock.calls[0][1] as () => Promise<void>;
}

beforeEach(() => {
  vi.clearAllMocks();
  loadSpace('p1');
  addItem(task);
  api.deleteItem.mockResolvedValue(undefined);
});

describe('deleteItemWithUndo', () => {
  it('restores into the Space the item was deleted from, even after navigating away', async () => {
    const undo = await deleteAndGetUndo();
    expect(state.items).toEqual([]);
    api.restoreItem.mockResolvedValue({ item: task, activity: { id: 'a1' } });

    loadSpace('p2');
    await undo();

    expect(api.restoreItem).toHaveBeenCalledWith('weekend', 'i1');
    // The other Space's store isn't polluted with the restored row.
    expect(state.items).toEqual([]);
    expect(state.activity).toEqual([]);
  });

  it('puts the row back in the current Space on undo', async () => {
    const undo = await deleteAndGetUndo();
    api.restoreItem.mockResolvedValue({ item: task });

    await undo();

    expect(state.items.map((i) => i.id)).toEqual(['i1']);
  });

  it('reports a failed undo instead of failing silently', async () => {
    const undo = await deleteAndGetUndo();
    api.restoreItem.mockRejectedValue(new Error('offline'));

    await undo();

    expect(addToast).toHaveBeenLastCalledWith('Could not restore "Buy milk". Please try again.');
  });
});
