import sql from 'mssql';
import { getDleEnterpriseDbPool, loadWorkspaceEnv } from '../apps/dashboard/lib/dle-enterprise-db';

loadWorkspaceEnv();
const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');
const code = 'P0185';

const apps = await pool.request().input('Code', sql.NVarChar(40), code).query(`
SELECT Id, LeaveType, CONVERT(varchar(10), StartDate, 23) AS StartDate, CONVERT(varchar(10), EndDate, 23) AS EndDate,
       Days, StatusName, WorkflowStage, ApprovalStatus, BalanceImpact, PolicyComplianceStatus, SourceSystem, CreatedAt, UpdatedAt
FROM [hris].[LeaveApplications] WHERE EmployeeId=@Code ORDER BY CreatedAt DESC;`);
const balances = await pool.request().input('Code', sql.NVarChar(40), code).query(`
SELECT EmployeeId, LeaveType, CurrentBalance, AccruedBalance, UsedBalance, PendingBalance, CarryForwardBalance,
       ForfeitedBalance, StatusName, ManualAnnualEntitlement, ExceptionsJson, UpdatedAt
FROM [hris].[LeaveBalances] WHERE EmployeeId=@Code ORDER BY LeaveType;`);

const { readAllEssRequests } = await import('../apps/dashboard/lib/leave-workflow-service').then((m: any) => m).catch(() => ({} as any));
console.log(JSON.stringify({ apps: apps.recordset, balances: balances.recordset, hasEssReader: typeof readAllEssRequests }, null, 2));
process.exit(0);
