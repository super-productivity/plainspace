// API tokens authorize the holder for every project where their verified email
// is a member. Tokens are scoped to the email, not to a single project: if the
// same verified email is a member of N projects, the token can act in all of
// them. This is intentional so a user can use one PAT across all their Spaces.
// Revocation: DELETE /api/projects/:slug/auth/api-tokens revokes the email's
// active token (there is at most one).
import { Hono, type Context } from 'hono';
import {
  eq,
  ne,
  and,
  or,
  isNull,
  isNotNull,
  inArray,
  asc,
  desc,
  count,
  max,
  sql,
} from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { db } from '../db/connection.js';
import { assignmentNotifications, members, items, lists, projects } from '../db/schema.js';
import { apiTokenMiddleware, type ApiTokenContext } from '../middleware/api-token.js';
import { isUuid } from '../middleware/uuid-param.js';
import { sseManager } from '../services/sse-manager.js';
import { recordActivity } from '../services/activity.js';
import { softDeleteItem } from '../services/item-deletion.js';
import { serializeItem, serializeProject } from '../lib/serialize.js';
import { encryptedEmailFields, normalizeEmail } from '../lib/email-crypto.js';
import { seedProjectDefaults } from '../services/project-defaults.js';
import { recurrenceUpdateOnCheck } from '../lib/next-occurrence.js';
import { applyRepeatUpdate } from './items.js';
import { checkRateLimit } from '../lib/rate-limit.js';
import {
  itemUrl,
  projectUrl,
  TOS_VERSION,
  SLUG_LENGTH,
  MEMBER_COLORS,
  MAX_DISPLAY_NAME_LENGTH,
  POSITION_GAP,
  CreateSpaceViaTokenSchema,
  CreateTaskViaTokenSchema,
  TeamTaskTitleViaTokenSchema,
  UpdateTeamTaskViaTokenSchema,
  UpdateTaskViaTokenSchema,
  type SPTask,
} from '@plainspace/shared';
import { readJson } from '../lib/json.js';
import { idempotent } from '../lib/idempotency.js';
import { hasItemCapacity, ITEM_CAPACITY_ERROR } from '../services/item-capacity.js';

export const integrationRoutes = new Hono<{ Variables: ApiTokenContext }>();

integrationRoutes.use('*', apiTokenMiddleware);

type MemberRow = typeof members.$inferSelect;
type ItemRow = typeof items.$inferSelect;
type ListRow = typeof lists.$inferSelect;
type ProjectRow = typeof projects.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function queueAssignmentNotification(
  tx: Tx,
  itemId: string,
  memberId: string,
): Promise<void> {
  await tx
    .insert(assignmentNotifications)
    .values({ memberId, itemId })
    .onConflictDoUpdate({
      target: [assignmentNotifications.memberId, assignmentNotifications.itemId],
      set: { assignedAt: new Date() },
    });
}

// An SP retry or echo re-sends the current schedule; it is not a reschedule.
const isSameSchedule = (item: ItemRow, scheduledAt: string | null) =>
  (item.remindAt?.getTime() ?? null) === (scheduledAt === null ? null : Date.parse(scheduledAt));

function scheduleUpdates(item: ItemRow, scheduledAt: string | null): Partial<ItemRow> | null {
  // Removing a recurring schedule would discard the Space's repeat rule.
  if (scheduledAt === null && item.repeat) return null;
  // An echo must not re-arm an already-delivered reminder or re-anchor its
  // series: write it back as is.
  if (isSameSchedule(item, scheduledAt)) return { remindAt: item.remindAt };
  const updates: Partial<ItemRow> = {
    remindAt: scheduledAt ? new Date(scheduledAt) : null,
    notifiedAt: null,
  };
  applyRepeatUpdate(updates, { remindAt: scheduledAt }, item);
  return updates;
}

// PATCH, DELETE and claim each broadcast over SSE; bound them per API token so
// a leaked PAT or a runaway client loop can't flood a Space (cf. the in-app
// item-update limit).
function writeThrottled(c: Context<{ Variables: ApiTokenContext }>): boolean {
  return !checkRateLimit(`integration-write:${c.get('apiTokenId')}`, 240, 60_000);
}

type IntegrationScope = {
  memberRows: MemberRow[];
  memberIds: string[];
  projectIds: string[];
  memberByProjectId: Map<string, MemberRow>;
};

async function loadIntegrationScope(emailLookup: Buffer): Promise<IntegrationScope> {
  const memberRows = await db.query.members.findMany({
    where: and(
      eq(members.emailLookup, emailLookup),
      eq(members.emailVerified, true),
      eq(members.tosVersion, TOS_VERSION),
    ),
  });

  return {
    memberRows,
    memberIds: memberRows.map((m) => m.id),
    projectIds: [...new Set(memberRows.map((m) => m.projectId))],
    memberByProjectId: new Map(memberRows.map((m) => [m.projectId, m])),
  };
}

function serializeSPTask(
  item: ItemRow,
  list: ListRow,
  project: Pick<ProjectRow, 'id' | 'name' | 'slug'>,
  origin: string,
): SPTask {
  return {
    id: item.id,
    title: item.text,
    done: item.checked,
    projectId: project.id,
    projectName: project.name,
    projectSlug: project.slug,
    listId: list.id,
    url: itemUrl(origin, project.slug, item.id),
    scheduledAt: item.remindAt?.toISOString() ?? null,
    isRecurring: item.repeat !== null,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

function isAssignedToScopedMember(item: ItemRow, scope: IntegrationScope): boolean {
  return item.assignedTo === scope.memberByProjectId.get(item.projectId)?.id;
}

const appOrigin = (): string => process.env.APP_URL ?? 'http://localhost:5173';

// Hydrate a set of item rows into SPTask DTOs with one batched lists + projects
// fetch (shared by GET /tasks and GET /claimable-tasks).
async function toSPTasks(itemRows: ItemRow[]): Promise<SPTask[]> {
  if (itemRows.length === 0) return [];
  const listIds = [...new Set(itemRows.map((i) => i.listId))];
  const projectIds = [...new Set(itemRows.map((i) => i.projectId))];
  const [listRows, projectRows] = await Promise.all([
    db.query.lists.findMany({ where: inArray(lists.id, listIds) }),
    db.query.projects.findMany({ where: inArray(projects.id, projectIds) }),
  ]);
  const listMap = new Map(listRows.map((l) => [l.id, l]));
  const projMap = new Map(projectRows.map((p) => [p.id, p]));
  const origin = appOrigin();

  const tasks: SPTask[] = [];
  for (const item of itemRows) {
    const list = listMap.get(item.listId);
    const proj = projMap.get(item.projectId);
    if (!list || !proj) continue;
    tasks.push(serializeSPTask(item, list, proj, origin));
  }
  return tasks;
}

// Safety bound on the claim-pool feed. SP scopes the call to one Space, so this
// is a backstop, not a paging contract; raise it (or add a cursor) if a single
// Space ever holds more open unclaimed items than this.
const CLAIMABLE_TASKS_LIMIT = 200;

// Per-email cap on Space creation via a PAT. Keyed on the email blind index
// (not the token id) so re-minting a token can't reset the quota.
const CREATE_SPACE_LIMIT = 10;
const CREATE_SPACE_WINDOW_MS = 60 * 60 * 1000;

// Durable lifetime backstop on Space creation per email (issue #24). The
// in-memory limiter above caps *burst* but resets on restart and is
// per-instance; this DB count is the only bound that survives a restart loop
// or a leaked PAT hammering create-space — create-space has no second factor
// (unlike POST /api/projects). Creator member rows only disappear when the
// creator deletes the whole Space (DELETE /auth/space, which needs a creator
// session — a PAT alone can't trigger it), so for the leaked-PAT threat the
// count is effectively monotonic per email. Generous on purpose: clear of any
// legitimate multi-Space user, low enough to bound abuse to finite rows.
export const CREATE_SPACE_LIFETIME_LIMIT = 100;

// Per-email burst cap on task creation via a PAT. Generous on purpose: task
// entry is legitimately bursty — a user adding (or pasting a list of) tasks in
// SP fans out to one POST each — so this must clear real usage while still
// turning an unbounded leaked-PAT / runaway-loop into a bounded one. Burst-only,
// with no durable lifetime cap like create-space: unlike Spaces, a high lifetime
// task count is normal, so only the *rate* is abuse-worthy. Keyed on the email
// blind index (the PAT acts across every Space that email belongs to).
export const CREATE_TASK_LIMIT = 100;
const CREATE_TASK_WINDOW_MS = 60 * 1000;

// GET /api/integration/me - Verify token and get user info
integrationRoutes.get('/me', async (c) => {
  const email = c.get('apiTokenEmail');
  const emailLookup = c.get('apiTokenEmailLookup');

  const scope = await loadIntegrationScope(emailLookup);
  if (scope.memberRows.length === 0) {
    return c.json({ email, projects: [] });
  }

  // Only fetch projects this user is a member of
  const projectRows = await db.query.projects.findMany({
    where: inArray(projects.id, scope.projectIds),
  });

  const projectMap = new Map(projectRows.map((p) => [p.id, p]));

  const projectList = scope.memberRows
    .map((m) => {
      const p = projectMap.get(m.projectId);
      if (!p) return null;
      return {
        id: p.id,
        name: p.name,
        slug: p.slug,
        memberDisplayName: m.displayName,
        role: m.role,
      };
    })
    .filter(Boolean);

  return c.json({ email, projects: projectList });
});

// GET /api/integration/tasks - List all assigned tasks across projects.
// Optional ?updatedSince=<ISO> returns only tasks changed since that instant
// (high-water-mark polling); items.updated_at is bumped by a DB trigger. With
// it, the response adds `removedTaskIds` (tasks in the caller's Spaces changed
// since then that are no longer theirs: deleted, released or handed on; it can
// name tasks the caller never held, so clients ignore ids they don't know) and
// `cursor`, the newest change in either list, to send as the next updatedSince.
integrationRoutes.get('/tasks', async (c) => {
  const emailLookup = c.get('apiTokenEmailLookup');

  const updatedSinceRaw = c.req.query('updatedSince');
  let updatedSince: Date | undefined;
  if (updatedSinceRaw !== undefined) {
    const parsed = new Date(updatedSinceRaw);
    if (Number.isNaN(parsed.getTime())) {
      return c.json({ error: 'Invalid updatedSince timestamp' }, 422);
    }
    updatedSince = parsed;
  }

  const scope = await loadIntegrationScope(emailLookup);
  if (scope.memberRows.length === 0) {
    return c.json(
      updatedSince
        ? { tasks: [], removedTaskIds: [], cursor: updatedSince.toISOString() }
        : { tasks: [] },
    );
  }

  // A delta reads every change in the caller's Spaces in one snapshot and
  // splits it below, so a task released mid-poll lands in exactly one list. It
  // compares at the API's millisecond precision: updated_at holds microseconds,
  // so the newest row would otherwise be re-sent on every poll.
  const rows = await db.query.items.findMany({
    where: updatedSince
      ? and(
          inArray(items.projectId, scope.projectIds),
          sql`date_trunc('milliseconds', ${items.updatedAt}) > ${updatedSince.toISOString()}::timestamptz`,
        )
      : and(
          inArray(items.projectId, scope.projectIds),
          inArray(items.assignedTo, scope.memberIds),
          isNull(items.deletedAt),
        ),
  });
  const isMine = (item: ItemRow) => !item.deletedAt && isAssignedToScopedMember(item, scope);
  const tasks = await toSPTasks(rows.filter(isMine));
  if (!updatedSince) return c.json({ tasks });

  // JS Dates hold milliseconds, matching the truncated comparison above.
  const cursor = rows.reduce(
    (max, r) => Math.max(max, r.updatedAt.getTime()),
    updatedSince.getTime(),
  );
  return c.json({
    tasks,
    removedTaskIds: rows.filter((item) => !isMine(item)).map((item) => item.id),
    cursor: new Date(cursor).toISOString(),
  });
});

// POST /api/integration/tasks - Create a task in a bound Space. Symmetric with
// the SP → Plainspace auto-import: a task added to a Plainspace-backed project
// in Super Productivity lands on the Space's primary (hero) list so
// collaborators see it. `spaceId` (id OR slug) is intersected with the caller's
// membership — a foreign or unknown Space is 404 (never a leak). The task is
// authored as the caller's own member for that Space (createdBy), mirroring the
// in-app POST /items but PAT-authed instead of member-token-authed. An optional
// `Idempotency-Key` header makes a retry replay the first 201 (lib/idempotency).
integrationRoutes.post('/tasks', (c) => idempotent(c, c.get('apiTokenId'), () => createTask(c)));

async function createTask(c: Context<{ Variables: ApiTokenContext }>, teamSpaceId?: string) {
  const emailLookup = c.get('apiTokenEmailLookup');

  // Burst-limit before any work (matches POST /spaces): a leaked PAT or runaway
  // loop can't hammer create-task, and malformed bodies still count against it.
  if (
    !checkRateLimit(
      `create-task:${emailLookup.toString('hex')}`,
      CREATE_TASK_LIMIT,
      CREATE_TASK_WINDOW_MS,
    )
  ) {
    return c.json({ error: 'Too many tasks created, please try again shortly' }, 429);
  }

  const body = await readJson(c);
  if (body === null) {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }
  const parsed =
    teamSpaceId === undefined
      ? CreateTaskViaTokenSchema.safeParse(body)
      : TeamTaskTitleViaTokenSchema.transform(({ title }) => ({
          spaceId: teamSpaceId,
          title,
          scheduledAt: null,
        })).safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 422);
  }

  const { spaceId, scheduledAt } = parsed.data;
  const scope = await loadIntegrationScope(emailLookup);
  const project = await findSpaceInScope(spaceId, scope);
  const member = project && scope.memberByProjectId.get(project.id);
  if (!project || !member) {
    return c.json({ error: 'Space not found' }, 404);
  }

  // The primary (hero) list — panel_id IS NULL — is always present
  // (seedProjectDefaults seeds it on Space creation); the guard is for the
  // impossible-missing case only.
  const list = await db.query.lists.findFirst({
    where: and(eq(lists.projectId, project.id), isNull(lists.panelId)),
  });
  if (!list) {
    return c.json({ error: 'Space not found' }, 404);
  }

  const result = await db.transaction(async (tx) => {
    if (!(await hasItemCapacity(tx, project.id))) {
      return { capExceeded: true as const };
    }
    const [{ maxPos }] = await tx
      .select({ maxPos: max(items.position) })
      .from(items)
      .where(and(eq(items.listId, list.id), isNull(items.deletedAt)));
    const position = (maxPos ?? 0) + POSITION_GAP;

    // Personal tasks are self-assigned so SP's personal poll can find them.
    // Team tasks start unassigned and are available to claim.
    const [item] = await tx
      .insert(items)
      .values({
        listId: list.id,
        projectId: project.id,
        text: parsed.data.title,
        remindAt: scheduledAt ? new Date(scheduledAt) : null,
        position,
        assignedTo: teamSpaceId === undefined ? member.id : null,
        createdBy: member.id,
      })
      .returning();

    const activityEntry = await recordActivity(tx, {
      projectId: project.id,
      memberId: member.id,
      action: 'item.created',
      targetType: 'item',
      targetId: item.id,
      meta: { text: item.text, source: 'sp' },
    });
    return { item, activityEntry };
  });

  if ('capExceeded' in result) {
    return c.json({ error: ITEM_CAPACITY_ERROR }, 422);
  }
  const { item, activityEntry } = result;

  const serialized = serializeItem(item);
  void sseManager.broadcast(project.id, 'item.created', { item: serialized, memberId: member.id });
  void sseManager.broadcast(project.id, 'activity', { entry: activityEntry });

  return c.json({ task: serializeSPTask(item, list, project, appOrigin()) }, 201);
}

// GET /api/integration/tasks/:taskId - Get single task
integrationRoutes.get('/tasks/:taskId', async (c) => {
  const emailLookup = c.get('apiTokenEmailLookup');
  const taskId = c.req.param('taskId');
  if (!isUuid(taskId)) {
    return c.json({ error: 'Task not found' }, 404);
  }

  const scope = await loadIntegrationScope(emailLookup);
  if (scope.memberRows.length === 0) {
    return c.json({ error: 'Task not found' }, 404);
  }

  const item = await db.query.items.findFirst({
    where: and(
      eq(items.id, taskId),
      inArray(items.projectId, scope.projectIds),
      inArray(items.assignedTo, scope.memberIds),
      isNull(items.deletedAt),
    ),
  });

  if (!item || !isAssignedToScopedMember(item, scope)) {
    return c.json({ error: 'Task not found' }, 404);
  }

  const list = await db.query.lists.findFirst({ where: eq(lists.id, item.listId) });
  const proj = await db.query.projects.findFirst({ where: eq(projects.id, item.projectId) });

  if (!list || !proj) {
    return c.json({ error: 'Task not found' }, 404);
  }

  return c.json({ task: serializeSPTask(item, list, proj, appOrigin()) });
});

// PATCH /api/integration/tasks/:taskId - Update done / title / scheduledAt, or
// hand the task to another member of its Space (assigneeId; null releases it).
integrationRoutes.patch('/tasks/:taskId', async (c) => {
  const emailLookup = c.get('apiTokenEmailLookup');
  const taskId = c.req.param('taskId');
  if (!isUuid(taskId)) {
    return c.json({ error: 'Task not found' }, 404);
  }
  if (writeThrottled(c)) {
    return c.json({ error: 'Too many requests, slow down a moment' }, 429);
  }

  const body = await readJson(c);
  if (body === null) {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }
  const parsed = UpdateTaskViaTokenSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 422);
  }
  const { done, title, scheduledAt, assigneeId } = parsed.data;

  const scope = await loadIntegrationScope(emailLookup);
  if (scope.memberRows.length === 0) {
    return c.json({ error: 'Task not found' }, 404);
  }

  const result = await db.transaction(async (tx) => {
    // Recurrence transitions must derive from the latest schedule, including
    // any team reschedule that was already waiting to update this row.
    const [task] = await tx
      .select({ item: items, list: lists, proj: projects })
      .from(items)
      .innerJoin(lists, eq(lists.id, items.listId))
      .innerJoin(projects, eq(projects.id, items.projectId))
      .where(
        and(
          eq(items.id, taskId),
          inArray(items.projectId, scope.projectIds),
          inArray(items.assignedTo, scope.memberIds),
          isNull(items.deletedAt),
        ),
      )
      .for('no key update', { of: items });
    const member = task && scope.memberByProjectId.get(task.item.projectId);
    if (!member || task.item.assignedTo !== member.id) {
      return { error: 'Task not found', status: 404 } as const;
    }
    const { item, list, proj } = task;

    // The new assignee must be a member of the task's Space (as in-app).
    if (assigneeId) {
      const assignee = await tx.query.members.findFirst({
        where: and(eq(members.id, assigneeId), eq(members.projectId, item.projectId)),
        columns: { id: true },
      });
      if (!assignee) {
        return { error: 'Member not found', status: 404 } as const;
      }
    }

    // Field handling mirrors the in-app PATCH (routes/items.ts).
    const updates: Partial<typeof items.$inferInsert> = {};
    if (title !== undefined) updates.text = title;
    if (assigneeId !== undefined) updates.assignedTo = assigneeId;
    if (scheduledAt !== undefined) {
      const schedule = scheduleUpdates(item, scheduledAt);
      if (!schedule) return { error: 'repeat_requires_remind_at', status: 409 } as const;
      Object.assign(updates, schedule);
    }
    if (done !== undefined) {
      updates.checked = done;
      updates.checkedBy = done ? member.id : null;
      // Keep columnId in lockstep with checked, exactly like the in-app PATCH:
      // checking moves to 'done', unchecking a done item falls back to 'todo'.
      updates.columnId = done ? 'done' : item.columnId === 'done' ? 'todo' : item.columnId;
      // Same recurring-completion transition the in-app PATCH applies: advance
      // remind_at to the next occurrence on complete (roll back on un-complete)
      // and free notified_at, so a recurring task completed from SP isn't
      // reopened by the day-start sweep. Skipped when this PATCH re-schedules.
      if (scheduledAt === undefined || isSameSchedule(item, scheduledAt)) {
        Object.assign(updates, recurrenceUpdateOnCheck(item, done, new Date()));
      }
    }
    const [updated] = await tx.update(items).set(updates).where(eq(items.id, taskId)).returning();

    // Same actions as the in-app PATCH: a completion flip wins, then a
    // reassignment, else a rename is 'item.updated'; a reschedule alone
    // records nothing (as in-app).
    const entry =
      done !== undefined
        ? {
            action: done ? ('item.checked' as const) : ('item.unchecked' as const),
            meta: { text: item.text },
          }
        : assigneeId !== undefined
          ? { action: 'item.assigned' as const, meta: { text: item.text, assignedTo: assigneeId } }
          : title !== undefined
            ? { action: 'item.updated' as const, meta: { text: title } }
            : null;
    const activityEntry = entry
      ? await recordActivity(tx, {
          projectId: item.projectId,
          memberId: member.id,
          action: entry.action,
          targetType: 'item',
          targetId: taskId,
          meta: { ...entry.meta, source: 'sp' },
        })
      : null;

    // Queue the "assigned to you" push for the new assignee, as in-app.
    if (assigneeId && assigneeId !== member.id) {
      await queueAssignmentNotification(tx, taskId, assigneeId);
    }
    return { updated, activityEntry, list, proj, member };
  });
  if ('error' in result) {
    return c.json({ error: result.error }, result.status);
  }

  const { updated, activityEntry, list, proj, member } = result;

  const serialized = serializeItem(updated);
  void sseManager.broadcast(updated.projectId, 'item.updated', {
    item: serialized,
    memberId: member.id,
  });
  if (activityEntry) {
    void sseManager.broadcast(updated.projectId, 'activity', { entry: activityEntry });
  }

  return c.json({ task: serializeSPTask(updated, list, proj, appOrigin()) });
});

// DELETE /api/integration/tasks/:taskId - Delete a task assigned to me for
// everyone in its Space (soft delete, same as the in-app delete). Super
// Productivity calls this when its linked task is deleted; without it the next
// poll re-imports the still-assigned task. Scoped like the PATCH, and the delete
// itself re-checks the assignment, so a concurrent claim or reassign wins (404).
integrationRoutes.delete('/tasks/:taskId', async (c) => {
  const emailLookup = c.get('apiTokenEmailLookup');
  const taskId = c.req.param('taskId');
  if (!isUuid(taskId)) {
    return c.json({ error: 'Task not found' }, 404);
  }
  if (writeThrottled(c)) {
    return c.json({ error: 'Too many requests, slow down a moment' }, 429);
  }

  const scope = await loadIntegrationScope(emailLookup);
  if (scope.memberRows.length === 0) {
    return c.json({ error: 'Task not found' }, 404);
  }

  const item = await db.query.items.findFirst({
    where: and(
      eq(items.id, taskId),
      inArray(items.projectId, scope.projectIds),
      inArray(items.assignedTo, scope.memberIds),
      isNull(items.deletedAt),
    ),
  });
  const member = item && scope.memberByProjectId.get(item.projectId);
  if (!item || !member || !isAssignedToScopedMember(item, scope)) {
    return c.json({ error: 'Task not found' }, 404);
  }

  const activityEntry = await db.transaction((tx) =>
    softDeleteItem(tx, {
      projectId: item.projectId,
      itemId: taskId,
      memberId: member.id,
      assignedTo: member.id,
    }),
  );
  if (!activityEntry) {
    return c.json({ error: 'Task not found' }, 404);
  }

  void sseManager.broadcast(item.projectId, 'item.deleted', {
    itemId: taskId,
    memberId: member.id,
  });
  void sseManager.broadcast(item.projectId, 'activity', { entry: activityEntry });
  return c.body(null, 204);
});

async function findSpaceInScope(spaceId: string, scope: IntegrationScope) {
  if (scope.projectIds.length === 0) return undefined;
  const spaces = await db.query.projects.findMany({
    where: inArray(projects.id, scope.projectIds),
    columns: { id: true, name: true, slug: true },
  });
  return spaces.find((p) => p.id === spaceId || p.slug === spaceId);
}

// GET /api/integration/spaces/:spaceId/members - Who a task in this Space can be
// handed to: every member but the caller. `spaceId` is the id OR slug (as in
// POST /tasks); a Space the caller is not a member of is 404.
integrationRoutes.get('/spaces/:spaceId/members', async (c) => {
  const scope = await loadIntegrationScope(c.get('apiTokenEmailLookup'));
  const project = await findSpaceInScope(c.req.param('spaceId'), scope);
  const me = project && scope.memberByProjectId.get(project.id);
  if (!project || !me) {
    return c.json({ error: 'Space not found' }, 404);
  }
  const rows = await db.query.members.findMany({
    where: and(eq(members.projectId, project.id), ne(members.id, me.id)),
    columns: { id: true, displayName: true },
    orderBy: asc(members.joinedAt),
  });
  return c.json({ members: rows });
});

// GET /api/integration/spaces/:spaceId/team-tasks - Open primary-list tasks and
// the caller's undeleted assignments, from one snapshot of this Space.
integrationRoutes.get('/spaces/:spaceId/team-tasks', async (c) => {
  const scope = await loadIntegrationScope(c.get('apiTokenEmailLookup'));
  const project = await findSpaceInScope(c.req.param('spaceId'), scope);
  const me = project && scope.memberByProjectId.get(project.id);
  if (!project || !me) {
    return c.json({ error: 'Space not found' }, 404);
  }

  const openPrimaryTask = and(
    eq(items.checked, false),
    isNotNull(lists.id),
    isNull(lists.panelId),
    or(isNull(items.assignedTo), isNotNull(members.id)),
  );
  const rows = await db
    .select({
      id: items.id,
      title: items.text,
      repeat: items.repeat,
      remindAt: items.remindAt,
      assignee: { id: members.id, displayName: members.displayName, color: members.color },
      isOpenPrimaryTask: sql<boolean>`${openPrimaryTask}`,
    })
    .from(items)
    .leftJoin(lists, and(eq(lists.id, items.listId), eq(lists.projectId, project.id)))
    .leftJoin(members, and(eq(members.id, items.assignedTo), eq(members.projectId, project.id)))
    .where(
      and(
        eq(items.projectId, project.id),
        isNull(items.deletedAt),
        or(openPrimaryTask, eq(items.assignedTo, me.id)),
      ),
    )
    .orderBy(asc(items.position), asc(items.id));

  const origin = appOrigin();
  return c.json({
    canEditTeamTasks: true,
    canAssignUnclaimedTasks: true,
    canScheduleTeamTasks: true,
    tasks: rows
      .filter((row) => row.isOpenPrimaryTask)
      .map(({ id, title, repeat, remindAt, assignee }) => ({
        id,
        title,
        scheduledAt: remindAt?.toISOString() ?? null,
        isRecurring: repeat !== null,
        url: itemUrl(origin, project.slug, id),
        assignee,
      })),
    assignedTaskIds: rows.filter((row) => row.assignee?.id === me.id).map((row) => row.id),
  });
});

integrationRoutes.post('/spaces/:spaceId/team-tasks', (c) =>
  idempotent(c, c.get('apiTokenId'), () => createTask(c, c.req.param('spaceId'))),
);

integrationRoutes.patch('/spaces/:spaceId/team-tasks/:taskId', async (c) => {
  const taskId = c.req.param('taskId');
  if (!isUuid(taskId)) {
    return c.json({ error: 'Task not found' }, 404);
  }

  const scope = await loadIntegrationScope(c.get('apiTokenEmailLookup'));
  const project = await findSpaceInScope(c.req.param('spaceId'), scope);
  const member = project && scope.memberByProjectId.get(project.id);
  if (!project || !member) {
    return c.json({ error: 'Space not found' }, 404);
  }
  if (!checkRateLimit(`item-update:${member.id}`, 240, 60_000)) {
    return c.json({ error: 'Too many item updates, slow down a moment' }, 429);
  }

  const body = await readJson(c);
  if (body === null) {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }
  const parsed = UpdateTeamTaskViaTokenSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 422);
  }
  const patch = parsed.data;
  const assigneeId = 'assigneeId' in patch ? patch.assigneeId : undefined;

  const list = await db.query.lists.findFirst({
    where: and(eq(lists.projectId, project.id), isNull(lists.panelId)),
  });
  if (!list) {
    return c.json({ error: 'Task not found' }, 404);
  }

  const result = await db.transaction(async (tx) => {
    const spaceMemberIds = tx
      .select({ id: members.id })
      .from(members)
      .where(eq(members.projectId, project.id));
    if (assigneeId) {
      const [recipient] = await tx
        .select({ id: members.id })
        .from(members)
        .where(and(eq(members.projectId, project.id), eq(members.id, assigneeId)))
        .for('key share');
      if (!recipient) return { error: 'Member not found', status: 404 } as const;
    }
    const [existing] = await tx
      .select()
      .from(items)
      .where(
        and(
          eq(items.id, taskId),
          eq(items.projectId, project.id),
          eq(items.listId, list.id),
          eq(items.checked, false),
          isNull(items.deletedAt),
          or(isNull(items.assignedTo), inArray(items.assignedTo, spaceMemberIds)),
        ),
      )
      .for('no key update');
    if (!existing) return { error: 'Task not found', status: 404 } as const;
    if (assigneeId && existing.assignedTo) {
      return { error: 'Task already claimed', status: 409 } as const;
    }
    const updates =
      'scheduledAt' in patch
        ? scheduleUpdates(existing, patch.scheduledAt)
        : 'title' in patch
          ? { text: patch.title }
          : { assignedTo: patch.assigneeId };
    if (!updates) return { error: 'repeat_requires_remind_at', status: 409 } as const;
    const [item] = await tx.update(items).set(updates).where(eq(items.id, taskId)).returning();
    if ('scheduledAt' in patch) return { item, activityEntry: null };
    const activityEntry = await recordActivity(tx, {
      projectId: project.id,
      memberId: member.id,
      action: assigneeId ? 'item.assigned' : 'item.updated',
      targetType: 'item',
      targetId: taskId,
      meta: { text: item.text, source: 'sp', ...(assigneeId && { assignedTo: assigneeId }) },
    });
    if (assigneeId && assigneeId !== member.id) {
      await queueAssignmentNotification(tx, taskId, assigneeId);
    }
    return { item, activityEntry };
  });
  if ('error' in result) {
    return c.json({ error: result.error }, result.status);
  }

  const { item, activityEntry } = result;
  void sseManager.broadcast(project.id, 'item.updated', {
    item: serializeItem(item),
    memberId: member.id,
  });
  if (activityEntry) {
    void sseManager.broadcast(project.id, 'activity', { entry: activityEntry });
  }
  return c.json({ task: serializeSPTask(item, list, project, appOrigin()) });
});

// GET /api/integration/claimable-tasks - The claim pool: unassigned, not-done,
// not-deleted items in the caller's projects. Optional ?projectId= is the bound
// Space; it is intersected with the caller's scope (never replaces it) so a
// forged id can't probe a foreign Space. Membership-based visibility — a
// private Space's members still see its unclaimed items (sharingMode gates
// joining, not member visibility).
integrationRoutes.get('/claimable-tasks', async (c) => {
  const emailLookup = c.get('apiTokenEmailLookup');

  const scope = await loadIntegrationScope(emailLookup);
  if (scope.memberRows.length === 0) {
    return c.json({ tasks: [] });
  }

  // Intersect (never replace) the requested Space with the caller's scope, so
  // a forged ?projectId can't probe a foreign Space. Accepts an id OR slug, like
  // every other Space-addressed endpoint (SP may store either).
  const projectIdParam = c.req.query('projectId');
  let projectIds = scope.projectIds;
  if (projectIdParam !== undefined) {
    const space = await findSpaceInScope(projectIdParam, scope);
    projectIds = space ? [space.id] : [];
  }
  if (projectIds.length === 0) {
    return c.json({ tasks: [] });
  }

  // The claim pool is the primary (hero) list only. Checklist-panel items are
  // real `items` rows too, but a checklist is a private tick-list, not shared
  // assignable work, so its items must not surface here. Restrict to items whose
  // backing list has no panel (panel_id IS NULL) -- filtering in SQL (not after
  // the LIMIT) so the pool can't be silently under-filled by checklist rows.
  const primaryListIds = db
    .select({ id: lists.id })
    .from(lists)
    .where(and(inArray(lists.projectId, projectIds), isNull(lists.panelId)));

  const claimable = await db.query.items.findMany({
    where: and(
      inArray(items.projectId, projectIds),
      inArray(items.listId, primaryListIds),
      isNull(items.assignedTo),
      eq(items.checked, false),
      isNull(items.deletedAt),
    ),
    orderBy: desc(items.createdAt),
    limit: CLAIMABLE_TASKS_LIMIT,
  });

  return c.json({ tasks: await toSPTasks(claimable) });
});

// POST /api/integration/tasks/:taskId/claim - Self-assign an unassigned task.
// The assignee is always the caller's own member for that project (never a
// request input), so a PAT can never assign to a third party. Idempotent: a
// task already assigned to the caller returns 200; only a task held by another
// member returns 409.
integrationRoutes.post('/tasks/:taskId/claim', async (c) => {
  const emailLookup = c.get('apiTokenEmailLookup');
  const taskId = c.req.param('taskId');
  if (!isUuid(taskId)) {
    return c.json({ error: 'Task not found' }, 404);
  }
  if (writeThrottled(c)) {
    return c.json({ error: 'Too many requests, slow down a moment' }, 429);
  }

  const scope = await loadIntegrationScope(emailLookup);
  if (scope.memberRows.length === 0) {
    return c.json({ error: 'Task not found' }, 404);
  }

  const item = await db.query.items.findFirst({
    where: and(
      eq(items.id, taskId),
      inArray(items.projectId, scope.projectIds),
      isNull(items.deletedAt),
    ),
  });
  if (!item) {
    return c.json({ error: 'Task not found' }, 404);
  }

  const member = scope.memberByProjectId.get(item.projectId);
  if (!member) {
    return c.json({ error: 'Task not found' }, 404);
  }

  const [list, proj] = await Promise.all([
    db.query.lists.findFirst({ where: eq(lists.id, item.listId) }),
    db.query.projects.findFirst({ where: eq(projects.id, item.projectId) }),
  ]);
  // A checklist-panel item (backing list has a panel) is never claimable -- it
  // isn't in the pool, so it isn't claimable by id either. 404 (not 4xx-leak)
  // so the response is indistinguishable from a non-existent task.
  if (!list || !proj || list.panelId !== null) {
    return c.json({ error: 'Task not found' }, 404);
  }

  // Already mine → idempotent success without a write (the common SP re-import /
  // retry case). The conditional update below also handles a concurrent claim
  // that lands between this read and the update.
  if (item.assignedTo === member.id) {
    return c.json({ task: serializeSPTask(item, list, proj, appOrigin()) });
  }
  // A finished task isn't in the pool either, so it isn't claimable by id.
  if (item.checked) {
    return c.json({ error: 'Task not found' }, 404);
  }

  // Atomic claim: only succeeds if still unassigned, so two concurrent claims
  // resolve to exactly one winner (same conditional-update pattern as the
  // verification-code claim in routes/projects.ts). No assignmentNotifications
  // row is enqueued: claiming is a self-assignment, which routes/items.ts
  // deliberately skips (the `assignee !== member.id` guard) — pinging yourself
  // about a task you just claimed is noise. Side effects are exactly the
  // item.assigned activity + SSE below.
  const result = await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(items)
      .set({ assignedTo: member.id })
      .where(
        and(
          eq(items.id, taskId),
          eq(items.projectId, item.projectId),
          isNull(items.assignedTo),
          eq(items.checked, false),
          isNull(items.deletedAt),
        ),
      )
      .returning();
    if (!claimed) {
      return null;
    }

    const activityEntry = await recordActivity(tx, {
      projectId: item.projectId,
      memberId: member.id,
      action: 'item.assigned',
      targetType: 'item',
      targetId: taskId,
      meta: { text: item.text, assignedTo: member.id, source: 'sp' },
    });
    return { claimed, activityEntry };
  });
  if (!result) {
    // Didn't claim. Re-read to distinguish a concurrent claim by *this* member
    // (idempotent 200) from one held by another member (409); a concurrent
    // check-off or delete makes the task gone (404), as before the race.
    const current = await db.query.items.findFirst({
      where: and(eq(items.id, taskId), isNull(items.deletedAt)),
    });
    if (current?.assignedTo === member.id) {
      return c.json({ task: serializeSPTask(current, list, proj, appOrigin()) });
    }
    if (!current?.assignedTo || current.checked) {
      return c.json({ error: 'Task not found' }, 404);
    }
    return c.json({ error: 'Task already claimed' }, 409);
  }

  void sseManager.broadcast(item.projectId, 'item.updated', {
    item: serializeItem(result.claimed),
    memberId: member.id,
  });
  void sseManager.broadcast(item.projectId, 'activity', { entry: result.activityEntry });

  return c.json({ task: serializeSPTask(result.claimed, list, proj, appOrigin()) });
});

// POST /api/integration/spaces - Create a new Space owned by the PAT's email.
// No email-verification code: a valid PAT already proves email ownership (it is
// only minted from inside a Space by an email-verified member), so this is the
// same trust as the proofToken shortcut in POST /api/projects. The new member
// shares the PAT's emailLookup, so the same PAT can immediately act in the new
// Space — no session token is returned.
integrationRoutes.post('/spaces', async (c) => {
  const email = c.get('apiTokenEmail');
  const emailLookup = c.get('apiTokenEmailLookup');

  // Fast path: in-memory per-email burst limit (lib/rate-limit). Resets on
  // restart and is per-instance; the durable per-email lifetime backstop below
  // (inside the insert transaction) is what survives a restart loop.
  if (
    !checkRateLimit(
      `create-space:${emailLookup.toString('hex')}`,
      CREATE_SPACE_LIMIT,
      CREATE_SPACE_WINDOW_MS,
    )
  ) {
    return c.json({ error: 'Too many Spaces created, please try again later' }, 429);
  }

  const body = await readJson(c);
  if (body === null) {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }
  const parsed = CreateSpaceViaTokenSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 422);
  }

  // Consent-record integrity: the new creator member is stamped with the
  // CURRENT TOS_VERSION/now below, so only a caller who has actually accepted
  // the current terms may create a Space. loadIntegrationScope filters on
  // tosVersion === TOS_VERSION (as every other integration route does); an empty
  // scope means this PAT predates a ToS bump — send them back to re-accept
  // in-app rather than fabricating an acceptance they never gave.
  const scope = await loadIntegrationScope(emailLookup);
  if (scope.memberRows.length === 0) {
    // Same shape as middleware/auth.ts (see ErrorResponse.terms in shared
    // types): 428 + terms, so API consumers reuse their existing re-accept
    // flow. The stale member row supplies acceptedVersion/acceptedAt.
    const stale = await db.query.members.findFirst({
      where: and(eq(members.emailLookup, emailLookup), eq(members.emailVerified, true)),
      orderBy: desc(members.tosAcceptedAt),
    });
    return c.json(
      {
        error: 'Please re-accept the updated terms in the app before creating a Space',
        code: 'TERMS_ACCEPTANCE_REQUIRED',
        terms: {
          currentVersion: TOS_VERSION,
          acceptedVersion: stale?.tosVersion ?? null,
          acceptedAt: stale?.tosAcceptedAt?.toISOString() ?? null,
          acceptanceRequired: true,
        },
      },
      428,
    );
  }

  const memberEmail = normalizeEmail(email);
  // displayName defaults to the email local-part (clamped); never empty.
  const displayName =
    (parsed.data.displayName ?? memberEmail.split('@')[0]).slice(0, MAX_DISPLAY_NAME_LENGTH) ||
    'Member';
  const slug = nanoid(SLUG_LENGTH);

  const result = await db.transaction(async (tx) => {
    // Durable backstop: count existing Spaces this email created and refuse
    // past the lifetime ceiling. Read inside the txn so it sees a consistent
    // snapshot; not strictly serialized under READ COMMITTED, but the burst
    // limiter above bounds any overshoot. Cheap: idx_members_email_lookup.
    const [{ n }] = await tx
      .select({ n: count() })
      .from(members)
      .where(and(eq(members.emailLookup, emailLookup), eq(members.isCreator, true)));
    if (n >= CREATE_SPACE_LIFETIME_LIMIT) return null;

    const [project] = await tx
      .insert(projects)
      .values({ slug, name: parsed.data.name, purpose: parsed.data.purpose })
      .returning();

    const [member] = await tx
      .insert(members)
      .values({
        projectId: project.id,
        // No member_tokens session row: SP acts via its PAT (api_tokens), never
        // a member bearer token, so this creator member needs no session.
        displayName,
        ...encryptedEmailFields(memberEmail),
        emailVerified: true,
        color: MEMBER_COLORS[0],
        avatarIndex: 0,
        isCreator: true,
        role: 'admin',
        tosVersion: TOS_VERSION,
        tosAcceptedAt: new Date(),
      })
      .returning();

    await seedProjectDefaults(tx, { projectId: project.id, memberId: member.id });
    return { project, member };
  });

  if (!result) {
    return c.json({ error: 'Space creation limit reached for this account' }, 429);
  }
  const { project, member } = result;

  return c.json(
    {
      project: serializeProject(project),
      url: projectUrl(appOrigin(), project.slug),
      memberId: member.id,
    },
    201,
  );
});
