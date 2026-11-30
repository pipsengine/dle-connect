import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import mysql from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2';
import type { AttendanceStatus, BiometricSource, Shift } from '@/lib/attendance-data';
import { loadWorkspaceEnv } from '@/lib/dle-enterprise-db';
import { pairedShiftForWorkDate, type BiometricPunchPoint } from '@/lib/timesheet-entry-shared';

export type LiveAttendanceRecord = {
  id: string;
  employeeId: string;
  employeeName: string;
  businessUnit: string;
  department: string;
  jobTitle: string;
  location: string;
  site: string;
  shift: Shift;
  status: AttendanceStatus;
  checkInTime: string | null;
  checkOutTime: string | null;
  scheduledStart: string;
  scheduledEnd: string;
  minutesLate: number;
  overtimeHours: number;
  biometricSource: BiometricSource;
  supervisor: string;
};

export type LiveAttendancePunch = {
  id: string;
  employeeId: string;
  employeeName: string;
  punchDate: string;
  punchTime: string;
  terminalId: number | null;
  terminalName: string;
  mode: number | null;
  matchingType: number | null;
  result: number | null;
};

export type LiveClockingActivityRecord = LiveAttendanceRecord & {
  punchCount: number;
};

type RawAttendanceRow = RowDataPacket & {
  uid: number;
  uniqueCode: string | null;
  employeeName: string | null;
  officeCode: string | null;
  officeName: string | null;
  postCode: string | null;
  postName: string | null;
  staffName: string | null;
  firstPunch: string | null;
  lastPunch: string | null;
  punchCount: number;
  terminalId: number | null;
  terminalName: string | null;
};

type RawPunchRow = RowDataPacket & {
  punchId: number | string;
  uid: number;
  uniqueCode: string | null;
  employeeName: string | null;
  punchDate: string;
  punchTime: string;
  terminalId: number | null;
  terminalName: string | null;
  mode: number | null;
  matchingType: number | null;
  result: number | null;
};

const MYSQL_DATE_RE = /^\d{8}$/;
const DEFAULT_SCHEDULE_START = '08:00';
const DEFAULT_SCHEDULE_END = '17:00';
const LATE_GRACE_MINUTES = 24;
const DAILY_ATTENDANCE_EXCLUDED_CODE_PREFIXES = new Set(['', '-', 'F', 'O', 'V']);
const LIVE_ATTENDANCE_CACHE_MS = Number(process.env.LIVE_ATTENDANCE_CACHE_MS || 10000);
const LIVE_ATTENDANCE_STALE_MS = Number(process.env.LIVE_ATTENDANCE_STALE_MS || 300000);
const LIVE_ATTENDANCE_DISK_STALE_MS = Number(process.env.LIVE_ATTENDANCE_DISK_STALE_MS || 43200000);

const resolveDashboardRoot = () => {
  const cwd = process.cwd();
  const dashboardSuffix = path.join('apps', 'dashboard');
  return cwd.endsWith(dashboardSuffix) ? cwd : path.join(cwd, dashboardSuffix);
};

const LIVE_CACHE_DIR = path.join(resolveDashboardRoot(), 'data', 'hris', '.live-cache');

type LiveCacheEntry<T> = {
  value?: T;
  expiresAt: number;
  staleUntil: number;
  pending?: Promise<T>;
};

const liveCache = new Map<string, LiveCacheEntry<unknown>>();

const cacheFileForKey = (key: string) => path.join(LIVE_CACHE_DIR, `${key.replace(/[^a-z0-9_-]+/gi, '_')}.json`);

const readDiskCache = async <T>(key: string): Promise<LiveCacheEntry<T> | null> => {
  try {
    const raw = await readFile(cacheFileForKey(key), 'utf8');
    const parsed = JSON.parse(raw) as LiveCacheEntry<T>;
    return parsed?.value ? parsed : null;
  } catch {
    return null;
  }
};

const writeDiskCache = async <T>(key: string, value: T) => {
  try {
    await mkdir(LIVE_CACHE_DIR, { recursive: true });
    const now = Date.now();
    await writeFile(
      cacheFileForKey(key),
      JSON.stringify({
        value,
        expiresAt: now + LIVE_ATTENDANCE_CACHE_MS,
        staleUntil: now + LIVE_ATTENDANCE_DISK_STALE_MS,
      }),
      'utf8',
    );
  } catch {
    // Disk cache is an optimization only; live reads should not fail because it is unavailable.
  }
};

const storeLiveCache = async <T>(key: string, value: T) => {
  liveCache.set(key, {
    value,
    expiresAt: Date.now() + LIVE_ATTENDANCE_CACHE_MS,
    staleUntil: Date.now() + LIVE_ATTENDANCE_STALE_MS,
  });
  await writeDiskCache(key, value);
};

const cachedLiveRead = async <T>(key: string, loader: () => Promise<T>): Promise<T> => {
  const now = Date.now();
  const entry = liveCache.get(key) as LiveCacheEntry<T> | undefined;

  if (entry?.value && entry.expiresAt > now) return entry.value;

  if (entry?.value && entry.staleUntil > now) {
    if (!entry.pending) {
      entry.pending = loader()
        .then((value) => {
          void storeLiveCache(key, value);
          return value;
        })
        .catch((error) => {
          liveCache.set(key, {
            value: entry.value,
            expiresAt: Date.now() + LIVE_ATTENDANCE_CACHE_MS,
            staleUntil: Date.now() + LIVE_ATTENDANCE_STALE_MS,
          });
          throw error;
        });
      entry.pending.catch(() => undefined);
      liveCache.set(key, entry);
    }
    return entry.value;
  }

  if (entry?.pending) return entry.pending;

  const diskEntry = await readDiskCache<T>(key);
  if (diskEntry?.value && diskEntry.staleUntil > now) {
    const pending = loader()
      .then((value) => {
        void storeLiveCache(key, value);
        return value;
      })
      .catch(() => diskEntry.value as T);
    const diskBackedEntry: LiveCacheEntry<T> = {
      value: diskEntry.value,
      expiresAt: now + LIVE_ATTENDANCE_CACHE_MS,
      staleUntil: now + LIVE_ATTENDANCE_STALE_MS,
      pending,
    };
    pending.catch(() => undefined);
    liveCache.set(key, diskBackedEntry);
    return diskEntry.value;
  }

  const pending = loader().then((value) => {
    void storeLiveCache(key, value);
    return value;
  });
  liveCache.set(key, {
    pending,
    expiresAt: 0,
    staleUntil: 0,
  });
  return pending;
};

const createPool = () => {
  loadWorkspaceEnv();
  return mysql.createPool({
    host: process.env.BIOMETRIC_DB_HOST || '192.168.5.5',
    port: Number(process.env.BIOMETRIC_DB_PORT || 3306),
    user: process.env.BIOMETRIC_DB_USER || 'root',
    password: process.env.BIOMETRIC_DB_PASSWORD,
    database: process.env.BIOMETRIC_DB_NAME || 'unis',
    waitForConnections: true,
    connectionLimit: 4,
    connectTimeout: Number(process.env.BIOMETRIC_DB_CONNECT_TIMEOUT || 20000),
  });
};

const getPool = () => createPool();

let sharedPool: mysql.Pool | null = null;
const getSharedPool = () => {
  if (!sharedPool) sharedPool = createPool();
  return sharedPool;
};

const formatMysqlDate = (date = new Date()) =>
  `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;

const displayDate = (mysqlDate: string) => `${mysqlDate.slice(0, 4)}-${mysqlDate.slice(4, 6)}-${mysqlDate.slice(6, 8)}`;
const displayTime = (mysqlTime: string | null) => mysqlTime ? `${mysqlTime.slice(0, 2)}:${mysqlTime.slice(2, 4)}` : null;
const displayDateTime = (mysqlDate: string, mysqlTime: string) => `${displayDate(mysqlDate)}T${displayTime(mysqlTime)}:00+01:00`;

const minutesFromTime = (time: string | null) => {
  if (!time) return null;
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(2, 4));
};

const resolveShift = (firstPunch: string | null): Shift => {
  const minutes = minutesFromTime(firstPunch);
  if (minutes === null) return 'Day';
  return minutes < 360 || minutes >= 1080 ? 'Night' : 'Day';
};

const scheduleForShift = (shift: Shift) => {
  if (shift === 'Night') return { start: '18:00', end: '06:00' };
  return { start: DEFAULT_SCHEDULE_START, end: DEFAULT_SCHEDULE_END };
};

const isDailyAttendanceEmployeeCode = (code: string | null) => {
  const prefix = (code || '').trim().slice(0, 1).toUpperCase();
  return !DAILY_ATTENDANCE_EXCLUDED_CODE_PREFIXES.has(prefix);
};

const resolveStatus = (firstPunch: string | null, minutesLate: number): AttendanceStatus => {
  if (!firstPunch) return 'Absent';
  return minutesLate >= LATE_GRACE_MINUTES ? 'Late' : 'Present';
};

const calculateMinutesLate = (firstPunch: string | null, scheduledStart: string) => {
  const first = minutesFromTime(firstPunch);
  if (first === null) return 0;
  const [hour, minute] = scheduledStart.split(':').map(Number);
  const start = hour * 60 + minute;
  return Math.max(0, first - start);
};

const calculateOvertime = (firstPunch: string | null, lastPunch: string | null) => {
  const first = minutesFromTime(firstPunch);
  const last = minutesFromTime(lastPunch);
  if (first === null || last === null || first === last) return 0;
  const span = last >= first ? last - first : last + 1440 - first;
  const paidHours = span / 60 > 8 ? span / 60 - 1 : span / 60;
  return Math.round(Math.max(0, paidHours - 8) * 10) / 10;
};

const resolveLiveAttendanceDateRaw = async (requestedDate?: string) => {
  const target = requestedDate?.replace(/-/g, '') || formatMysqlDate();
  if (!MYSQL_DATE_RE.test(target)) throw new Error('Attendance date must be in YYYY-MM-DD format.');

  const pool = getPool();
  try {
    const [exactRows] = await pool.query<Array<RowDataPacket & { punchDate: string | null }>>(
      'SELECT MAX(C_Date) AS punchDate FROM tenter WHERE C_Date = ?',
      [target],
    );
    if (exactRows[0]?.punchDate) return exactRows[0].punchDate;

    const [latestRows] = await pool.query<Array<RowDataPacket & { punchDate: string | null }>>(
      'SELECT MAX(C_Date) AS punchDate FROM tenter WHERE C_Date <= ?',
      [target],
    );
    if (latestRows[0]?.punchDate) return latestRows[0].punchDate;

    throw new Error('No biometric attendance punches were found.');
  } finally {
    await pool.end();
  }
};

export const resolveLiveAttendanceDate = async (requestedDate?: string) =>
  cachedLiveRead(`attendance-date:${requestedDate || 'today'}`, () => resolveLiveAttendanceDateRaw(requestedDate));

const readLiveDailyAttendanceRaw = async (requestedDate?: string): Promise<{ attendanceDate: string; records: LiveAttendanceRecord[] }> => {
  const attendanceDate = await resolveLiveAttendanceDate(requestedDate);
  const pool = getPool();

  try {
    const [rows] = await pool.query<RawAttendanceRow[]>(
      `
      SELECT
        u.L_ID AS uid,
        u.C_Unique AS uniqueCode,
        u.C_Name AS employeeName,
        emp.C_Office AS officeCode,
        COALESCE(NULLIF(o.C_Name, ''), emp.C_Office, 'Unassigned') AS officeName,
        emp.C_Post AS postCode,
        COALESCE(NULLIF(p.C_Name, ''), emp.C_Post, 'Unassigned') AS postName,
        COALESCE(NULLIF(s.C_Name, ''), 'Employee') AS staffName,
        punches.firstPunch,
        punches.lastPunch,
        COALESCE(punches.punchCount, 0) AS punchCount,
        punches.terminalId,
        COALESCE(NULLIF(t.C_Name, ''), NULLIF(o.C_Name, ''), 'Biometric Terminal') AS terminalName
      FROM tuser u
      LEFT JOIN temploye emp ON emp.L_UID = u.L_ID
      LEFT JOIN coffice o ON o.C_Code = emp.C_Office
      LEFT JOIN cpost p ON p.C_Code = emp.C_Post
      LEFT JOIN cstaff s ON s.C_Code = emp.C_Staff
      LEFT JOIN (
        SELECT
          L_UID,
          MIN(C_Time) AS firstPunch,
          MAX(C_Time) AS lastPunch,
          COUNT(*) AS punchCount,
          MIN(L_TID) AS terminalId
        FROM tenter
        WHERE C_Date = ?
        GROUP BY L_UID
      ) punches ON punches.L_UID = u.L_ID
      LEFT JOIN tterminal t ON t.L_ID = punches.terminalId
      ORDER BY u.C_Name
      `,
      [attendanceDate],
    );

    const attendanceEmployees = rows.filter((row) => {
      if (!isDailyAttendanceEmployeeCode(row.uniqueCode)) return false;
      if (Number(row.punchCount || 0) > 0) return true;
      const code = String(row.uniqueCode || '').trim().toUpperCase();
      const office = String(row.officeName || '');
      if (/^NA\d/i.test(code) && /(\*{2,}|unassigned)/i.test(office)) return false;
      return true;
    });

    return {
      attendanceDate: displayDate(attendanceDate),
      records: attendanceEmployees.map((row) => {
        const shift = resolveShift(row.firstPunch);
        const schedule = scheduleForShift(shift);
        const minutesLate = calculateMinutesLate(row.firstPunch, schedule.start);
        const status = resolveStatus(row.firstPunch, minutesLate);
        const employeeCode = (row.uniqueCode || String(row.uid)).trim();
        const officeName = row.officeName || 'Unassigned';
        const postName = row.postName || 'Unassigned';

        return {
          id: `live-att-${attendanceDate}-${row.uid}`,
          employeeId: employeeCode,
          employeeName: String(row.employeeName || `Employee ${row.uid}`),
          businessUnit: officeName,
          department: postName,
          jobTitle: row.staffName || postName,
          location: officeName,
          site: row.terminalName || officeName,
          shift,
          status,
          checkInTime: displayTime(row.firstPunch),
          checkOutTime: row.punchCount > 1 ? displayTime(row.lastPunch) : null,
          scheduledStart: schedule.start,
          scheduledEnd: schedule.end,
          minutesLate,
          overtimeHours: calculateOvertime(row.firstPunch, row.lastPunch),
          biometricSource: row.punchCount > 0 ? 'Biometric Device' : 'Supervisor Override',
          supervisor: officeName,
        };
      }),
    };
  } finally {
    await pool.end();
  }
};

export const readLiveDailyAttendance = async (requestedDate?: string): Promise<{ attendanceDate: string; records: LiveAttendanceRecord[] }> =>
  cachedLiveRead(`daily-attendance:${requestedDate || 'today'}`, () => readLiveDailyAttendanceRaw(requestedDate));

const readLiveClockingActivityRaw = async (requestedDate?: string): Promise<{ attendanceDate: string; records: LiveClockingActivityRecord[] }> => {
  const attendanceDate = await resolveLiveAttendanceDate(requestedDate);
  const pool = getPool();

  try {
    const [rows] = await pool.query<RawAttendanceRow[]>(
      `
      SELECT
        punches.L_UID AS uid,
        COALESCE(NULLIF(u.C_Unique, ''), CAST(punches.L_UID AS CHAR)) AS uniqueCode,
        COALESCE(NULLIF(u.C_Name, ''), CONCAT('Employee ', punches.L_UID)) AS employeeName,
        emp.C_Office AS officeCode,
        COALESCE(NULLIF(o.C_Name, ''), emp.C_Office, 'Unassigned') AS officeName,
        emp.C_Post AS postCode,
        COALESCE(NULLIF(p.C_Name, ''), emp.C_Post, 'Unassigned') AS postName,
        COALESCE(NULLIF(s.C_Name, ''), 'Employee') AS staffName,
        punches.firstPunch,
        punches.lastPunch,
        punches.punchCount,
        punches.terminalId,
        COALESCE(NULLIF(t.C_Name, ''), NULLIF(o.C_Name, ''), 'Biometric Terminal') AS terminalName
      FROM (
        SELECT
          L_UID,
          MIN(C_Time) AS firstPunch,
          MAX(C_Time) AS lastPunch,
          COUNT(*) AS punchCount,
          MIN(L_TID) AS terminalId
        FROM tenter
        WHERE C_Date = ?
        GROUP BY L_UID
      ) punches
      LEFT JOIN tuser u ON u.L_ID = punches.L_UID
      LEFT JOIN temploye emp ON emp.L_UID = punches.L_UID
      LEFT JOIN coffice o ON o.C_Code = emp.C_Office
      LEFT JOIN cpost p ON p.C_Code = emp.C_Post
      LEFT JOIN cstaff s ON s.C_Code = emp.C_Staff
      LEFT JOIN tterminal t ON t.L_ID = punches.terminalId
      ORDER BY u.C_Name
      `,
      [attendanceDate],
    );

    return {
      attendanceDate: displayDate(attendanceDate),
      records: rows.map((row) => {
        const shift = resolveShift(row.firstPunch);
        const schedule = scheduleForShift(shift);
        const minutesLate = calculateMinutesLate(row.firstPunch, schedule.start);
        const status = resolveStatus(row.firstPunch, minutesLate);
        const employeeCode = (row.uniqueCode || String(row.uid)).trim();
        const officeName = row.officeName || 'Unassigned';
        const postName = row.postName || 'Unassigned';

        return {
          id: `live-clock-${attendanceDate}-${row.uid}`,
          employeeId: employeeCode,
          employeeName: String(row.employeeName || `Employee ${row.uid}`),
          businessUnit: officeName,
          department: postName,
          jobTitle: row.staffName || postName,
          location: officeName,
          site: row.terminalName || officeName,
          shift,
          status,
          checkInTime: displayTime(row.firstPunch),
          checkOutTime: row.punchCount > 1 ? displayTime(row.lastPunch) : null,
          scheduledStart: schedule.start,
          scheduledEnd: schedule.end,
          minutesLate,
          overtimeHours: calculateOvertime(row.firstPunch, row.lastPunch),
          biometricSource: 'Biometric Device',
          supervisor: officeName,
          punchCount: row.punchCount,
        };
      }),
    };
  } finally {
    await pool.end();
  }
};

const freshClockingReads = new Map<string, Promise<{ attendanceDate: string; records: LiveClockingActivityRecord[] }>>();

export const readLiveClockingActivity = async (
  requestedDate?: string,
  options?: { shiftKind?: 'Day' | 'Night'; fresh?: boolean },
): Promise<{ attendanceDate: string; records: LiveClockingActivityRecord[] }> => {
  const shiftKind = options?.shiftKind;
  if (shiftKind === 'Night') {
    return cachedLiveRead(
      `clocking-activity-night-seq:${requestedDate || 'today'}`,
      () => readPairedShiftClockingActivityRaw(requestedDate, 'Night'),
    );
  }
  if (shiftKind === 'Day') {
    return cachedLiveRead(
      `clocking-activity-day-seq:${requestedDate || 'today'}`,
      () => readPairedShiftClockingActivityRaw(requestedDate, 'Day'),
    );
  }
  const cacheKey = `clocking-activity:${requestedDate || 'today'}`;
  if (options?.fresh) {
    const inflight = freshClockingReads.get(cacheKey);
    if (inflight) return inflight;
    const pending = readLiveClockingActivityRaw(requestedDate)
      .then((value) => {
        void storeLiveCache(cacheKey, value);
        return value;
      })
      .finally(() => {
        if (freshClockingReads.get(cacheKey) === pending) freshClockingReads.delete(cacheKey);
      });
    freshClockingReads.set(cacheKey, pending);
    return pending;
  }
  return cachedLiveRead(cacheKey, () => readLiveClockingActivityRaw(requestedDate));
};

export type LivePunchWatermark = {
  requestedDate: string;
  attendanceDate: string;
  people: number;
  punches: number;
  lastPunchTime: string | null;
  revision: string;
};

export const liveAttendanceRevision = (
  attendanceDate: string,
  people: number,
  punches: number,
  lastPunchTime: string | null,
) => `${attendanceDate}|${people}|${punches}|${lastPunchTime || ''}`;

const toMysqlDate = (requestedDate?: string) => {
  const target = requestedDate?.replace(/-/g, '') || formatMysqlDate();
  if (!MYSQL_DATE_RE.test(target)) throw new Error('Attendance date must be in YYYY-MM-DD format.');
  return target;
};

const queryPunchTotals = async (mysqlDate: string) => {
  const pool = getSharedPool();
  const [rows] = await pool.query<Array<RowDataPacket & { punches: number; people: number; lastTime: string | null }>>(
    `SELECT COUNT(*) AS punches, COUNT(DISTINCT L_UID) AS people, MAX(C_Time) AS lastTime
     FROM tenter WHERE C_Date = ?`,
    [mysqlDate],
  );
  const row = rows[0];
  return {
    punches: Number(row?.punches || 0),
    people: Number(row?.people || 0),
    lastTime: row?.lastTime ? String(row.lastTime) : null,
  };
};

const watermarkFromTotals = (
  mysqlDate: string,
  totals: { punches: number; people: number; lastTime: string | null },
  requestedDate: string,
): LivePunchWatermark => {
  const attendanceDate = displayDate(mysqlDate);
  const lastPunchTime = displayTime(totals.lastTime);
  return {
    requestedDate,
    attendanceDate,
    people: totals.people,
    punches: totals.punches,
    lastPunchTime,
    revision: liveAttendanceRevision(attendanceDate, totals.people, totals.punches, lastPunchTime),
  };
};

const readLivePunchWatermarkRaw = async (requestedDate?: string): Promise<LivePunchWatermark> => {
  const target = toMysqlDate(requestedDate);
  const requested = displayDate(target);
  const exact = await queryPunchTotals(target);
  if (exact.punches > 0) return watermarkFromTotals(target, exact, requested);
  const fallback = await resolveLiveAttendanceDate(requestedDate);
  if (fallback === target) return watermarkFromTotals(target, exact, requested);
  return watermarkFromTotals(fallback, await queryPunchTotals(fallback), requested);
};

const PROBE_FRESH_MS = 800;
const probeCache = new Map<string, { expiresAt: number; value?: LivePunchWatermark; pending?: Promise<LivePunchWatermark> }>();

export const readLivePunchWatermark = async (
  requestedDate?: string,
  options?: { fresh?: boolean },
): Promise<LivePunchWatermark> => {
  const key = requestedDate || 'today';
  const now = Date.now();
  const cached = probeCache.get(key);
  if (!options?.fresh && cached?.value && cached.expiresAt > now) return cached.value;
  if (!options?.fresh && cached?.pending) return cached.pending;

  const pending = readLivePunchWatermarkRaw(requestedDate)
    .then((value) => {
      probeCache.set(key, { value, expiresAt: Date.now() + PROBE_FRESH_MS });
      return value;
    })
    .catch((error) => {
      if (probeCache.get(key)?.pending === pending) probeCache.delete(key);
      throw error;
    });
  probeCache.set(key, { expiresAt: 0, pending, value: cached?.value });
  return pending;
};

const addMysqlDays = (mysqlDate: string, days: number) => {
  const iso = displayDate(mysqlDate);
  const date = new Date(`${iso}T12:00:00`);
  date.setDate(date.getDate() + days);
  return formatMysqlDate(date);
};

const compactClock = (clock: string | null) => (clock ? `${clock.replace(':', '')}00` : null);

type EmployeePunchAgg = {
  uid: number;
  uniqueCode: string;
  employeeName: string;
  terminalId: number | null;
  terminalName: string;
  punches: BiometricPunchPoint[];
};

/** Night/Day from sequential pairing over D-1, D, D+1. Night cycle is 18:00→next 18:00, not calendar min/max. */
const readPairedShiftClockingActivityRaw = async (
  requestedDate: string | undefined,
  kind: 'Day' | 'Night',
): Promise<{ attendanceDate: string; records: LiveClockingActivityRecord[] }> => {
  const workDateMysql = await resolveLiveAttendanceDate(requestedDate);
  const prevDateMysql = addMysqlDays(workDateMysql, -1);
  const nextDateMysql = addMysqlDays(workDateMysql, 1);
  const workDate = displayDate(workDateMysql);
  const pool = getPool();

  try {
    const [rows] = await pool.query<RawPunchRow[]>(
      `
      SELECT
        e.L_UID AS uid,
        COALESCE(NULLIF(u.C_Unique, ''), NULLIF(e.C_Unique, ''), CAST(e.L_UID AS CHAR)) AS uniqueCode,
        COALESCE(NULLIF(e.C_Name, ''), NULLIF(u.C_Name, ''), CONCAT('Employee ', e.L_UID)) AS employeeName,
        e.C_Date AS punchDate,
        e.C_Time AS punchTime,
        e.L_TID AS terminalId,
        COALESCE(NULLIF(t.C_Name, ''), 'Biometric Terminal') AS terminalName,
        e.L_Mode AS mode,
        e.L_MatchingType AS matchingType,
        e.L_Result AS result
      FROM tenter e
      LEFT JOIN tuser u ON u.L_ID = e.L_UID
      LEFT JOIN tterminal t ON t.L_ID = e.L_TID
      WHERE e.C_Date IN (?, ?, ?)
      ORDER BY e.L_UID, e.C_Date, e.C_Time
      `,
      [prevDateMysql, workDateMysql, nextDateMysql],
    );

    const byUid = new Map<number, EmployeePunchAgg>();
    for (const row of rows) {
      const punchDate = String(row.punchDate || '');
      const punchTime = String(row.punchTime || '');
      if (!punchDate || !punchTime || minutesFromTime(punchTime) === null) continue;

      let agg = byUid.get(row.uid);
      if (!agg) {
        agg = {
          uid: row.uid,
          uniqueCode: (row.uniqueCode || String(row.uid)).trim(),
          employeeName: String(row.employeeName || `Employee ${row.uid}`),
          terminalId: row.terminalId,
          terminalName: row.terminalName || 'Biometric Terminal',
          punches: [],
        };
        byUid.set(row.uid, agg);
      }
      if (!agg.terminalId && row.terminalId) {
        agg.terminalId = row.terminalId;
        agg.terminalName = row.terminalName || agg.terminalName;
      }
      agg.punches.push({
        date: displayDate(punchDate),
        time: displayTime(punchTime) || '00:00',
      });
    }

    const officeByUid = new Map<number, { officeName: string | null; postName: string | null; staffName: string | null }>();
    const uids = [...byUid.keys()];
    if (uids.length) {
      const [officeRows] = await pool.query<Array<RowDataPacket & {
        uid: number;
        officeName: string | null;
        postName: string | null;
        staffName: string | null;
      }>>(
        `
        SELECT
          u.L_ID AS uid,
          COALESCE(NULLIF(o.C_Name, ''), emp.C_Office, 'Unassigned') AS officeName,
          COALESCE(NULLIF(p.C_Name, ''), emp.C_Post, 'Unassigned') AS postName,
          COALESCE(NULLIF(s.C_Name, ''), 'Employee') AS staffName
        FROM tuser u
        LEFT JOIN temploye emp ON emp.L_UID = u.L_ID
        LEFT JOIN coffice o ON o.C_Code = emp.C_Office
        LEFT JOIN cpost p ON p.C_Code = emp.C_Post
        LEFT JOIN cstaff s ON s.C_Code = emp.C_Staff
        WHERE u.L_ID IN (${uids.map(() => '?').join(',')})
        `,
        uids,
      );
      for (const row of officeRows) officeByUid.set(row.uid, row);
    }

    const records: LiveClockingActivityRecord[] = [];
    for (const agg of byUid.values()) {
      const session = pairedShiftForWorkDate(agg.punches, workDate, kind);
      if (!session?.clockIn) continue;
      const schedule = scheduleForShift(kind);
      const firstPunch = compactClock(session.clockIn);
      const lastPunch = compactClock(session.clockOut);
      const minutesLate = calculateMinutesLate(firstPunch, schedule.start);
      const status = resolveStatus(firstPunch, minutesLate);
      const office = officeByUid.get(agg.uid);
      const officeName = office?.officeName || 'Unassigned';
      const postName = office?.postName || 'Unassigned';

      records.push({
        id: `live-clock-${kind.toLowerCase()}-${workDateMysql}-${agg.uid}`,
        employeeId: agg.uniqueCode,
        employeeName: agg.employeeName,
        businessUnit: officeName,
        department: postName,
        jobTitle: office?.staffName || postName,
        location: officeName,
        site: agg.terminalName || officeName,
        shift: kind,
        status,
        checkInTime: session.clockIn,
        checkOutTime: session.clockOut,
        scheduledStart: schedule.start,
        scheduledEnd: schedule.end,
        minutesLate,
        overtimeHours: kind === 'Night' ? 0 : calculateOvertime(firstPunch, lastPunch),
        biometricSource: 'Biometric Device',
        supervisor: officeName,
        punchCount: session.punchCount,
      });
    }

    records.sort((a, b) => a.employeeName.localeCompare(b.employeeName));
    return { attendanceDate: workDate, records };
  } finally {
    await pool.end();
  }
};

const readLiveAttendancePunchesRaw = async (requestedDate?: string): Promise<{ attendanceDate: string; punches: LiveAttendancePunch[] }> => {
  const attendanceDate = await resolveLiveAttendanceDate(requestedDate);
  const pool = getPool();

  try {
    const [rows] = await pool.query<RawPunchRow[]>(
      `
      SELECT
        CONCAT(e.L_UID, '-', e.C_Date, '-', e.C_Time, '-', e.L_TID, '-', e.L_Mode, '-', e.L_MatchingType) AS punchId,
        e.L_UID AS uid,
        COALESCE(NULLIF(u.C_Unique, ''), NULLIF(e.C_Unique, ''), CAST(e.L_UID AS CHAR)) AS uniqueCode,
        COALESCE(NULLIF(e.C_Name, ''), NULLIF(u.C_Name, ''), CONCAT('Employee ', e.L_UID)) AS employeeName,
        e.C_Date AS punchDate,
        e.C_Time AS punchTime,
        e.L_TID AS terminalId,
        COALESCE(NULLIF(t.C_Name, ''), 'Biometric Terminal') AS terminalName,
        e.L_Mode AS mode,
        e.L_MatchingType AS matchingType,
        e.L_Result AS result
      FROM tenter e
      LEFT JOIN tuser u ON u.L_ID = e.L_UID
      LEFT JOIN tterminal t ON t.L_ID = e.L_TID
      WHERE e.C_Date = ?
      ORDER BY e.L_UID, e.C_Time
      `,
      [attendanceDate],
    );

    return {
      attendanceDate: displayDate(attendanceDate),
      punches: rows.map((row, index) => {
        const employeeId = (row.uniqueCode || String(row.uid)).trim();
        return {
          id: `live-punch-${attendanceDate}-${row.uid}-${index}`,
          employeeId,
          employeeName: String(row.employeeName || `Employee ${row.uid}`),
          punchDate: displayDate(row.punchDate),
          punchTime: displayTime(row.punchTime) || '00:00',
          terminalId: row.terminalId,
          terminalName: row.terminalName || 'Biometric Terminal',
          mode: row.mode,
          matchingType: row.matchingType,
          result: row.result,
        };
      }),
    };
  } finally {
    await pool.end();
  }
};

export const readLiveAttendancePunches = async (requestedDate?: string): Promise<{ attendanceDate: string; punches: LiveAttendancePunch[] }> =>
  cachedLiveRead(`attendance-punches:${requestedDate || 'today'}`, () => readLiveAttendancePunchesRaw(requestedDate));

export const toLivePunchTimestamp = (date: string, time: string) => displayDateTime(date.replace(/-/g, ''), time.replace(':', '').padEnd(6, '0'));

export type EmployeeAttendanceSummary = {
  monthRate: number;
  lateArrivals: number;
  overtimeHours: number;
  remoteDays: number;
  records: Array<{ date: string; clockIn: string; clockOut: string; status: string; source: string }>;
};

const normalizeBiometricCode = (value: string) => value.trim().toUpperCase().replace(/_/g, '');

export async function readEmployeeAttendanceMonthSummary(employeeCodes: string[]): Promise<EmployeeAttendanceSummary> {
  const codes = [...new Set(employeeCodes.map(normalizeBiometricCode).filter(Boolean))];
  const empty: EmployeeAttendanceSummary = { monthRate: 0, lateArrivals: 0, overtimeHours: 0, remoteDays: 0, records: [] };
  if (!codes.length) return empty;

  const now = new Date();
  const monthStart = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}01`;
  const nextMonth = new Date(Date.UTC(now.getFullYear(), now.getMonth() + 1, 1));
  const monthEnd = `${nextMonth.getFullYear()}${String(nextMonth.getMonth() + 1).padStart(2, '0')}01`;

  let pool: mysql.Pool | null = null;
  try {
    pool = getPool();
    const [rows] = await pool.query<Array<RowDataPacket & { uniqueCode: string | null; punchDate: string; firstPunch: string | null; lastPunch: string | null; punchCount: number }>>(
      `
      SELECT
        u.C_Unique AS uniqueCode,
        punches.punchDate,
        punches.firstPunch,
        punches.lastPunch,
        punches.punchCount
      FROM tuser u
      INNER JOIN (
        SELECT L_UID, C_Date AS punchDate, MIN(C_Time) AS firstPunch, MAX(C_Time) AS lastPunch, COUNT(*) AS punchCount
        FROM tenter
        WHERE C_Date >= ? AND C_Date < ?
        GROUP BY L_UID, C_Date
      ) punches ON punches.L_UID = u.L_ID
      WHERE UPPER(REPLACE(u.C_Unique, '_', '')) IN (?)
      ORDER BY punches.punchDate DESC
      `,
      [monthStart, monthEnd, codes],
    );

    const records = rows.map((row) => {
      const schedule = scheduleForShift(resolveShift(row.firstPunch));
      const minutesLate = calculateMinutesLate(row.firstPunch, schedule.start);
      const status = resolveStatus(row.firstPunch, minutesLate);
      return {
        date: displayDate(row.punchDate),
        clockIn: displayTime(row.firstPunch) || '—',
        clockOut: row.punchCount > 1 ? displayTime(row.lastPunch) || '—' : '—',
        status,
        source: 'Biometric',
      };
    });

    let workingDaysElapsed = 0;
    for (let day = 1; day <= now.getDate(); day += 1) {
      const date = new Date(Date.UTC(now.getFullYear(), now.getMonth(), day));
      const weekday = date.getUTCDay();
      if (weekday !== 0 && weekday !== 6) workingDaysElapsed += 1;
    }

    const presentDays = records.filter((item) => item.status === 'Present' || item.status === 'Late').length;
    const lateArrivals = records.filter((item) => item.status === 'Late').length;
    const overtimeHours = rows.reduce((sum, row) => sum + calculateOvertime(row.firstPunch, row.lastPunch), 0);
    const monthRate = workingDaysElapsed ? Math.round((presentDays / workingDaysElapsed) * 1000) / 10 : 0;

    return {
      monthRate,
      lateArrivals,
      overtimeHours: Math.round(overtimeHours * 10) / 10,
      remoteDays: 0,
      records: records.slice(0, 10),
    };
  } catch {
    return empty;
  } finally {
    if (pool) await pool.end().catch(() => undefined);
  }
}

const payrollPeriodMysqlBounds = (period: string) => {
  const token = String(period || '').replace(/^per-/, '');
  const match = token.match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!year || month < 1 || month > 12) return null;
  const start = `${year}${String(month).padStart(2, '0')}01`;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const end = `${nextYear}${String(nextMonth).padStart(2, '0')}01`;
  return { start, end };
};

const registerClockedDayKeys = (map: Map<string, number>, code: string, days: number) => {
  const raw = normalizeBiometricCode(code);
  if (!raw || days <= 0) return;
  const aliases = new Set([
    raw,
    raw.replace(/^P(?=\d)/, ''),
    raw.replace(/^(IT|NYSC|L|C)(?=\d)/, ''),
  ].filter(Boolean));
  for (const key of aliases) {
    const current = map.get(key) || 0;
    if (days > current) map.set(key, days);
  }
};

/** Distinct biometric clock-in dates in [from, to] inclusive, keyed by employee unique-code aliases. */
export async function readBiometricClockedDateSetsInRange(from: string, to: string): Promise<Map<string, Set<string>>> {
  const start = String(from || '').replace(/-/g, '').slice(0, 8);
  const endInclusive = String(to || '').replace(/-/g, '').slice(0, 8);
  const empty = new Map<string, Set<string>>();
  if (!MYSQL_DATE_RE.test(start) || !MYSQL_DATE_RE.test(endInclusive)) return empty;
  const endDate = new Date(`${displayDate(endInclusive)}T12:00:00Z`);
  endDate.setUTCDate(endDate.getUTCDate() + 1);
  const endExclusive = `${endDate.getUTCFullYear()}${String(endDate.getUTCMonth() + 1).padStart(2, '0')}${String(endDate.getUTCDate()).padStart(2, '0')}`;

  const addDate = (map: Map<string, Set<string>>, code: string, date: string) => {
    const raw = normalizeBiometricCode(code);
    if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const aliases = [raw, raw.replace(/^P(?=\d)/, ''), raw.replace(/^(IT|NYSC|L|C)(?=\d)/, '')].filter(Boolean);
    for (const key of aliases) {
      const current = map.get(key) || new Set<string>();
      current.add(date);
      map.set(key, current);
    }
  };

  let pool: mysql.Pool | null = null;
  try {
    pool = getPool();
    const [rows] = await pool.query<Array<RowDataPacket & { uniqueCode: string | null; punchDate: string }>>(
      `
      SELECT
        u.C_Unique AS uniqueCode,
        punches.punchDate
      FROM tuser u
      INNER JOIN (
        SELECT L_UID, C_Date AS punchDate
        FROM tenter
        WHERE C_Date >= ? AND C_Date < ?
        GROUP BY L_UID, C_Date
      ) punches ON punches.L_UID = u.L_ID
      WHERE u.C_Unique IS NOT NULL AND LTRIM(RTRIM(u.C_Unique)) <> ''
      `,
      [start, endExclusive],
    );
    const map = new Map<string, Set<string>>();
    for (const row of rows) {
      const punch = row.punchDate as string | Date;
      const mysqlDate = punch instanceof Date
        ? `${punch.getUTCFullYear()}${String(punch.getUTCMonth() + 1).padStart(2, '0')}${String(punch.getUTCDate()).padStart(2, '0')}`
        : String(punch || '').replace(/-/g, '').slice(0, 8);
      const iso = MYSQL_DATE_RE.test(mysqlDate) ? displayDate(mysqlDate) : '';
      addDate(map, String(row.uniqueCode || ''), iso);
    }
    return map;
  } catch (error) {
    console.warn('[biometric] clocked date range unavailable', error instanceof Error ? error.message : error);
    return empty;
  } finally {
    if (pool) await pool.end().catch(() => undefined);
  }
}

/** Distinct biometric clock-in dates in a payroll month, keyed by employee unique code aliases. */
export async function readBiometricClockedDaysForPeriod(period: string): Promise<Map<string, number>> {
  const bounds = payrollPeriodMysqlBounds(period);
  const empty = new Map<string, number>();
  if (!bounds) return empty;

  let pool: mysql.Pool | null = null;
  try {
    pool = getPool();
    const [rows] = await pool.query<Array<RowDataPacket & { uniqueCode: string | null; punchDate: string }>>(
      `
      SELECT
        u.C_Unique AS uniqueCode,
        punches.punchDate
      FROM tuser u
      INNER JOIN (
        SELECT L_UID, C_Date AS punchDate
        FROM tenter
        WHERE C_Date >= ? AND C_Date < ?
        GROUP BY L_UID, C_Date
      ) punches ON punches.L_UID = u.L_ID
      WHERE u.C_Unique IS NOT NULL AND LTRIM(RTRIM(u.C_Unique)) <> ''
      `,
      [bounds.start, bounds.end],
    );

    const datesByCode = new Map<string, Set<string>>();
    for (const row of rows) {
      const code = normalizeBiometricCode(String(row.uniqueCode || ''));
      const date = displayDate(String(row.punchDate || ''));
      if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const current = datesByCode.get(code) || new Set<string>();
      current.add(date);
      datesByCode.set(code, current);
    }

    const map = new Map<string, number>();
    for (const [code, dates] of datesByCode) {
      registerClockedDayKeys(map, code, dates.size);
    }
    return map;
  } catch (error) {
    console.warn('[Biometric] Clocked-days lookup skipped:', error instanceof Error ? error.message : error);
    return empty;
  } finally {
    if (pool) await pool.end().catch(() => undefined);
  }
}
