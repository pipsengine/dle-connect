import { getDleEnterpriseDbPool, loadWorkspaceEnv } from '../apps/dashboard/lib/dle-enterprise-db';

loadWorkspaceEnv();
const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');
const result = await pool.request().query(`
SELECT Id, EmployeeId, LeaveType, CONVERT(varchar(10), StartDate, 23) AS StartDate, CONVERT(varchar(10), EndDate, 23) AS EndDate,
       Days, BalanceImpact, StatusName, PolicyComplianceStatus, CreatedAt, UpdatedAt
FROM [hris].[LeaveApplications]
WHERE EmployeeId IN (N'P0027', N'P0051', N'P0442', N'P0457', N'P0461')
  AND StatusName IN (N'Submitted',N'Under Review',N'Line Manager Review',N'HR Review',N'Finance Review')
ORDER BY EmployeeId, CreatedAt;`);
console.log(JSON.stringify(result.recordset, null, 2));
process.exit(0);
