import { describe, expect, it } from 'vitest';
import {
  CreatePanelSchema,
  CreateProjectSchema,
  DsaNoticeSchema,
  MAX_ITEM_POSITION,
  MAX_POLL_OPTIONS,
  MAX_PROJECT_NAME_LENGTH,
  MAX_TIMESLOT_SLOTS,
  PushSubscriptionSchema,
  RepeatRuleInputSchema,
  ReorderItemsSchema,
  UpdateItemSchema,
  UpdateProjectSettingsSchema,
  UpdateTaskViaTokenSchema,
  UpdateTeamTaskViaTokenSchema,
} from '@plainspace/shared';

// The zod schemas in @plainspace/shared are the server's request contract; the
// web vitest is the only runner that sees the shared package, so they live here.
const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) =>
  schema.safeParse(v).success;

const UUID = '6f1c2a0e-8b3d-4c5e-9f7a-1b2c3d4e5f60';
const UUID2 = '7f1c2a0e-8b3d-4c5e-9f7a-1b2c3d4e5f60';

describe('CreateProjectSchema', () => {
  const base = { name: 'Space', displayName: 'Ann', email: 'a@example.com' };

  it('trims, defaults purpose, and enforces the name bounds', () => {
    expect(CreateProjectSchema.parse({ ...base, name: '  Space  ' })).toMatchObject({
      name: 'Space',
      purpose: '',
    });
    expect(ok(CreateProjectSchema, { ...base, name: '   ' })).toBe(false);
    expect(ok(CreateProjectSchema, { ...base, name: 'x'.repeat(MAX_PROJECT_NAME_LENGTH) })).toBe(
      true,
    );
    expect(
      ok(CreateProjectSchema, { ...base, name: 'x'.repeat(MAX_PROJECT_NAME_LENGTH + 1) }),
    ).toBe(false);
  });

  it('requires a valid email and a 6-digit code when a code is sent', () => {
    expect(ok(CreateProjectSchema, { ...base, email: 'nope' })).toBe(false);
    expect(ok(CreateProjectSchema, { ...base, code: '123456' })).toBe(true);
    expect(ok(CreateProjectSchema, { ...base, code: '12345' })).toBe(false);
    expect(ok(CreateProjectSchema, { ...base, code: '12345a' })).toBe(false);
  });
});

describe('UpdateProjectSettingsSchema', () => {
  it('accepts an empty patch but rejects unknown keys and bad enums', () => {
    expect(ok(UpdateProjectSettingsSchema, {})).toBe(true);
    expect(ok(UpdateProjectSettingsSchema, { slug: 'x' })).toBe(false);
    expect(ok(UpdateProjectSettingsSchema, { sharingMode: 'public' })).toBe(false);
  });
});

describe('UpdateItemSchema', () => {
  it('rejects an empty patch', () => {
    expect(ok(UpdateItemSchema, {})).toBe(false);
    expect(ok(UpdateItemSchema, { checked: true })).toBe(true);
  });

  it('requires an offset on remindAt and allows null to clear it', () => {
    expect(ok(UpdateItemSchema, { remindAt: '2026-06-22T09:00:00Z' })).toBe(true);
    expect(ok(UpdateItemSchema, { remindAt: '2026-06-22T09:00:00+02:00' })).toBe(true);
    expect(ok(UpdateItemSchema, { remindAt: '2026-06-22T09:00:00' })).toBe(false);
    expect(ok(UpdateItemSchema, { remindAt: null })).toBe(true);
  });

  it('bounds position to positive integers up to MAX_ITEM_POSITION', () => {
    expect(ok(UpdateItemSchema, { position: MAX_ITEM_POSITION })).toBe(true);
    expect(ok(UpdateItemSchema, { position: MAX_ITEM_POSITION + 1 })).toBe(false);
    expect(ok(UpdateItemSchema, { position: 0 })).toBe(false);
    expect(ok(UpdateItemSchema, { position: 1.5 })).toBe(false);
  });
});

describe('ReorderItemsSchema', () => {
  it('rejects duplicate ids and an empty update list', () => {
    const row = { id: UUID, listId: UUID2, position: 1 };
    expect(ok(ReorderItemsSchema, { updates: [row] })).toBe(true);
    expect(ok(ReorderItemsSchema, { updates: [row, { ...row, position: 2 }] })).toBe(false);
    expect(ok(ReorderItemsSchema, { updates: [] })).toBe(false);
  });
});

describe('RepeatRuleInputSchema', () => {
  it('strips a client-sent anchor instead of rejecting it', () => {
    const parsed = RepeatRuleInputSchema.parse({
      freq: 'daily',
      interval: 1,
      tz: 'Europe/Berlin',
      anchor: '2026-06-22T07:00:00Z',
    });
    expect(parsed).not.toHaveProperty('anchor');
  });

  it('rejects an unknown time zone and out-of-range interval', () => {
    expect(ok(RepeatRuleInputSchema, { freq: 'daily', interval: 1, tz: 'Mars/Olympus' })).toBe(
      false,
    );
    expect(ok(RepeatRuleInputSchema, { freq: 'daily', interval: 0, tz: 'UTC' })).toBe(false);
    expect(ok(RepeatRuleInputSchema, { freq: 'daily', interval: 366, tz: 'UTC' })).toBe(false);
  });

  it('ties byWeekday to weekly and byMonthDay to monthly', () => {
    const r = (extra: object) => ({ interval: 1, tz: 'UTC', ...extra });
    expect(ok(RepeatRuleInputSchema, r({ freq: 'weekly', byWeekday: ['MO', 'FR'] }))).toBe(true);
    expect(ok(RepeatRuleInputSchema, r({ freq: 'daily', byWeekday: ['MO'] }))).toBe(false);
    expect(ok(RepeatRuleInputSchema, r({ freq: 'weekly', byWeekday: ['MO', 'MO'] }))).toBe(false);
    expect(ok(RepeatRuleInputSchema, r({ freq: 'monthly', byMonthDay: 31 }))).toBe(true);
    expect(ok(RepeatRuleInputSchema, r({ freq: 'weekly', byMonthDay: 3 }))).toBe(false);
    expect(ok(RepeatRuleInputSchema, r({ freq: 'monthly', byMonthDay: 32 }))).toBe(false);
  });
});

describe('PushSubscriptionSchema', () => {
  const keys = { p256dh: 'k', auth: 'a' };

  it('accepts known push services, including subdomains', () => {
    for (const endpoint of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://web.push.apple.com/abc',
    ]) {
      expect(ok(PushSubscriptionSchema, { endpoint, keys })).toBe(true);
    }
  });

  it('rejects arbitrary hosts, look-alike suffixes and plain http', () => {
    for (const endpoint of [
      'https://evil.example.com/push',
      'https://evilfcm.googleapis.com.example.com/x',
      'https://notfcm.googleapis.com/x',
      'http://fcm.googleapis.com/fcm/send/abc',
    ]) {
      expect(ok(PushSubscriptionSchema, { endpoint, keys })).toBe(false);
    }
  });
});

describe('CreatePanelSchema', () => {
  it('enforces option counts per panel type and rejects unknown keys', () => {
    expect(ok(CreatePanelSchema, { type: 'poll', question: 'Q', options: ['a', 'b'] })).toBe(true);
    expect(ok(CreatePanelSchema, { type: 'poll', question: 'Q', options: ['a'] })).toBe(false);
    expect(
      ok(CreatePanelSchema, {
        type: 'poll',
        question: 'Q',
        options: Array(MAX_POLL_OPTIONS + 1).fill('o'),
      }),
    ).toBe(false);
    expect(
      ok(CreatePanelSchema, {
        type: 'timeslot',
        title: 'T',
        slots: Array(MAX_TIMESLOT_SLOTS + 1).fill('s'),
      }),
    ).toBe(false);
    expect(ok(CreatePanelSchema, { type: 'checklist', title: 'C' })).toBe(true);
    expect(ok(CreatePanelSchema, { type: 'checklist', title: 'C', id: UUID })).toBe(false);
    expect(ok(CreatePanelSchema, { type: 'kanban', title: 'C' })).toBe(false);
  });
});

describe('integration task schemas', () => {
  it('UpdateTaskViaTokenSchema needs at least one field and rejects blank titles', () => {
    expect(ok(UpdateTaskViaTokenSchema, {})).toBe(false);
    expect(ok(UpdateTaskViaTokenSchema, { done: false })).toBe(true);
    expect(ok(UpdateTaskViaTokenSchema, { assigneeId: null })).toBe(true);
    expect(ok(UpdateTaskViaTokenSchema, { title: '   ' })).toBe(false);
  });

  it('UpdateTeamTaskViaTokenSchema accepts exactly one kind of change', () => {
    expect(ok(UpdateTeamTaskViaTokenSchema, { title: 'New' })).toBe(true);
    expect(ok(UpdateTeamTaskViaTokenSchema, { assigneeId: UUID })).toBe(true);
    expect(ok(UpdateTeamTaskViaTokenSchema, { scheduledAt: null })).toBe(true);
    expect(ok(UpdateTeamTaskViaTokenSchema, { title: 'New', assigneeId: UUID })).toBe(false);
    expect(ok(UpdateTeamTaskViaTokenSchema, { assigneeId: null })).toBe(false);
  });
});

describe('DsaNoticeSchema', () => {
  const base = {
    contentLocation: 'https://plainspace.example/s/abc',
    category: 'copyright',
    reason: 'This infringes my copyright in a clear way.',
    goodFaithConfirmed: true,
  };

  it('requires a submitter email except for CSAM reports', () => {
    expect(ok(DsaNoticeSchema, base)).toBe(false);
    expect(ok(DsaNoticeSchema, { ...base, submitterEmail: 'r@example.com' })).toBe(true);
    expect(ok(DsaNoticeSchema, { ...base, category: 'csam' })).toBe(true);
  });

  it('requires good-faith confirmation and a substantive reason', () => {
    const csam = { ...base, category: 'csam' };
    expect(ok(DsaNoticeSchema, { ...csam, goodFaithConfirmed: false })).toBe(false);
    expect(ok(DsaNoticeSchema, { ...csam, reason: 'too short' })).toBe(false);
  });
});
