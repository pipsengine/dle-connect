import fs from 'node:fs';
import path from 'node:path';

const loadEnvFile = (filePath: string) => {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
};

const root = 'F:/Dorman-Long/dle-connect';
for (const rel of [
  'deployment/iis/site/.env',
  'deployment/iis/site/apps/dashboard/.env',
  'apps/dashboard/.env.local',
  'apps/dashboard/.env',
  '.env',
]) loadEnvFile(path.join(root, rel));

const { getDleEnterpriseDbPool } = await import('../apps/dashboard/lib/dle-enterprise-db');
const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');

const result = await pool.request().query(`
DECLARE @YearStart date = '2026-01-01';
DECLARE @YearEnd date = '2026-12-31';

IF OBJECT_ID('tempdb..#ActiveEmployees') IS NOT NULL DROP TABLE #ActiveEmployees;
IF OBJECT_ID('tempdb..#CountedLeave') IS NOT NULL DROP TABLE #CountedLeave;
IF OBJECT_ID('tempdb..#Joined') IS NOT NULL DROP TABLE #Joined;

SELECT
  e.employee_code AS EmployeeId,
  e.full_name AS FullName,
  ISNULL(j.department, N'Unassigned') AS Department,
  e.employment_type AS EmploymentType,
  e.employment_status AS EmploymentStatus,
  emp.employee_category AS EmployeeCategory,
  emp.staff_category AS StaffCategory
INTO #ActiveEmployees
FROM [hris].[Employees] e
LEFT JOIN [hris].[EmployeeJobInfo] j ON j.employee_id = e.employee_id
LEFT JOIN [hris].[EmployeeEmploymentInfo] emp ON emp.employee_id = e.employee_id
WHERE ISNULL(e.employment_status, N'Active') NOT LIKE N'%Inact%'
  AND ISNULL(e.employment_status, N'Active') NOT LIKE N'%Termin%'
  AND ISNULL(e.employment_status, N'Active') NOT LIKE N'%Resign%'
  AND ISNULL(e.employment_status, N'Active') NOT LIKE N'%Exit%'
  AND ISNULL(e.employee_code, N'') <> N''

SELECT
  la.[EmployeeId],
  la.[LeaveType],
  CAST(la.[Days] AS decimal(12,2)) AS [Days],
  la.[StatusName],
  la.[StartDate],
  la.[EndDate]
INTO #CountedLeave
FROM [hris].[LeaveApplications] la
WHERE la.[StartDate] <= @YearEnd
  AND la.[EndDate] >= @YearStart
  AND la.[StatusName] NOT IN (
    N'Rejected', N'Cancelled', N'Canceled', N'Withdrawn', N'Terminated', N'Draft', N'Closed'
  );

SELECT
  a.EmployeeId,
  a.FullName,
  a.Department,
  a.EmploymentType,
  a.EmployeeCategory,
  a.StaffCategory,
  ISNULL(ann.AnnualDays, 0) AS AnnualDays,
  ISNULL(ann.AnnualApps, 0) AS AnnualApps,
  ISNULL(alld.AllDays, 0) AS AllDays,
  ISNULL(alld.AllApps, 0) AS AllApps
INTO #Joined
FROM #ActiveEmployees a
LEFT JOIN (
  SELECT EmployeeId, SUM([Days]) AS AnnualDays, COUNT(*) AS AnnualApps
  FROM #CountedLeave
  WHERE [LeaveType] LIKE N'%Annual%'
  GROUP BY EmployeeId
) ann ON ann.EmployeeId = a.EmployeeId
LEFT JOIN (
  SELECT EmployeeId, SUM([Days]) AS AllDays, COUNT(*) AS AllApps
  FROM #CountedLeave
  GROUP BY EmployeeId
) alld ON alld.EmployeeId = a.EmployeeId;

SELECT
  (SELECT COUNT(*) FROM #ActiveEmployees) AS ActiveEmployees,
  (SELECT COUNT(*) FROM #Joined WHERE AnnualApps = 0) AS NoAnnualLeaveApplied,
  (SELECT COUNT(*) FROM #Joined WHERE AnnualApps > 0 AND AnnualDays < 10) AS AnnualAppliedUnder10Days,
  (SELECT COUNT(*) FROM #Joined WHERE AnnualDays < 10) AS AnnualUnder10IncludingNone,
  (SELECT COUNT(*) FROM #Joined WHERE AnnualDays >= 10) AS AnnualAtLeast10Days,
  (SELECT COUNT(*) FROM #Joined WHERE AllApps = 0) AS NoLeaveOfAnyTypeApplied,
  (SELECT COUNT(*) FROM #Joined WHERE AllApps > 0 AND AllDays < 10) AS AnyLeaveAppliedUnder10Days,
  (SELECT COUNT(*) FROM #Joined WHERE AllDays < 10) AS AnyLeaveUnder10IncludingNone,
  (SELECT COUNT(*) FROM #Joined WHERE AllDays >= 10) AS AnyLeaveAtLeast10Days;

SELECT TOP 25
  EmployeeId, FullName, Department, EmploymentType, AnnualDays, AnnualApps, AllDays, AllApps
FROM #Joined
WHERE AnnualApps = 0
ORDER BY FullName;

SELECT TOP 25
  EmployeeId, FullName, Department, EmploymentType, AnnualDays, AnnualApps, AllDays, AllApps
FROM #Joined
WHERE AnnualApps > 0 AND AnnualDays < 10
ORDER BY AnnualDays ASC, FullName;

SELECT StatusName, COUNT(*) AS Apps, SUM([Days]) AS Days
FROM #CountedLeave
GROUP BY StatusName
ORDER BY Apps DESC;

SELECT LeaveType, COUNT(*) AS Apps, SUM([Days]) AS Days
FROM #CountedLeave
GROUP BY LeaveType
ORDER BY Apps DESC;
`);

const [summary, noAnnualSample, under10Sample, byStatus, byType] = result.recordsets as any[];

console.log(JSON.stringify({
  year: 2026,
  basis: {
    employees: 'Active (excludes Inactive/Terminated/Resigned/Exit)',
    leaveWindow: 'applications overlapping 2026-01-01..2026-12-31',
    countedStatuses: 'excludes Rejected/Cancelled/Withdrawn/Terminated/Draft/Closed',
  },
  summary: summary?.[0] || null,
  noAnnualLeaveSample: noAnnualSample || [],
  annualUnder10Sample: under10Sample || [],
  countedAppsByStatus: byStatus || [],
  countedAppsByLeaveType: byType || [],
}, null, 2));

process.exit(0);
