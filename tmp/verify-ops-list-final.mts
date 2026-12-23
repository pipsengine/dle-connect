import sql from 'mssql';
import { getDleEnterpriseDbPool, loadWorkspaceEnv } from '../apps/dashboard/lib/dle-enterprise-db';

loadWorkspaceEnv();
const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');
const codes = ['C1783', 'C2484', 'C2338', 'C2690'];
const req = pool.request();
codes.forEach((c, i) => req.input(`c${i}`, sql.NVarChar(40), c));
const inSql = codes.map((_, i) => `@c${i}`).join(', ');
const apps = await req.query(`
SELECT EmployeeId, Id, LeaveType, Days, StatusName, BalanceImpact
FROM [hris].[LeaveApplications]
WHERE EmployeeId IN (${inSql}) AND StartDate >= '2026-12-01'
ORDER BY EmployeeId, StartDate;`);
const req2 = pool.request();
codes.forEach((c, i) => req2.input(`c${i}`, sql.NVarChar(40), c));
const bal = await req2.query(`
SELECT EmployeeId, LeaveType, CurrentBalance, AccruedBalance, UsedBalance, PendingBalance
FROM [hris].[LeaveBalances]
WHERE EmployeeId IN (${inSql}) AND LeaveType = N'Annual Leave'
ORDER BY EmployeeId;`);
console.log(JSON.stringify({ apps: apps.recordset, balances: bal.recordset }, null, 2));
process.exit(0);
