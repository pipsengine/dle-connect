import sql from 'mssql';
import { getDleEnterpriseDbPool } from '@/lib/dle-enterprise-db';
import { payrollDayRateCard } from '@/lib/project-labour-rate-sources';
import {
  approvalLabelFor,
  buildLabourReport,
  type LabourAdjustment,
  type LabourBudget,
  type LabourRateCard,
  type LabourSourceLine,
  type LockedLabourSnapshot,
  type PmState,
} from '@/lib/project-labour-cost';
import { canonicalProjectCode } from '@/lib/timesheet-entry-shared';
import { isActiveMailboxUser } from '@/lib/project-man-hours/access';
import type { DeliveryMeta, ReportRecipient } from '@/lib/project-man-hours/dispatch';
import type { Allocation, Filters, Plan } from '@/lib/project-man-hours/report';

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
const label = (value: unknown) => text(value) || 'Unclassified';
const keyOf = (value: unknown) => text(value).toUpperCase().replace(/[^A-Z0-9]+/g, '');

const SOURCE_SQL = `
SELECT a.[Id] AS AllocationId, a.[ProjectCode], a.[ProjectName], a.[RegularHours], a.[OvtHours], a.[Activity], a.[ChargeCode],
  l.[EmployeeCode], l.[EmployeeName], l.[LocationName], l.[WorkCenterName], l.[AttendanceStatus], l.[NightSession],
  t.[Id] AS TimesheetId, t.[ReferenceCode], t.[PeriodId], CONVERT(varchar(10), t.[WorkDate], 23) AS WorkDate,
  t.[SupervisorName], t.[ShiftLabel], t.[Status], t.[DayKind], t.[WorkCenterName] AS HeaderWorkCenter,
  v.department,
  s.[RegularHours] AS SnapRegular, s.[OvtHours] AS SnapOvt, s.[NightSession] AS SnapNight,
  s.[RegularCost], s.[OvtCost], s.[NightLabour], s.[NightAllowance] AS SnapAllowance, s.[OtherAllowance], s.[TotalCost],
  s.[RateVersion] AS SnapRate, s.[Method] AS SnapMethod
FROM [tsmgmt].[TimesheetAllocations] a
INNER JOIN [tsmgmt].[TimesheetEntryLines] l ON l.[Id] = a.[LineId]
INNER JOIN [tsmgmt].[Timesheets] t ON t.[Id] = l.[TimesheetId]
OUTER APPLY (
  SELECT TOP 1 v.department
  FROM [hris].[EmployeeMasterView] v
  WHERE v.employee_code = l.[EmployeeCode]
) v
LEFT JOIN [tsmgmt].[LabourCostSnapshots] s ON s.[AllocationId] = a.[Id]
WHERE (@From IS NULL OR t.[WorkDate] >= @From)
  AND (@To IS NULL OR t.[WorkDate] <= @To)
  AND (ISNULL(a.[RegularHours], 0) > 0 OR ISNULL(a.[OvtHours], 0) > 0 OR ISNULL(l.[NightSession], 0) = 1)
`;

const SOURCE_SQL_WITHOUT_DIRECTORY = SOURCE_SQL.replace(/OUTER APPLY \([\s\S]*?\) v/, "OUTER APPLY (SELECT CAST(N'' AS nvarchar(180)) AS department) v");

type StagedLine = LabourSourceLine & { stage: string; origin: string };

const stageForPortal = (status: string, pmState: PmState) => {
  if (text(status).toLowerCase() === 'consolidation') return 'Consolidation';
  return approvalLabelFor(status, pmState);
};

const hrisStage = (status: string) => {
  const normalized = text(status).replace(/[\s-]+/g, '_');
  const map: Record<string, string> = {
    Draft: 'Draft',
    Submitted: 'Submitted',
    Supervisor_Reviewed: 'Supervisor Approved',
    Project_Manager_Reviewed: 'PM Approved',
    Cost_Control_Reviewed: 'Cost Control Approved',
    GM_Operations_Reviewed: 'Consolidation',
    HR_Reviewed: 'Consolidation',
    HR_Acknowledged: 'HR Approved',
    Project_Control_Reviewed: 'Cost Control Approved',
    Approved: 'HR Approved',
    Locked: 'Payroll Posted',
    Rejected: 'Returned',
    Returned: 'Returned',
  };
  return map[normalized] || map[normalized.toLowerCase()] || 'Draft';
};

let cache: { key: string; at: number; rows: Allocation[]; plans: Plan[]; holidays: string[]; months: string[] } | null = null;
let monthCache: { at: number; months: string[] } | null = null;
const CACHE_MS = 20_000;

const pool = async () => {
  const connection = await getDleEnterpriseDbPool();
  if (!connection) throw new Error('DLE Enterprise database is not configured.');
  return connection;
};

const rowsFrom = async (work: () => Promise<{ recordset?: ReadonlyArray<Record<string, unknown>> }>) => {
  try {
    const result = await work();
    return [...(result.recordset || [])];
  } catch {
    return [] as Array<Record<string, unknown>>;
  }
};

const rowsFromFirst = async (attempts: Array<() => Promise<{ recordset?: ReadonlyArray<Record<string, unknown>> }>>) => {
  for (const attempt of attempts) {
    try {
      const result = await attempt();
      return [...(result.recordset || [])];
    } catch {
      // The next statement is the fallback when a column or table is absent.
    }
  }
  return [] as Array<Record<string, unknown>>;
};

const bindDates = (request: sql.Request, from: string, to: string) => {
  request.input('From', sql.Date, from || null);
  request.input('To', sql.Date, to || null);
  return request;
};

async function portalLines(connection: sql.ConnectionPool, from: string, to: string) {
  const run = (statement: string) => bindDates(connection.request(), from, to).query(statement);
  let source: { recordset?: Array<Record<string, unknown>> };
  try {
    source = await run(SOURCE_SQL);
  } catch {
    source = await run(SOURCE_SQL_WITHOUT_DIRECTORY);
  }
  const approvalRows = await rowsFrom(() => bindDates(connection.request(), from, to).query(`
    SELECT [TimesheetId], [ProjectCode],
      SUM(CASE WHEN [Status] = N'Approved' THEN 1 ELSE 0 END) AS ApprovedCount,
      SUM(CASE WHEN [Status] = N'Pending' THEN 1 ELSE 0 END) AS PendingCount
    FROM [tsmgmt].[ApprovalItems]
    WHERE [Stage] = N'Project Manager' AND [Status] <> N'Superseded'
      AND (@From IS NULL OR [WorkDate] >= @From) AND (@To IS NULL OR [WorkDate] <= @To)
    GROUP BY [TimesheetId], [ProjectCode]
  `));
  const pmState = new Map<string, PmState>();
  for (const row of approvalRows) {
    const approvedCount = num(row.ApprovedCount);
    const pendingCount = num(row.PendingCount);
    const state: PmState = pendingCount > 0 && approvedCount > 0 ? 'partial' : pendingCount > 0 ? 'pending' : approvedCount > 0 ? 'approved' : 'none';
    pmState.set(`${text(row.TimesheetId)}|${text(row.ProjectCode).toUpperCase()}`, state);
  }
  const managers = await projectManagers(connection);
  const lines: StagedLine[] = [];
  const locked: LockedLabourSnapshot[] = [];
  for (const row of source.recordset || []) {
    const projectCode = canonicalProjectCode(text(row.ProjectCode));
    if (!projectCode) continue;
    const allocationId = text(row.AllocationId);
    const manager = managers.get(projectCode);
    const state = pmState.get(`${text(row.TimesheetId)}|${projectCode}`) || 'none';
    lines.push({
      allocationId,
      timesheetId: text(row.TimesheetId),
      reference: text(row.ReferenceCode),
      periodId: text(row.PeriodId),
      workDate: dateOnly(row.WorkDate),
      employeeCode: text(row.EmployeeCode).toUpperCase(),
      employeeName: text(row.EmployeeName),
      employeeType: '',
      department: text(row.department),
      supervisor: text(row.SupervisorName),
      location: text(row.LocationName) || text(row.WorkCenterName),
      workCenter: text(row.WorkCenterName) || text(row.HeaderWorkCenter),
      projectCode,
      projectName: text(row.ProjectName) || manager?.name || projectCode,
      projectManager: manager?.manager || '',
      projectManagerCode: manager?.code || '',
      shift: text(row.ShiftLabel) || 'Day',
      regularHours: num(row.RegularHours),
      ovtHours: num(row.OvtHours),
      nightSession: Boolean(row.NightSession),
      attendanceStatus: text(row.AttendanceStatus),
      timesheetStatus: text(row.Status),
      pmState: state,
      activity: text(row.Activity),
      chargeCode: text(row.ChargeCode),
      recordedDayKind: text(row.DayKind),
      stage: stageForPortal(text(row.Status), state),
      origin: 'timesheet-management',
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
  return { lines, locked };
}

async function legacyLines(from: string, to: string, covered: Set<string>) {
  const { readTimesheetData, normalizeTimesheetStatus } = await import('@/lib/timesheet-entry-store');
  const data = await readTimesheetData({ softFail: true }).catch(() => ({ headers: [], lines: [] }));
  const headers = new Map(data.headers.map((header) => [header.id, header]));
  const lines: StagedLine[] = [];
  for (const line of data.lines) {
    const header = headers.get(line.headerId);
    if (!header) continue;
    const status = hrisStage(normalizeTimesheetStatus(header.status));
    if (status === 'Returned') continue;
    const workDate = dateOnly(header.timesheetDate);
    if (!workDate) continue;
    if (from && workDate < from) continue;
    if (to && workDate > to) continue;
    const person = text(line.employeeNo || line.employeeId).toUpperCase();
    if (!person) continue;
    for (const allocation of line.projectAllocations || []) {
      const project = canonicalProjectCode(allocation.projectCode);
      const hours = num(allocation.hours);
      if (!project || hours <= 0) continue;
      const coveredKey = `${person}|${workDate}|${project}`;
      if (covered.has(coveredKey)) continue;
      const night = /night/i.test(text(header.shiftLabel));
      lines.push({
        allocationId: `hris:${header.id}:${line.id}:${project}`,
        timesheetId: header.id,
        reference: header.id,
        periodId: text(header.periodId),
        workDate,
        employeeCode: person,
        employeeName: text(line.employeeName) || person,
        employeeType: '',
        department: '',
        supervisor: text(header.supervisorName),
        location: text(header.locationName) || text(header.workCenterName),
        workCenter: text(header.workCenterName),
        projectCode: project,
        projectName: text(allocation.projectName) || project,
        projectManager: '',
        projectManagerCode: '',
        shift: night ? 'Night' : text(header.shiftLabel) || 'Day',
        regularHours: hours,
        ovtHours: 0,
        nightSession: night,
        attendanceStatus: '',
        timesheetStatus: 'Submitted',
        pmState: status === 'PM Approved' ? 'approved' : 'none',
        activity: text(allocation.taskName),
        chargeCode: text(allocation.taskName),
        stage: status,
        origin: 'hris',
      });
    }
  }
  return lines;
}

async function projectManagers(connection: sql.ConnectionPool) {
  const columns = `[ProjectCode], [ProjectName], [ProjectManagerName], [ProjectManagerEmployeeCode], [ProjectManagerUsername], [ActualProgress]`;
  const managerRows = await rowsFromFirst([
    () => connection.request().query(`SELECT ${columns} FROM [pm].[Projects] WHERE ISNULL([IsDeleted], 0) = 0`),
    () => connection.request().query(`SELECT ${columns} FROM [pm].[Projects]`),
  ]);
  const managers = new Map<string, { manager: string; code: string; username: string; name: string; progress: number | null }>();
  for (const row of managerRows) {
    const code = canonicalProjectCode(text(row.ProjectCode));
    if (!code) continue;
    managers.set(code, {
      manager: text(row.ProjectManagerName),
      code: text(row.ProjectManagerEmployeeCode),
      username: text(row.ProjectManagerUsername),
      name: text(row.ProjectName),
      progress: row.ActualProgress == null ? null : num(row.ActualProgress),
    });
  }
  return managers;
}

async function plansFor(connection: sql.ConnectionPool, managers: Map<string, { progress: number | null; name?: string; manager?: string }>) {
  const budgetRows = await rowsFrom(() => connection.request().query(`SELECT [ProjectCode], [BudgetedHours] FROM [pm].[ManHourBudgets]`));
  const labourRows = await rowsFrom(() => connection.request().query(`SELECT [ProjectCode], [LabourBudget] FROM [tsmgmt].[ProjectLabourBudgets]`));
  const hours = new Map<string, number>();
  for (const row of budgetRows) hours.set(canonicalProjectCode(text(row.ProjectCode)), num(row.BudgetedHours));
  const money = new Map<string, number>();
  for (const row of labourRows) money.set(canonicalProjectCode(text(row.ProjectCode)), num(row.LabourBudget));
  const codes = new Set<string>([...managers.keys(), ...hours.keys(), ...money.keys()]);
  const plans: Plan[] = [];
  for (const project of codes) {
    if (!project) continue;
    const bookedHours = hours.get(project) ?? 0;
    const labourNaira = money.get(project) ?? 0;
    const progress = managers.get(project)?.progress;
    const profile = managers.get(project);
    plans.push({
      project,
      name: profile && 'name' in profile ? text((profile as { name?: string }).name) : '',
      manager: profile && 'manager' in profile ? text((profile as { manager?: string }).manager) : '',
      hours: bookedHours > 0 ? bookedHours : null,
      progress: progress == null ? null : Math.min(1, Math.max(0, progress / 100)),
      costKobo: labourNaira > 0 ? Math.round(labourNaira * 100) : null,
      etcKobo: null,
    });
  }
  return plans;
}

async function rateCards(connection: sql.ConnectionPool) {
  const payrollRows = await rowsFrom(() => connection.request().query(`
    SELECT code, rate_per_day, pay_currency FROM (
      SELECT UPPER(LTRIM(RTRIM(v.employee_code))) AS code, p.rate_per_day, p.pay_currency,
        ROW_NUMBER() OVER (PARTITION BY UPPER(LTRIM(RTRIM(v.employee_code))) ORDER BY p.modified_at DESC, p.created_at DESC) AS rn
      FROM [hris].[EmployeePayrollSetup] p
      INNER JOIN (SELECT DISTINCT employee_id, employee_code FROM [hris].[EmployeeMasterView]) v ON v.employee_id = p.employee_id
      WHERE ISNULL(v.employee_code, N'') <> N''
    ) ranked WHERE rn = 1
  `));
  return payrollRows
    .map((row) => payrollDayRateCard({ employeeCode: text(row.code), ratePerDay: row.rate_per_day == null ? null : num(row.rate_per_day), currency: text(row.pay_currency) }))
    .filter((card): card is LabourRateCard => card != null);
}

async function adjustmentsFor(connection: sql.ConnectionPool, from: string, to: string) {
  const adjustmentRows = await rowsFrom(() => bindDates(connection.request(), from, to).query(`
    SELECT * FROM [tsmgmt].[LabourCostAdjustments]
    WHERE (@From IS NULL OR [WorkDate] >= @From) AND (@To IS NULL OR [WorkDate] <= @To)
  `));
  return adjustmentRows.map((row): LabourAdjustment => ({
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
}

function toAllocations(lines: StagedLine[], rates: LabourRateCard[], locked: LockedLabourSnapshot[], holidays: string[], adjustments: LabourAdjustment[], budgets: LabourBudget[]) {
  try {
    const report = buildLabourReport({ lines, rates, locked, holidays, adjustments, budgets });
    const staged = new Map(lines.map((line) => [line.allocationId, line]));
    const rows: Allocation[] = [];
    const seen = new Set<string>();
    for (const line of report.lines) {
      const source = staged.get(line.allocationId);
      if (!source || seen.has(line.allocationId)) continue;
      seen.add(line.allocationId);
      const reg = Math.max(0, num(line.regularHours));
      const ovt = Math.max(0, num(line.ovtHours));
      if (reg + ovt <= 0) continue;
      const night = /night/i.test(line.shift) || line.nightSession ? reg + ovt : 0;
      const cost = line.totalCostKobo == null ? null : Math.round(line.totalCostKobo);
      rows.push({
        id: line.allocationId,
        person: line.employeeCode.toUpperCase(),
        employee: text(line.employeeName) || line.employeeCode,
        project: line.projectCode,
        trade: label(line.department || line.activity),
        date: line.workDate,
        period: label(line.periodId) === 'Unclassified' ? '' : text(line.periodId),
        supervisor: label(line.supervisor),
        location: label(line.location),
        workCenter: label(source.workCenter || line.workCenter),
        wbs: label(line.chargeCode || line.activity),
        status: source.stage,
        reg,
        ovt,
        night,
        costKobo: cost != null && Number.isSafeInteger(cost) ? cost : null,
        reference: text(line.reference),
        timesheetId: text(line.timesheetId),
        source: source.origin,
        projectName: text(line.projectName) || line.projectCode,
        manager: text(line.projectManager),
      });
    }
    return rows;
  } catch (error) {
    console.warn('[project-man-hours] Labour pricing was skipped.', error instanceof Error ? error.message : error);
    return lines.map((line) => {
      const reg = Math.max(0, num(line.regularHours));
      const ovt = Math.max(0, num(line.ovtHours));
      return {
        id: line.allocationId,
        person: line.employeeCode.toUpperCase(),
        employee: text(line.employeeName) || line.employeeCode,
        project: line.projectCode,
        trade: label(line.department || line.activity),
        date: line.workDate,
        period: text(line.periodId),
        supervisor: label(line.supervisor),
        location: label(line.location),
        workCenter: label(line.workCenter),
        wbs: label(line.chargeCode || line.activity),
        status: line.stage,
        reg,
        ovt,
        night: /night/i.test(line.shift) || line.nightSession ? reg + ovt : 0,
        costKobo: null,
        reference: text(line.reference),
        timesheetId: text(line.timesheetId),
        source: line.origin,
        projectName: text(line.projectName) || line.projectCode,
        manager: text(line.projectManager),
      } satisfies Allocation;
    }).filter((row) => row.reg + row.ovt > 0);
  }
}

async function reportingMonths(connection: sql.ConnectionPool) {
  if (monthCache && Date.now() - monthCache.at < 5 * 60_000) return monthCache.months;
  const rows = await rowsFrom(() => connection.request().query(`
    SELECT DISTINCT CONVERT(char(7), [WorkDate], 23) AS MonthKey
    FROM [tsmgmt].[Timesheets]
    WHERE [WorkDate] IS NOT NULL
  `));
  const months = [...new Set(rows.map((row) => text(row.MonthKey)).filter((key) => /^\d{4}-\d{2}$/.test(key)))].sort();
  if (months.length) monthCache = { at: Date.now(), months };
  return months;
}

export async function loadManHourModel(input: { from?: string; to?: string; fresh?: boolean } = {}) {
  const from = dateOnly(input.from);
  const to = dateOnly(input.to);
  const key = `${from}|${to}`;
  if (!input.fresh && cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache;
  const connection = await pool();
  const months = await reportingMonths(connection);
  const holidayRows = await rowsFrom(() => connection.request().query(`
    SELECT CONVERT(varchar(10), [HolidayDate], 23) AS HolidayDate
    FROM [tsmgmt].[PublicHolidays]
    WHERE [Status] = N'Active' AND ISNULL([TimesheetApplicable], 1) = 1
  `));
  const holidays = holidayRows.map((row) => dateOnly(row.HolidayDate)).filter(Boolean);
  const portal = await portalLines(connection, from, to);
  const covered = new Set(portal.lines.map((line) => `${line.employeeCode}|${line.workDate}|${line.projectCode}`));
  const legacy = await legacyLines(from, to, covered);
  const centres = await workCentreDirectory(connection);
  assignWorkCentres([...portal.lines, ...legacy], centres);
  const managers = await projectManagers(connection);
  const plans = await plansFor(connection, managers);
  const budgets: LabourBudget[] = plans.map((plan) => ({
    projectCode: plan.project,
    labourBudgetKobo: plan.costKobo ?? null,
    plannedHours: plan.hours ?? null,
  }));
  const rows = toAllocations(
    [...portal.lines, ...legacy],
    await rateCards(connection),
    portal.locked,
    holidays,
    await adjustmentsFor(connection, from, to),
    budgets,
  );
  cache = { key, at: Date.now(), rows, plans, holidays, months };
  return cache;
}

type CrewCentre = { code: string; name: string; from: string; to: string; temporary: boolean };

async function workCentreDirectory(connection: sql.ConnectionPool) {
  const masterRows = await rowsFrom(() => connection.request().query(`
    SELECT [Name] FROM [hris].[TimesheetWorkCenters] WHERE [Status] = N'Active' AND ISNULL([Name], N'') <> N''
  `));
  const masters = new Map<string, string>();
  for (const row of masterRows) {
    const name = text(row.Name);
    if (name) masters.set(name.toLowerCase(), name);
  }
  const jobRows = await rowsFrom(() => connection.request().query(`
    SELECT v.employee_code AS EmployeeCode, j.work_center AS WorkCenter
    FROM [hris].[EmployeeMasterView] v
    INNER JOIN [hris].[EmployeeJobInfo] j ON j.employee_id = v.employee_id
    WHERE ISNULL(j.work_center, N'') <> N''
  `));
  const jobs = new Map<string, string>();
  for (const row of jobRows) {
    const code = text(row.EmployeeCode).toUpperCase();
    const centre = text(row.WorkCenter);
    if (code && centre) jobs.set(code, centre);
  }
  const crewRows = await rowsFrom(() => connection.request().query(`
    SELECT [EmployeeCode], [WorkCenterName], [AssignmentType],
      CONVERT(varchar(10), [EffectiveFrom], 23) AS EffectiveFrom,
      CONVERT(varchar(10), [EffectiveTo], 23) AS EffectiveTo
    FROM [tsmgmt].[CrewAssignments]
    WHERE [Status] = N'Active' AND ISNULL([WorkCenterName], N'') <> N''
  `));
  const crews: CrewCentre[] = crewRows.map((row) => ({
    code: text(row.EmployeeCode).toUpperCase(),
    name: text(row.WorkCenterName),
    from: dateOnly(row.EffectiveFrom),
    to: dateOnly(row.EffectiveTo),
    temporary: /temporary/i.test(text(row.AssignmentType)),
  }));
  return { masters, jobs, crews };
}

const knownCentre = (value: string, masters: Map<string, string>) => masters.get(text(value).toLowerCase()) || '';

const crewCentreOn = (crews: CrewCentre[], employee: string, date: string) => {
  const matches = crews.filter((row) => row.code === employee && row.from && row.from <= date && (!row.to || row.to >= date));
  matches.sort((left, right) => Number(right.temporary) - Number(left.temporary) || right.from.localeCompare(left.from));
  return matches[0]?.name || '';
};

function projectCentre(line: StagedLine, masters: Map<string, string>) {
  const project = line.projectCode.toLowerCase();
  const location = line.location.toLowerCase();
  if (!project || !location) return '';
  const parts = location.split(/[^a-z0-9]+/).filter((part) => part.length > 2);
  const hits = [...masters.values()].filter((name) => {
    const key = name.toLowerCase();
    return key.includes(project) && parts.some((part) => key.includes(part));
  });
  return hits.length === 1 ? hits[0] : '';
}

function assignWorkCentres(lines: StagedLine[], directory: { masters: Map<string, string>; jobs: Map<string, string>; crews: CrewCentre[] }) {
  for (const line of lines) {
    const employee = line.employeeCode.toUpperCase();
    const recorded = knownCentre(line.workCenter, directory.masters);
    const fromCrew = knownCentre(crewCentreOn(directory.crews, employee, line.workDate), directory.masters);
    const fromJob = knownCentre(directory.jobs.get(employee) || '', directory.masters);
    line.workCenter = recorded || fromCrew || fromJob || projectCentre(line, directory.masters);
  }
}

const activeUser = (status: string) => isActiveMailboxUser(status);

const isCostControlAccount = (roles: string[], permissions: string[]) => {
  if (roles.some((role) => /cost control/i.test(role))) return true;
  return permissions.filter((permission) => permission !== '*').some((permission) => /COST_CONTROL|operations\.cost-control/i.test(permission));
};

export async function reportRecipients(date: string): Promise<ReportRecipient[]> {
  void date;
  const connection = await pool();
  const managers = await projectManagers(connection);
  const { readUsers } = await import('@/lib/auth/auth-store');
  const { normalizeMailboxAddress, resolveEmployeeMailbox } = await import('@/lib/mail-service');
  const users = await readUsers();
  const recipients: ReportRecipient[] = [];
  const seen = new Set<string>();
  const remember = (recipient: ReportRecipient) => {
    const email = recipient.email.toLowerCase();
    const stamp = `${recipient.role}:${email}`;
    if (!email || seen.has(stamp)) {
      if (recipient.role === 'PM' && seen.has(stamp)) {
        const existing = recipients.find((item) => item.role === 'PM' && item.email.toLowerCase() === email);
        if (existing) existing.projects = [...new Set([...(existing.projects || []), ...(recipient.projects || [])])];
      }
      return;
    }
    seen.add(stamp);
    recipients.push(recipient);
  };
  for (const user of users) {
    if (!activeUser(user.status)) continue;
    const identity = new Set([user.employeeCode, user.employeeId, user.username].map(keyOf).filter(Boolean));
    const owned: string[] = [];
    for (const [code, manager] of managers) {
      if (identity.has(keyOf(manager.code)) || identity.has(keyOf(manager.username))) owned.push(code);
    }
    const email = normalizeMailboxAddress(user.email) || await resolveEmployeeMailbox({
      employeeCode: user.employeeCode,
      employeeId: user.employeeId,
      officialEmail: user.email,
      email: user.email,
      personalEmail: '',
    } as Parameters<typeof resolveEmployeeMailbox>[0]).catch(() => '');
    if (owned.length && email) {
      remember({ id: `${user.id}~PM`, email, active: true, role: 'PM', projects: [...new Set(owned)] });
    }
    if (isCostControlAccount(user.roles || [], user.permissions || []) && email) {
      remember({ id: `${user.id}~CC`, email, active: true, role: 'COST_CONTROL', projects: null });
    }
  }
  for (const raw of text(process.env.DLE_MH_COST_CONTROL_EMAILS).split(/[;,]/)) {
    const email = normalizeMailboxAddress(raw);
    if (!email) continue;
    remember({ id: `list:${email}~CC`, email, active: true, role: 'COST_CONTROL', projects: null });
  }
  return recipients;
}

let deliveryReady = false;

async function ensureDeliveries(connection: sql.ConnectionPool) {
  if (deliveryReady) return;
  await connection.request().query(`
IF SCHEMA_ID(N'tsmgmt') IS NULL EXEC(N'CREATE SCHEMA [tsmgmt]');
IF OBJECT_ID(N'[tsmgmt].[ManHourReportDeliveries]', N'U') IS NULL
CREATE TABLE [tsmgmt].[ManHourReportDeliveries] (
  [DeliveryKey] NVARCHAR(220) NOT NULL CONSTRAINT [PK_TsmgmtManHourDeliveries] PRIMARY KEY,
  [RecipientId] NVARCHAR(160) NOT NULL,
  [RecipientRole] NVARCHAR(40) NOT NULL,
  [Email] NVARCHAR(320) NOT NULL,
  [ReportDate] DATE NOT NULL,
  [Basis] NVARCHAR(20) NOT NULL,
  [Revision] NVARCHAR(40) NOT NULL,
  [Status] NVARCHAR(20) NOT NULL,
  [Error] NVARCHAR(1000) NULL,
  [ClaimedAt] DATETIME2(0) NOT NULL CONSTRAINT [DF_TsmgmtManHourDeliveries_Claimed] DEFAULT SYSUTCDATETIME(),
  [FinishedAt] DATETIME2(0) NULL,
  [LeaseUntil] DATETIME2(0) NOT NULL
);
`);
  deliveryReady = true;
}

export type DeliveryRecord = {
  key: string;
  recipientId: string;
  role: string;
  email: string;
  reportDate: string;
  basis: string;
  revision: string;
  status: string;
  error: string;
  claimedAt: string;
  finishedAt: string;
};

export async function claimDelivery(key: string, meta: DeliveryMeta = {}) {
  const connection = await pool();
  await ensureDeliveries(connection);
  const transaction = new sql.Transaction(connection);
  await transaction.begin();
  try {
    const current = await new sql.Request(transaction)
      .input('Key', sql.NVarChar(220), key)
      .query(`SELECT [Status], [LeaseUntil] FROM [tsmgmt].[ManHourReportDeliveries] WITH (UPDLOCK, HOLDLOCK) WHERE [DeliveryKey]=@Key`);
    const row = current.recordset?.[0] as { Status?: string; LeaseUntil?: Date } | undefined;
    const leaseOpen = row?.LeaseUntil ? new Date(row.LeaseUntil).getTime() > Date.now() : false;
    if (row && (text(row.Status) === 'sent' || (text(row.Status) === 'claimed' && leaseOpen))) {
      await transaction.commit();
      return false;
    }
    const request = new sql.Request(transaction)
      .input('Key', sql.NVarChar(220), key)
      .input('RecipientId', sql.NVarChar(160), text(meta.recipientId) || key)
      .input('Role', sql.NVarChar(40), text(meta.role) || '')
      .input('Email', sql.NVarChar(320), text(meta.email))
      .input('ReportDate', sql.Date, dateOnly(meta.date) || new Date().toISOString().slice(0, 10))
      .input('Basis', sql.NVarChar(20), text(meta.basis) || 'booked')
      .input('Revision', sql.NVarChar(40), text(meta.revision) || '1');
    if (!row) {
      await request.query(`
        INSERT INTO [tsmgmt].[ManHourReportDeliveries]
          ([DeliveryKey],[RecipientId],[RecipientRole],[Email],[ReportDate],[Basis],[Revision],[Status],[ClaimedAt],[LeaseUntil])
        VALUES (@Key,@RecipientId,@Role,@Email,@ReportDate,@Basis,@Revision,N'claimed',SYSUTCDATETIME(),DATEADD(MINUTE,15,SYSUTCDATETIME()))
      `);
    } else {
      await request.query(`
        UPDATE [tsmgmt].[ManHourReportDeliveries]
        SET [Status]=N'claimed', [Error]=NULL, [ClaimedAt]=SYSUTCDATETIME(), [FinishedAt]=NULL, [LeaseUntil]=DATEADD(MINUTE,15,SYSUTCDATETIME()),
            [RecipientId]=@RecipientId, [RecipientRole]=@Role, [Email]=@Email, [ReportDate]=@ReportDate, [Basis]=@Basis, [Revision]=@Revision
        WHERE [DeliveryKey]=@Key
      `);
    }
    await transaction.commit();
    return true;
  } catch (error) {
    await transaction.rollback().catch(() => undefined);
    const number = Number((error as { number?: number })?.number);
    if (number === 2627 || number === 2601) return false;
    throw error;
  }
}

export async function finishDelivery(key: string, status: string, error?: string) {
  const connection = await pool();
  await ensureDeliveries(connection);
  const next = status === 'sent' ? 'sent' : 'failed';
  await connection.request()
    .input('Key', sql.NVarChar(220), key)
    .input('Status', sql.NVarChar(20), next)
    .input('Error', sql.NVarChar(1000), text(error).slice(0, 1000) || null)
    .query(`UPDATE [tsmgmt].[ManHourReportDeliveries] SET [Status]=@Status, [Error]=@Error, [FinishedAt]=SYSUTCDATETIME(), [LeaseUntil]=SYSUTCDATETIME() WHERE [DeliveryKey]=@Key`);
}

export async function listDeliveries(limit = 40): Promise<DeliveryRecord[]> {
  const connection = await pool();
  await ensureDeliveries(connection);
  const result = await connection.request()
    .input('Limit', sql.Int, Math.min(100, Math.max(1, limit)))
    .query(`
      SELECT TOP (@Limit) [DeliveryKey],[RecipientId],[RecipientRole],[Email],[ReportDate],[Basis],[Revision],[Status],[Error],[ClaimedAt],[FinishedAt]
      FROM [tsmgmt].[ManHourReportDeliveries]
      ORDER BY [ClaimedAt] DESC
    `);
  return (result.recordset || []).map((row) => ({
    key: text(row.DeliveryKey),
    recipientId: text(row.RecipientId),
    role: text(row.RecipientRole),
    email: text(row.Email),
    reportDate: dateOnly(row.ReportDate),
    basis: text(row.Basis),
    revision: text(row.Revision),
    status: text(row.Status),
    error: text(row.Error),
    claimedAt: row.ClaimedAt ? new Date(String(row.ClaimedAt)).toISOString() : '',
    finishedAt: row.FinishedAt ? new Date(String(row.FinishedAt)).toISOString() : '',
  }));
}

export const manHourRepository = {
  allocations: async (filters: Filters) => (await loadManHourModel({ from: filters.from, to: filters.to })).rows,
  plans: async (filters: Filters) => (await loadManHourModel({ from: filters.from, to: filters.to })).plans,
  reportRecipients,
  claimDelivery,
  finishDelivery,
};
