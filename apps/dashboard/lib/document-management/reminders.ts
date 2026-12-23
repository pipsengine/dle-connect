/** Signature-workflow reminder clock. Africa/Lagos, Monday to Friday, 08:00–17:00. */

export const REMINDER_ZONE = 'Africa/Lagos';
export const FIRST_REMINDER_MS = 24 * 60 * 60 * 1000;
export const MANUAL_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const SECOND_REMINDER_WORKING_DAYS = 2;
export const LATER_REMINDER_WORKING_DAYS = 3;
export const MANAGER_ESCALATION_WORKING_DAYS = 7;
export const WORK_START_HOUR = 8;
export const WORK_END_HOUR = 17;

const lagosFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: REMINDER_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
  weekday: 'short',
});

export type LagosClock = {
  ymd: string;
  hour: number;
  minute: number;
  second: number;
  weekday: string;
};

export function lagosClock(at: Date): LagosClock {
  const parts = Object.fromEntries(lagosFormat.formatToParts(at).map((part) => [part.type, part.value]));
  return {
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: parts.weekday || '',
  };
}

const lagosInstant = (ymd: string, hour: number, minute = 0, second = 0) =>
  new Date(`${ymd}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}+01:00`);

const nextCalendarDay = (ymd: string) => {
  const next = new Date(`${ymd}T12:00:00+01:00`);
  next.setUTCDate(next.getUTCDate() + 1);
  return lagosClock(next).ymd;
};

export function isWorkingDay(ymd: string, holidays: ReadonlySet<string>) {
  const weekday = lagosClock(lagosInstant(ymd, 12)).weekday;
  return weekday !== 'Sat' && weekday !== 'Sun' && !holidays.has(ymd);
}

export function isWorkingHours(at: Date, holidays: ReadonlySet<string>) {
  const clock = lagosClock(at);
  return isWorkingDay(clock.ymd, holidays) && clock.hour >= WORK_START_HOUR && clock.hour < WORK_END_HOUR;
}

/** The next moment a reminder may be sent. A due time already inside working hours stays as it is. */
export function nextWorkingMoment(at: Date, holidays: ReadonlySet<string>) {
  const clock = lagosClock(at);
  if (isWorkingDay(clock.ymd, holidays) && clock.hour >= WORK_START_HOUR && clock.hour < WORK_END_HOUR) return at;
  if (isWorkingDay(clock.ymd, holidays) && clock.hour < WORK_START_HOUR) return lagosInstant(clock.ymd, WORK_START_HOUR);
  let ymd = clock.ymd;
  do {
    ymd = nextCalendarDay(ymd);
  } while (!isWorkingDay(ymd, holidays));
  return lagosInstant(ymd, WORK_START_HOUR);
}

/** Adds working days and keeps the Lagos clock time. */
export function addWorkingDays(from: Date, days: number, holidays: ReadonlySet<string>) {
  const clock = lagosClock(from);
  let ymd = clock.ymd;
  let left = Math.max(0, days);
  while (left > 0) {
    ymd = nextCalendarDay(ymd);
    if (isWorkingDay(ymd, holidays)) left -= 1;
  }
  return lagosInstant(ymd, clock.hour, clock.minute, clock.second);
}

export type ReminderClock = {
  requestedAt: string;
  lastRemindedAt?: string;
  reminderCount: number;
};

export function reminderDueAt(clock: ReminderClock, holidays: ReadonlySet<string>) {
  const requested = new Date(clock.requestedAt);
  if (Number.isNaN(requested.getTime())) return null;
  if (!clock.lastRemindedAt || clock.reminderCount < 1) {
    return nextWorkingMoment(new Date(requested.getTime() + FIRST_REMINDER_MS), holidays);
  }
  const last = new Date(clock.lastRemindedAt);
  if (Number.isNaN(last.getTime())) return nextWorkingMoment(new Date(requested.getTime() + FIRST_REMINDER_MS), holidays);
  const gap = clock.reminderCount < 2 ? SECOND_REMINDER_WORKING_DAYS : LATER_REMINDER_WORKING_DAYS;
  return nextWorkingMoment(addWorkingDays(last, gap, holidays), holidays);
}

export function automaticReminderDue(clock: ReminderClock, now: Date, holidays: ReadonlySet<string>) {
  if (!isWorkingHours(now, holidays)) return false;
  const due = reminderDueAt(clock, holidays);
  return !!due && now.getTime() >= due.getTime();
}

export function managerEscalationDue(requestedAt: string, notifiedAt: string | undefined, now: Date, holidays: ReadonlySet<string>) {
  if (notifiedAt || !isWorkingHours(now, holidays)) return false;
  const requested = new Date(requestedAt);
  if (Number.isNaN(requested.getTime())) return false;
  const due = nextWorkingMoment(addWorkingDays(requested, MANAGER_ESCALATION_WORKING_DAYS, holidays), holidays);
  return now.getTime() >= due.getTime();
}

export function manualReminderBlockedUntil(lastRemindedAt: string | undefined, now = Date.now()) {
  if (!lastRemindedAt) return null;
  const last = Date.parse(lastRemindedAt);
  if (!Number.isFinite(last)) return null;
  const until = last + MANUAL_COOLDOWN_MS;
  return until > now ? new Date(until).toISOString() : null;
}

export function waitingLabel(requestedAt: string, now = Date.now()) {
  const started = Date.parse(requestedAt);
  if (!Number.isFinite(started)) return 'some time';
  const hours = Math.max(1, Math.round((now - started) / 3_600_000));
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`;
  const days = Math.max(2, Math.round(hours / 24));
  return `${days} days`;
}
