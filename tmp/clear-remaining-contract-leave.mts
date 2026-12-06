import fs from 'node:fs';
import path from 'node:path';
import sql from 'mssql';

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

const result = await pool.request()
  .input('ExceptionsJson', sql.NVarChar(sql.MAX), JSON.stringify([
    'Cleared: not eligible for this leave type (contract/daily-rate/lumpsum/NYSC/IT — Annual Leave only)',
  ]))
  .query(`
UPDATE b
SET b.[CurrentBalance]=0,
    b.[AccruedBalance]=0,
    b.[PendingBalance]=0,
    b.[CarryForwardBalance]=0,
    b.[LiabilityValue]=0,
    b.[StatusName]=N'Blocked',
    b.[ExceptionsJson]=@ExceptionsJson,
    b.[SourceSystem]=N'DLE_Enterprise',
    b.[UpdatedAt]=SYSUTCDATETIME()
FROM [hris].[LeaveBalances] b
LEFT JOIN [hris].[Employees] e ON e.employee_code = b.[EmployeeId]
LEFT JOIN [hris].[EmployeeEmploymentInfo] emp ON emp.employee_id = e.employee_id
WHERE b.[LeaveType] IN (N'Sick Leave', N'Compassionate Leave', N'Exam Leave')
  AND (
    ISNULL(b.[CurrentBalance],0) > 0
    OR ISNULL(b.[AccruedBalance],0) > 0
    OR ISNULL(b.[PendingBalance],0) > 0
    OR ISNULL(b.[CarryForwardBalance],0) > 0
  )
  AND (
    e.employment_type LIKE N'%Contract%'
    OR e.employment_type LIKE N'%Daily%'
    OR e.employment_type LIKE N'%Casual%'
    OR e.employment_type LIKE N'%Temporary%'
    OR e.employment_type LIKE N'%Lump%'
    OR e.employment_type LIKE N'%NYSC%'
    OR e.employment_type LIKE N'%Intern%'
    OR emp.employee_category LIKE N'%Contract%'
    OR emp.employee_category LIKE N'%Daily%'
    OR emp.staff_category LIKE N'%Contract%'
    OR emp.staff_category LIKE N'%Daily%'
    OR b.[EmployeeId] LIKE N'L[0-9]%'
    OR b.[EmployeeId] LIKE N'IT[0-9]%'
    OR b.[EmployeeId] LIKE N'NYSC[0-9]%'
  );

SELECT @@ROWCOUNT AS rowsUpdated;

SELECT COUNT(*) AS remainingPositive
FROM [hris].[LeaveBalances] b
LEFT JOIN [hris].[Employees] e ON e.employee_code = b.[EmployeeId]
WHERE b.[LeaveType] IN (N'Sick Leave', N'Compassionate Leave', N'Exam Leave')
  AND (ISNULL(b.[CurrentBalance],0) > 0 OR ISNULL(b.[AccruedBalance],0) > 0)
  AND (
    e.employment_type LIKE N'%Contract%'
    OR e.employment_type LIKE N'%Daily%'
    OR e.employment_type LIKE N'%Casual%'
    OR b.[EmployeeId] LIKE N'C%'
    OR b.[EmployeeId] LIKE N'L%'
  );
`);

console.log(JSON.stringify({
  rowsUpdated: result.recordsets?.[0]?.[0] || result.recordset?.[0],
  remaining: result.recordsets?.[1]?.[0] || null,
}, null, 2));
process.exit(0);
