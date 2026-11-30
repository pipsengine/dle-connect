import {
  liveAttendanceRevision,
  readLiveClockingActivity,
  readLivePunchWatermark,
  type LiveClockingActivityRecord,
} from '@/lib/biometric-live-attendance-store';

export type TimesheetPunchFact = {
  employeeCode: string;
  clockInTime: string | null;
  clockOutTime: string | null;
  lastActionAt: string | null;
  scheduledStart: string;
  scheduledEnd: string;
  shift: string;
  clockingMode: 'Clocked In' | 'Clocked Out' | 'Exception';
  attendanceStatus: string;
};

export type TimesheetLiveAttendance = {
  workDate: string;
  attendanceDate: string;
  revision: string;
  byCode: Record<string, TimesheetPunchFact>;
};

const codeKey = (value: string) => value.trim().toUpperCase();

const clockingMode = (record: LiveClockingActivityRecord): TimesheetPunchFact['clockingMode'] => {
  if (!record.checkInTime) return 'Exception';
  if (!record.checkOutTime) return 'Clocked In';
  return 'Clocked Out';
};

const factFromRecord = (record: LiveClockingActivityRecord): TimesheetPunchFact | null => {
  const employeeCode = codeKey(record.employeeId || '');
  if (!employeeCode) return null;
  return {
    employeeCode,
    clockInTime: record.checkInTime,
    clockOutTime: record.checkOutTime,
    lastActionAt: record.checkOutTime || record.checkInTime,
    scheduledStart: record.scheduledStart,
    scheduledEnd: record.scheduledEnd,
    shift: record.shift,
    clockingMode: clockingMode(record),
    attendanceStatus: record.status,
  };
};

const emptyAttendance = (workDate: string): TimesheetLiveAttendance => ({
  workDate,
  attendanceDate: workDate,
  revision: liveAttendanceRevision(workDate, 0, 0, null),
  byCode: {},
});

/** Same-day biometric clocking for the timesheet grid. A date with no punches stays empty. */
export const readTimesheetLiveAttendance = async (workDate: string): Promise<TimesheetLiveAttendance> => {
  const requested = String(workDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(requested)) throw new Error('Attendance date must be in YYYY-MM-DD format.');
  const [activity, watermark] = await Promise.all([
    readLiveClockingActivity(requested, { fresh: true }),
    readLivePunchWatermark(requested, { fresh: true }),
  ]);
  if (activity.attendanceDate !== requested) {
    return { ...emptyAttendance(requested), revision: watermark.revision };
  }
  const byCode: Record<string, TimesheetPunchFact> = {};
  for (const record of activity.records) {
    const fact = factFromRecord(record);
    if (!fact || byCode[fact.employeeCode]) continue;
    byCode[fact.employeeCode] = fact;
  }
  return {
    workDate: requested,
    attendanceDate: activity.attendanceDate,
    revision: watermark.revision,
    byCode,
  };
};

export const readTimesheetLiveAttendanceSafe = async (workDate: string): Promise<TimesheetLiveAttendance> => {
  const requested = String(workDate || '').slice(0, 10);
  try {
    return await readTimesheetLiveAttendance(requested);
  } catch {
    return emptyAttendance(/^\d{4}-\d{2}-\d{2}$/.test(requested) ? requested : '');
  }
};
