import { DEFAULT_KANBAN_COLUMNS } from '@plainspace/shared';
import { db } from '../db/connection.js';
import { lists, scratchpads } from '../db/schema.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Seed the primary (hero) list and the scratchpad for a brand-new Space. Every
// Space-creation path calls this inside its creation transaction, so reads
// (GET /:slug, integration) can rely on both rows existing.
export async function seedProjectDefaults(
  tx: Tx,
  { projectId, memberId }: { projectId: string; memberId: string },
): Promise<void> {
  await tx
    .insert(lists)
    .values({ projectId, columns: DEFAULT_KANBAN_COLUMNS, createdBy: memberId });
  await tx.insert(scratchpads).values({ projectId, createdBy: memberId, updatedBy: memberId });
}
