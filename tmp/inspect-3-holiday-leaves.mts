import sql from 'mssql';
import { getDleEnterpriseDbPool, loadWorkspaceEnv } from '../apps/dashboard/lib/dle-enterprise-db';

loadWorkspaceEnv();
const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');

const CODES = ['C1783', 'C2484', 'C2338'];
const req = pool.request();
CODES.forEach((c, i) => req.input(`c${i}`, sql.NVarChar(40), c));
const inSql = CODES.map((_, i) => `@c${i}`).join(', ');

const apps = await req.query(`
SELECT Id, EmployeeId, FullName, LeaveType,
       CONVERT(varchar(10), StartDate, 23) AS StartDate,
       CONVERT(varchar(10), EndDate, 23) AS EndDate,
       Days, StatusName, WorkflowStage, ApprovalStatus, BalanceImpact, SourceSystem, CreatedAt
FROM [hris].[LeaveApplications]
WHERE EmployeeId IN (${inSql})
  AND StartDate >= '2026-01-01'
ORDER BY EmployeeId, StartDate DESC;
`);

const req2 = pool.request();
CODES.forEach((c, i) => req2.input(`c${i}`, sql.NVarChar(40), c));
const balances = await req2.query(`
SELECT EmployeeId, FullName, LeaveType, CurrentBalance, AccruedBalance, UsedBalance, PendingBalance, StatusName
FROM [hris].[LeaveBalances]
WHERE EmployeeId IN (${inSql}) AND LeaveType = N'Annual Leave'
ORDER BY EmployeeId;
`);

console.log(JSON.stringify({ apps: apps.recordset, balances: balances.recordset }, null, 2));
process.exit(0);
