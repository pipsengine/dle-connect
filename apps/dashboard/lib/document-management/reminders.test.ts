import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addWorkingDays,
  automaticReminderDue,
  managerEscalationDue,
  manualReminderBlockedUntil,
  nextWorkingMoment,
  reminderDueAt,
} from './reminders.ts';

const holidays = new Set(['2026-12-25']);
const at = (iso: string) => new Date(iso);

test('the first reminder is due 24 hours after the request', () => {
  const due = reminderDueAt({ requestedAt: '2026-12-22T09:00:00.000Z', reminderCount: 0 }, holidays);
  assert.equal(due?.toISOString(), '2026-12-23T09:00:00.000Z');
});

test('a reminder that falls due on Saturday waits until Monday morning', () => {
  const due = reminderDueAt({ requestedAt: '2026-12-18T15:00:00.000Z', reminderCount: 0 }, holidays);
  assert.equal(due?.toISOString(), '2026-12-21T07:00:00.000Z');
});

test('the second reminder waits two working days, and Christmas is skipped', () => {
  const due = reminderDueAt({
    requestedAt: '2026-12-21T09:00:00.000Z',
    lastRemindedAt: '2026-12-23T09:00:00.000Z',
    reminderCount: 1,
  }, holidays);
  assert.equal(due?.toISOString(), '2026-12-28T09:00:00.000Z');
});

test('later reminders wait three working days', () => {
  const due = reminderDueAt({
    requestedAt: '2026-12-14T09:00:00.000Z',
    lastRemindedAt: '2026-12-21T09:00:00.000Z',
    reminderCount: 2,
  }, new Set());
  assert.equal(due?.toISOString(), '2026-12-24T09:00:00.000Z');
});

test('automatic reminders stay inside working hours', () => {
  const clock = { requestedAt: '2026-12-21T09:00:00.000Z', reminderCount: 0 };
  assert.equal(automaticReminderDue(clock, at('2026-12-22T09:00:00.000Z'), holidays), true);
  assert.equal(automaticReminderDue(clock, at('2026-12-22T06:30:00.000Z'), holidays), false);
  assert.equal(automaticReminderDue(clock, at('2026-12-22T16:30:00.000Z'), holidays), false);
});

test('the line manager is told after seven working days', () => {
  assert.equal(managerEscalationDue('2026-12-14T09:00:00.000Z', undefined, at('2026-12-23T09:00:00.000Z'), holidays), true);
  assert.equal(managerEscalationDue('2026-12-14T09:00:00.000Z', '2026-12-23T09:00:00.000Z', at('2026-12-23T10:00:00.000Z'), holidays), false);
  assert.equal(managerEscalationDue('2026-12-21T09:00:00.000Z', undefined, at('2026-12-23T09:00:00.000Z'), holidays), false);
});

test('a manual reminder waits 24 hours', () => {
  assert.equal(manualReminderBlockedUntil('2026-12-22T09:00:00.000Z', Date.parse('2026-12-23T08:00:00.000Z')), '2026-12-23T09:00:00.000Z');
  assert.equal(manualReminderBlockedUntil('2026-12-22T09:00:00.000Z', Date.parse('2026-12-23T09:00:00.000Z')), null);
});

test('working-day addition keeps the Lagos time', () => {
  assert.equal(addWorkingDays(at('2026-12-23T09:00:00.000Z'), 2, holidays).toISOString(), '2026-12-28T09:00:00.000Z');
  assert.equal(nextWorkingMoment(at('2026-12-25T10:00:00.000Z'), holidays).toISOString(), '2026-12-28T07:00:00.000Z');
});
