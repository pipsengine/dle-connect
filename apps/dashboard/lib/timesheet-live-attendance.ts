import {
  liveAttendanceRevision,
  readLiveClockingActivity,
  readLivePunchWatermark,
  type LiveClockingActivityRecord,
} from '@/lib/biometric-live-attendance-store';
import { getDleEnterpriseDbPool } from '@/lib/dle-enterprise-db';

export type TimesheetPunchFact = {
  employeeCode: string;
  clockInTime: string | null;
  clockOutTime: string | null;
  lastActionAt: string | null;
  scheduledStart: string;
  scheduledEnd: string;
  shift: string;
  clockingMode: 'Clocked In' | 'Clocked Out' | 'Exception' | 'Manual Attendance';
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
  let attendance: TimesheetLiveAttendance;
  try {
    attendance = await readTimesheetLiveAttendance(requested);
  } catch {
    attendance = emptyAttendance(/^\d{4}-\d{2}-\d{2}$/.test(requested) ? requested : '');
  }
  if (!attendance.workDate) return attendance;
  try {
    const connection = await getDleEnterpriseDbPool();
    if (!connection) return attendance;
    const overrides = await connection.request().input('WorkDate', attendance.workDate).query(`
      WITH ranked AS (
        SELECT [EmployeeCode], [PayloadJson], [UpdatedAt],
          ROW_NUMBER() OVER (PARTITION BY [EmployeeCode] ORDER BY [UpdatedAt] DESC, [CreatedAt] DESC) AS rn
        FROM [tsmgmt].[Records]
        WHERE [Area] = N'attendance'
          AND [TabName] = N'Manual Attendance'
          AND [WorkDate] = @WorkDate
          AND UPPER(LTRIM(RTRIM([Status]))) IN (N'APPROVED', N'ACTIVE', N'PRESENT')
      )
      SELECT [EmployeeCode], [PayloadJson], [UpdatedAt]
      FROM ranked
      WHERE rn = 1
    `);
    for (const row of overrides.recordset || []) {
      const code = String(row.EmployeeCode || '').trim().toUpperCase();
      if (!code) continue;
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(String(row.PayloadJson || '{}')) as Record<string, unknown>;
      } catch {
        payload = {};
      }
      if (String(payload.value || '').trim().toLowerCase() !== 'present') continue;
      attendance.byCode[code] = {
        employeeCode: code,
        clockInTime: null,
        clockOutTime: null,
        lastActionAt: row.UpdatedAt ? new Date(String(row.UpdatedAt)).toISOString() : null,
        scheduledStart: '08:00',
        scheduledEnd: '17:00',
        shift: 'Day',
        clockingMode: 'Manual Attendance',
        attendanceStatus: 'Present',
      };
    }
  } catch {
    // Manual overrides are additive; biometric attendance remains available if the enterprise record cannot be read.
  }
  return attendance;
};
