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
  e.employment_type AS EmploymentType
INTO #ActiveEmployees
FROM [hris].[Employees] e
LEFT JOIN [hris].[EmployeeJobInfo] j ON j.employee_id = e.employee_id
WHERE e.employee_code LIKE N'P[0-9]%'
  AND ISNULL(e.employment_status, N'Active') NOT LIKE N'%Inact%'
  AND ISNULL(e.employment_status, N'Active') NOT LIKE N'%Termin%'
  AND ISNULL(e.employment_status, N'Active') NOT LIKE N'%Resign%'
  AND ISNULL(e.employment_status, N'Active') NOT LIKE N'%Exit%';

SELECT
  la.[EmployeeId],
  la.[LeaveType],
  CAST(la.[Days] AS decimal(12,2)) AS [Days],
  la.[StatusName]
INTO #CountedLeave
FROM [hris].[LeaveApplications] la
WHERE la.[EmployeeId] LIKE N'P[0-9]%'
  AND la.[StartDate] <= @YearEnd
  AND la.[EndDate] >= @YearStart
  AND la.[StatusName] NOT IN (
    N'Rejected', N'Cancelled', N'Canceled', N'Withdrawn', N'Terminated', N'Draft', N'Closed'
  );

SELECT
  a.EmployeeId,
  a.FullName,
  a.Department,
  a.EmploymentType,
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
  (SELECT COUNT(*) FROM #ActiveEmployees) AS ActivePCodeEmployees,
  (SELECT COUNT(*) FROM #Joined WHERE AnnualApps = 0) AS NoAnnualLeaveApplied,
  (SELECT COUNT(*) FROM #Joined WHERE AnnualApps > 0 AND AnnualDays < 10) AS AnnualAppliedUnder10Days,
  (SELECT COUNT(*) FROM #Joined WHERE AnnualDays < 10) AS AnnualUnder10IncludingNone,
  (SELECT COUNT(*) FROM #Joined WHERE AnnualDays >= 10) AS AnnualAtLeast10Days,
  (SELECT COUNT(*) FROM #Joined WHERE AllApps = 0) AS NoLeaveOfAnyTypeApplied,
  (SELECT COUNT(*) FROM #Joined WHERE AllApps > 0 AND AllDays < 10) AS AnyLeaveAppliedUnder10Days,
  (SELECT COUNT(*) FROM #Joined WHERE AllDays < 10) AS AnyLeaveUnder10IncludingNone,
  (SELECT COUNT(*) FROM #Joined WHERE AllDays >= 10) AS AnyLeaveAtLeast10Days;

SELECT EmployeeId, FullName, Department, EmploymentType, AnnualDays, AnnualApps, AllDays, AllApps
FROM #Joined
WHERE AnnualApps = 0
ORDER BY FullName;

SELECT EmployeeId, FullName, Department, EmploymentType, AnnualDays, AnnualApps, AllDays, AllApps
FROM #Joined
WHERE AnnualApps > 0 AND AnnualDays < 10
ORDER BY AnnualDays ASC, FullName;
`);

const [summary, noAnnual, under10] = result.recordsets as any[];

console.log(JSON.stringify({
  year: 2026,
  filter: 'Active employees with P-code (P + digits)',
  summary: summary?.[0] || null,
  noAnnualLeave: noAnnual || [],
  annualAppliedUnder10: under10 || [],
}, null, 2));

process.exit(0);
