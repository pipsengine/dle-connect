import sql from 'mssql';
import { getDleEnterpriseDbPool } from '@/lib/dle-enterprise-db';
import {
  approvalLabelFor,
  buildLabourReport,
  type LabourAdjustment,
  type LabourRateCard,
  type LabourSourceLine,
  type LockedLabourSnapshot,
  type PmState,
} from '@/lib/project-labour-cost';
import { PAYROLL_MULTIPLIERS, payrollDayRateCard } from '@/lib/project-labour-rate-sources';
import type { ProjectLabourActual } from '@/lib/projects-engineering/payment-cost';
import { postedThroughFromPeriods, summarizeProjectLabourActuals } from '@/lib/projects-engineering/project-labour-actuals';

const CACHE_MS = 60_000;
const MONTHLY_WORKING_DAYS = 22;

let cached: { at: number; rows: ProjectLabourActual[] } | null = null;
let inflight: Promise<ProjectLabourActual[]> | null = null;

const text = (value: unknown) => String(value ?? '').trim();
const dateOnly = (value: unknown) => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const raw = text(value);
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : '';
};
const num = (value: unknown) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const optionalRows = async (work: () => Promise<unknown>) => {
  try {
    const result = await work() as { recordset?: Array<Record<string, unknown>> };
    return { recordset: result.recordset || [] };
  } catch {
    return { recordset: [] as Array<Record<string, unknown>> };
  }
};

const rateCard = (row: Record<string, unknown>): LabourRateCard | null => {
  const employeeCode = text(row.code);
  const currency = text(row.pay_currency).toUpperCase() || 'NGN';
  const day = payrollDayRateCard({
    employeeCode,
    ratePerDay: row.rate_per_day == null ? null : num(row.rate_per_day),
    currency,
  });
  if (day) return day;
  if (currency !== 'NGN') return null;
  const hourly = num(row.rate_per_hour);
  if (hourly > 0) {
    return payrollDayRateCard({ employeeCode, ratePerDay: hourly * 8, currency: 'NGN' });
  }
  const monthly = num(row.period_salary) || num(row.basic_salary);
  if (monthly <= 0) return null;
  return {
    employeeCode: employeeCode.toUpperCase(),
    method: 'monthly',
    rateVersion: 'Payroll monthly salary',
    effectiveFrom: '',
    currency: 'NGN',
    amount: monthly,
    workingDays: MONTHLY_WORKING_DAYS,
    standardHours: 8,
    multipliers: { ...PAYROLL_MULTIPLIERS },
  };
};

const readPostedPeriods = async (pool: sql.ConnectionPool) => {
  const periods = new Set<string>();
  const journals = await optionalRows(() => pool.request().query(`
    SELECT DISTINCT LEFT(LTRIM(RTRIM([period_code])), 7) AS period
    FROM [hris].[PayrollJournals]
    WHERE [status] IN (N'Posted', N'Published', N'Closed')
  `));
  for (const row of journals.recordset) {
    const period = text(row.period);
    if (period) periods.add(period);
  }
  const runs = await optionalRows(() => pool.request().query(`
    SELECT DISTINCT LEFT(LTRIM(RTRIM([period_code])), 7) AS period
    FROM [hris].[PayrollRuns]
    WHERE JSON_VALUE([run_json], '$.status') IN (N'Released', N'Locked', N'Posted', N'Published', N'Closed')
      OR NULLIF(JSON_VALUE([run_json], '$.payslipsGeneratedAt'), N'') IS NOT NULL
      OR NULLIF(JSON_VALUE([run_json], '$.postedAt'), N'') IS NOT NULL
      OR NULLIF(JSON_VALUE([run_json], '$.releasedAt'), N'') IS NOT NULL
  `));
  for (const row of runs.recordset) {
    const period = text(row.period);
    if (period) periods.add(period);
  }
  return postedThroughFromPeriods(periods);
};

const readActuals = async (): Promise<ProjectLabourActual[]> => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) return [];
  const postedThrough = await readPostedPeriods(pool);

  const holidays = await optionalRows(() => pool.request().query(`
    SELECT CONVERT(varchar(10), [HolidayDate], 23) AS HolidayDate
    FROM [tsmgmt].[PublicHolidays]
    WHERE [Status] = N'Active' AND ISNULL([TimesheetApplicable], 1) = 1
  `));
  const holidayDates = holidays.recordset.map((row) => dateOnly(row.HolidayDate)).filter(Boolean);

  const source = await pool.request().query(`
    SELECT a.[Id] AS AllocationId, a.[ProjectCode], a.[ProjectName], a.[RegularHours], a.[OvtHours], a.[Activity], a.[ChargeCode],
      l.[EmployeeCode], l.[EmployeeName], l.[LocationName], l.[WorkCenterName], l.[AttendanceStatus], l.[NightSession],
      t.[Id] AS TimesheetId, t.[ReferenceCode], t.[PeriodId], t.[WorkDate], t.[SupervisorName], t.[ShiftLabel], t.[Status], t.[DayKind],
      v.department, v.employment_type,
      s.[RegularHours] AS SnapRegular, s.[OvtHours] AS SnapOvt, s.[NightSession] AS SnapNight,
      s.[RegularCost], s.[OvtCost], s.[NightLabour], s.[NightAllowance] AS SnapAllowance, s.[OtherAllowance], s.[TotalCost], s.[RateVersion] AS SnapRate, s.[Method] AS SnapMethod
    FROM [tsmgmt].[TimesheetAllocations] a
    INNER JOIN [tsmgmt].[TimesheetEntryLines] l ON l.[Id] = a.[LineId]
    INNER JOIN [tsmgmt].[Timesheets] t ON t.[Id] = l.[TimesheetId]
    OUTER APPLY (
      SELECT TOP 1 v.department, v.employment_type
      FROM [hris].[EmployeeMasterView] v
      WHERE v.employee_code = l.[EmployeeCode]
    ) v
    LEFT JOIN [tsmgmt].[LabourCostSnapshots] s ON s.[AllocationId] = a.[Id]
    WHERE ISNULL(a.[RegularHours], 0) > 0 OR ISNULL(a.[OvtHours], 0) > 0 OR ISNULL(l.[NightSession], 0) = 1
  `);

  const approval = await optionalRows(() => pool.request().query(`
    SELECT [TimesheetId], [ProjectCode],
      SUM(CASE WHEN [Status] = N'Approved' THEN 1 ELSE 0 END) AS ApprovedCount,
      SUM(CASE WHEN [Status] = N'Pending' THEN 1 ELSE 0 END) AS PendingCount
    FROM [tsmgmt].[ApprovalItems]
    WHERE [Stage] = N'Project Manager' AND [Status] <> N'Superseded'
    GROUP BY [TimesheetId], [ProjectCode]
  `));
  const pmState = new Map<string, PmState>();
  for (const row of approval.recordset) {
    const approvedCount = num(row.ApprovedCount);
    const pendingCount = num(row.PendingCount);
    const state: PmState = pendingCount > 0 && approvedCount > 0 ? 'partial' : pendingCount > 0 ? 'pending' : approvedCount > 0 ? 'approved' : 'none';
    pmState.set(`${text(row.TimesheetId)}|${text(row.ProjectCode).toUpperCase()}`, state);
  }

  const payrollRows = await optionalRows(() => pool.request().query(`
    SELECT code, rate_per_day, rate_per_hour, period_salary, basic_salary, pay_currency FROM (
      SELECT UPPER(LTRIM(RTRIM(v.employee_code))) AS code, p.rate_per_day, p.rate_per_hour, p.period_salary, p.basic_salary, p.pay_currency,
        ROW_NUMBER() OVER (PARTITION BY UPPER(LTRIM(RTRIM(v.employee_code))) ORDER BY p.modified_at DESC, p.created_at DESC) AS rn
      FROM [hris].[EmployeePayrollSetup] p
      INNER JOIN (SELECT DISTINCT employee_id, employee_code FROM [hris].[EmployeeMasterView]) v ON v.employee_id = p.employee_id
      WHERE ISNULL(v.employee_code, N'') <> N''
    ) ranked WHERE rn = 1
  `));
  const rateSource = payrollRows.recordset.length ? payrollRows : await pool.request().query(`
    SELECT code, rate_per_day, pay_currency FROM (
      SELECT UPPER(LTRIM(RTRIM(v.employee_code))) AS code, p.rate_per_day, p.pay_currency,
        ROW_NUMBER() OVER (PARTITION BY UPPER(LTRIM(RTRIM(v.employee_code))) ORDER BY p.modified_at DESC, p.created_at DESC) AS rn
      FROM [hris].[EmployeePayrollSetup] p
      INNER JOIN (SELECT DISTINCT employee_id, employee_code FROM [hris].[EmployeeMasterView]) v ON v.employee_id = p.employee_id
      WHERE ISNULL(v.employee_code, N'') <> N''
    ) ranked WHERE rn = 1
  `);
  const rates = (rateSource.recordset || []).map(rateCard).filter((card): card is LabourRateCard => card != null);

  const adjustmentRows = await optionalRows(() => pool.request().query(`SELECT * FROM [tsmgmt].[LabourCostAdjustments]`));
  const adjustments: LabourAdjustment[] = adjustmentRows.recordset.map((row) => ({
    id: text(row.Id),
    allocationId: text(row.AllocationId),
    projectCode: text(row.ProjectCode),
    employeeCode: text(row.EmployeeCode),
    workDate: dateOnly(row.WorkDate),
    component: text(row.Component),
    originalKobo: Math.round(num(row.OriginalAmount) * 100),
    correctedKobo: Math.round(num(row.CorrectedAmount) * 100),
    reason: text(row.Reason),
    requestedBy: text(row.RequestedBy),
    approvedBy: text(row.ApprovedBy),
    at: row.CreatedAt ? new Date(String(row.CreatedAt)).toISOString() : '',
  }));

  const lines: LabourSourceLine[] = [];
  const locked: LockedLabourSnapshot[] = [];
  for (const row of source.recordset || []) {
    const projectCode = text(row.ProjectCode).toUpperCase();
    const allocationId = text(row.AllocationId);
    lines.push({
      allocationId,
      timesheetId: text(row.TimesheetId),
      reference: text(row.ReferenceCode),
      periodId: text(row.PeriodId),
      workDate: dateOnly(row.WorkDate),
      employeeCode: text(row.EmployeeCode),
      employeeName: text(row.EmployeeName),
      employeeType: text(row.employment_type),
      department: text(row.department),
      supervisor: text(row.SupervisorName),
      location: text(row.LocationName),
      workCenter: text(row.WorkCenterName),
      projectCode,
      projectName: text(row.ProjectName) || projectCode,
      projectManager: '',
      projectManagerCode: '',
      shift: text(row.ShiftLabel) || 'Day',
      regularHours: num(row.RegularHours),
      ovtHours: num(row.OvtHours),
      nightSession: Boolean(row.NightSession),
      attendanceStatus: text(row.AttendanceStatus),
      timesheetStatus: text(row.Status),
      pmState: pmState.get(`${text(row.TimesheetId)}|${projectCode}`) || 'none',
      activity: text(row.Activity),
      chargeCode: text(row.ChargeCode),
      recordedDayKind: text(row.DayKind),
    });
    if (row.SnapRegular != null || row.SnapRate) {
      locked.push({
        allocationId,
        regularHours: num(row.SnapRegular),
        ovtHours: num(row.SnapOvt),
        nightSession: Boolean(row.SnapNight),
        regularCostKobo: row.RegularCost == null ? null : Math.round(num(row.RegularCost) * 100),
        ovtCostKobo: row.OvtCost == null ? null : Math.round(num(row.OvtCost) * 100),
        nightLabourKobo: row.NightLabour == null ? null : Math.round(num(row.NightLabour) * 100),
        nightAllowanceKobo: row.SnapAllowance == null ? null : Math.round(num(row.SnapAllowance) * 100),
        otherAllowanceKobo: row.OtherAllowance == null ? null : Math.round(num(row.OtherAllowance) * 100),
        totalKobo: row.TotalCost == null ? null : Math.round(num(row.TotalCost) * 100),
        rateVersion: text(row.SnapRate),
        method: text(row.SnapMethod),
      });
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const report = buildLabourReport({
    lines,
    holidays: holidayDates,
    rates,
    locked,
    adjustments,
    periodStart: '2000-01-01',
    periodEnd: today,
    asOf: today,
  });
  return summarizeProjectLabourActuals(
    report.lines.map((line) => ({
      projectCode: line.projectCode,
      employeeCode: line.employeeCode,
      workDate: line.workDate,
      approval: approvalLabelFor(line.timesheetStatus, line.pmState),
      uniqueHours: line.uniqueHours,
      totalCostKobo: line.totalCostKobo,
    })),
    postedThrough,
  );
};

/** Payroll labour already generated or posted, split onto the projects those hours were booked to. */
export const loadProjectLabourActuals = async () => {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.rows;
  if (!inflight) {
    inflight = readActuals()
      .then((rows) => {
        cached = { at: Date.now(), rows };
        return rows;
      })
      .catch((error) => {
        console.error('[project-labour] actuals failed', error);
        return cached?.rows || [];
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
};
