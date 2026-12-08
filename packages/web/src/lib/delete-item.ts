import { api } from './api';
import { addActivity, removeItem, restoreItem, state } from './store';
import { addToast } from './toast';

// Delete-with-undo shared by the hero list (Project) and checklist panels.
// `slug` is fixed at delete time, so an Undo clicked after navigating to
// another Space still restores into the Space the item came from.
export async function deleteItemWithUndo(slug: string, itemId: string): Promise<boolean> {
  const item = state.items.find((i) => i.id === itemId);
  if (!item) return false;
  try {
    await api.deleteItem(slug, itemId);
  } catch {
    // SSE will resync if the delete actually went through.
    addToast('Could not delete the item. Please try again.');
    return false;
  }
  // Apply the confirmed result directly instead of waiting for the SSE echo —
  // during a reconnect window the echo can be seconds away (or missed entirely
  // until resync). Idempotent with the echo.
  removeItem(itemId);
  addToast(
    `"${item.text}" deleted`,
    async () => {
      try {
        const restored = await api.restoreItem(slug, itemId);
        // The store may hold another Space by now; it'll load the item itself.
        if (state.project?.id !== item.projectId) return;
        restoreItem(restored.item);
        if (restored.activity) addActivity(restored.activity);
      } catch {
        addToast(`Could not restore "${item.text}". Please try again.`);
      }
    },
    'Undo',
  );
  return true;
}
