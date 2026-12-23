import sql from 'mssql';
import { getDleEnterpriseDbPool, loadWorkspaceEnv, readEmployeeFromDbByCode } from '../apps/dashboard/lib/dle-enterprise-db';

loadWorkspaceEnv();
const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');

const employee = await readEmployeeFromDbByCode('C2690');
const apps = await pool.request().query(`
SELECT Id, EmployeeId, FullName, LeaveType,
       CONVERT(varchar(10), StartDate, 23) AS StartDate,
       CONVERT(varchar(10), EndDate, 23) AS EndDate,
       Days, StatusName, BalanceImpact, SourceSystem, CreatedAt
FROM [hris].[LeaveApplications]
WHERE EmployeeId = N'C2690'
  AND EndDate >= '2026-12-01'
ORDER BY StartDate;
`);
const balances = await pool.request().query(`
SELECT LeaveType, CurrentBalance, AccruedBalance, UsedBalance, PendingBalance, StatusName
FROM [hris].[LeaveBalances]
WHERE EmployeeId = N'C2690';
`);

console.log(JSON.stringify({
  employee: employee ? { code: employee.employeeCode, name: employee.fullName, status: employee.status, type: employee.employmentType } : null,
  apps: apps.recordset,
  balances: balances.recordset,
}, null, 2));
process.exit(0);
