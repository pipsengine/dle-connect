import { getDleEnterpriseDbPool, loadWorkspaceEnv } from '../apps/dashboard/lib/dle-enterprise-db';

loadWorkspaceEnv();
const apply = process.argv.includes('--apply');
const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');

const OPEN = `N'Submitted',N'Under Review',N'Line Manager Review',N'HR Review',N'Finance Review'`;
const staleSql = `
FROM [hris].[LeaveBalances] b
OUTER APPLY (
  SELECT SUM(la.[BalanceImpact]) AS [Days]
  FROM [hris].[LeaveApplications] la
  WHERE la.[EmployeeId] = b.[EmployeeId]
    AND la.[LeaveType] = b.[LeaveType]
    AND la.[StatusName] IN (${OPEN})
    AND la.[Id] NOT LIKE N'sage-leave-tx-%'
) open_leave
WHERE ISNULL(b.[PendingBalance], 0) <> ISNULL(open_leave.[Days], 0)`;

const stale = await pool.request().query(`
SELECT b.[EmployeeId], b.[FullName], b.[LeaveType], b.[CurrentBalance], b.[PendingBalance] AS [PendingBefore],
       ISNULL(open_leave.[Days], 0) AS [PendingAfter]
${staleSql}
ORDER BY b.[EmployeeId], b.[LeaveType];`);

let updated = 0;
if (apply && stale.recordset.length) {
  const result = await pool.request().query(`
UPDATE b
SET b.[PendingBalance] = ISNULL(open_leave.[Days], 0),
    b.[UpdatedAt] = SYSUTCDATETIME()
${staleSql};`);
  updated = result.rowsAffected?.[0] || 0;
}

console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', staleRows: stale.recordset.length, updated, rows: stale.recordset }, null, 2));
process.exit(0);
