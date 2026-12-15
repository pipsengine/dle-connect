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

const code = 'C2513';

const apps = await pool.request()
  .input('Code', sql.NVarChar(40), code)
  .query(`
SELECT Id, LeaveType, FullName,
       CONVERT(varchar(10), StartDate, 23) AS StartDate,
       CONVERT(varchar(10), EndDate, 23) AS EndDate,
       Days, StatusName, WorkflowStage, ApprovalStatus, BalanceImpact, AvailableBalance,
       SourceSystem, ActingOfficer, ManagerName, ExceptionsJson, CommentsJson,
       CreatedAt, UpdatedAt
FROM [hris].[LeaveApplications]
WHERE EmployeeId = @Code OR EmployeeId LIKE N'%2513%'
ORDER BY CreatedAt DESC;
`);

const balanceHistoryish = await pool.request()
  .input('Code', sql.NVarChar(40), code)
  .query(`
SELECT LeaveType, CurrentBalance, AccruedBalance, UsedBalance, PendingBalance,
       CarryForwardBalance, ForfeitedBalance, StatusName, ExceptionsJson, SourceSystem,
       ManualAnnualEntitlement, ManualBalanceReason, UpdatedAt
FROM [hris].[LeaveBalances]
WHERE EmployeeId = @Code;
`);

// Any other C2513 variants / name matches
const similar = await pool.request().query(`
SELECT TOP 20 e.employee_code, e.full_name, e.employment_status, e.employment_type
FROM [hris].[Employees] e
WHERE e.employee_code LIKE N'%2513%'
   OR e.full_name LIKE N'%OLAYIWOLA%'
   OR e.full_name LIKE N'%OWOLABI%'
ORDER BY e.employee_code;
`);

console.log(JSON.stringify({
  applications: apps.recordset,
  balances: balanceHistoryish.recordset,
  similarEmployees: similar.recordset,
}, null, 2));

process.exit(0);
