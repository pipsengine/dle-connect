import sql from 'mssql';
import { getDleEnterpriseDbPool, loadWorkspaceEnv, readEmployeeFromDbByCode } from '../apps/dashboard/lib/dle-enterprise-db';

loadWorkspaceEnv();
const { reconcileLeavePendingBalance } = await import('../apps/dashboard/lib/leave-workflow-service');
const { invalidateEssPortalCache } = await import('../apps/dashboard/lib/ess-portal-cache');
const employee = await readEmployeeFromDbByCode('P0185');
if (!employee) throw new Error('P0185 not found');
await reconcileLeavePendingBalance(employee);
await reconcileLeavePendingBalance(employee, 'Annual Leave');
invalidateEssPortalCache();
const pool = await getDleEnterpriseDbPool();
const row = await pool!.request().input('Code', sql.NVarChar(40), 'P0185').query(`
SELECT LeaveType, CurrentBalance, AccruedBalance, UsedBalance, PendingBalance
FROM [hris].[LeaveBalances] WHERE EmployeeId=@Code AND LeaveType=N'Annual Leave';`);
const annual = row.recordset[0];
console.log(JSON.stringify({ annual, bookable: Number(annual.CurrentBalance) - Number(annual.PendingBalance) }, null, 2));
process.exit(0);
