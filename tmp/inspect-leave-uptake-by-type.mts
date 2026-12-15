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

SELECT e.employee_code AS EmployeeId, e.full_name AS FullName, ISNULL(e.employment_type, N'') AS EmploymentType
INTO #ActiveEmployees
FROM [hris].[Employees] e
WHERE ISNULL(e.employment_status, N'Active') NOT LIKE N'%Inact%'
  AND ISNULL(e.employment_status, N'Active') NOT LIKE N'%Termin%'
  AND ISNULL(e.employment_status, N'Active') NOT LIKE N'%Resign%'
  AND ISNULL(e.employment_status, N'Active') NOT LIKE N'%Exit%'
  AND ISNULL(e.employee_code, N'') <> N'';

SELECT la.EmployeeId, la.LeaveType, CAST(la.Days AS decimal(12,2)) AS Days
INTO #CountedLeave
FROM [hris].[LeaveApplications] la
WHERE la.StartDate <= @YearEnd AND la.EndDate >= @YearStart
  AND la.StatusName NOT IN (N'Rejected', N'Cancelled', N'Canceled', N'Withdrawn', N'Terminated', N'Draft', N'Closed');

SELECT a.EmployeeId, a.FullName, a.EmploymentType,
  ISNULL(ann.AnnualDays,0) AS AnnualDays, ISNULL(ann.AnnualApps,0) AS AnnualApps
INTO #Joined
FROM #ActiveEmployees a
LEFT JOIN (
  SELECT EmployeeId, SUM(Days) AS AnnualDays, COUNT(*) AS AnnualApps
  FROM #CountedLeave WHERE LeaveType LIKE N'%Annual%' GROUP BY EmployeeId
) ann ON ann.EmployeeId = a.EmployeeId;

SELECT
  CASE
    WHEN EmploymentType LIKE N'%Permanent%' THEN N'Permanent'
    WHEN EmploymentType LIKE N'%Daily%' THEN N'Daily Rate'
    WHEN EmploymentType LIKE N'%Lump%' THEN N'Lumpsum'
    WHEN EmploymentType LIKE N'%Contract%' THEN N'Contract'
    ELSE ISNULL(NULLIF(EmploymentType,N''), N'Unknown')
  END AS Category,
  COUNT(*) AS ActiveEmployees,
  SUM(CASE WHEN AnnualApps = 0 THEN 1 ELSE 0 END) AS NoAnnualApplied,
  SUM(CASE WHEN AnnualApps > 0 AND AnnualDays < 10 THEN 1 ELSE 0 END) AS AppliedUnder10,
  SUM(CASE WHEN AnnualDays < 10 THEN 1 ELSE 0 END) AS Under10InclNone,
  SUM(CASE WHEN AnnualDays >= 10 THEN 1 ELSE 0 END) AS AtLeast10
FROM #Joined
GROUP BY CASE
    WHEN EmploymentType LIKE N'%Permanent%' THEN N'Permanent'
    WHEN EmploymentType LIKE N'%Daily%' THEN N'Daily Rate'
    WHEN EmploymentType LIKE N'%Lump%' THEN N'Lumpsum'
    WHEN EmploymentType LIKE N'%Contract%' THEN N'Contract'
    ELSE ISNULL(NULLIF(EmploymentType,N''), N'Unknown')
  END
ORDER BY ActiveEmployees DESC;
`);

console.log(JSON.stringify(result.recordset, null, 2));
process.exit(0);
