import sql from 'mssql';
import { getDleEnterpriseDbPool, loadWorkspaceEnv, readEmployeeFromDbByCode } from '../apps/dashboard/lib/dle-enterprise-db';
import { cancelEssLeaveRequest } from '../apps/dashboard/lib/leave-workflow-service';
import { syncCCodeLeaveToTimesheet } from '../apps/dashboard/lib/timesheet-leave-sync';
import { invalidateEssPortalCache } from '../apps/dashboard/lib/ess-portal-cache';

loadWorkspaceEnv();
const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');

const TARGETS = [
  { code: 'C1783', requestId: 'ess-1796991410981-nmfmnh' },
  { code: 'C2484', requestId: 'ess-1796312664545-o25oa2' },
  { code: 'C2338', requestId: 'ess-1797286640933-vj2ina' },
];

const now = new Date().toISOString();
const reason = 'Leave approval cancelled per operations request: worker required to support operations during the holiday period; leave to be rescheduled to a later date.';

const report: any[] = [];

for (const target of TARGETS) {
  const employee = await readEmployeeFromDbByCode(target.code);
  if (!employee) throw new Error(`Employee ${target.code} not found`);

  const beforeRes = await pool.request()
    .input('Id', sql.NVarChar(120), target.requestId)
    .query(`
SELECT Id, EmployeeId, FullName, LeaveType, Days, StatusName,
       CONVERT(varchar(10), StartDate, 23) AS StartDate,
       CONVERT(varchar(10), EndDate, 23) AS EndDate,
       CommentsJson
FROM [hris].[LeaveApplications]
WHERE Id = @Id;
`);
  const app = beforeRes.recordset[0] as any;
  if (!app) throw new Error(`Request ${target.requestId} not found`);
  const days = Number(app.Days || 0);

  // 1) Cancel in ESS store + DB
  await cancelEssLeaveRequest({
    requestId: target.requestId,
    actorName: 'HR Leave Admin',
    reason,
    employee,
  });

  // 2) Append audit comment & zero BalanceImpact on DB row
  let comments: any[] = [];
  try {
    const parsed = JSON.parse(String(app.CommentsJson || '[]'));
    if (Array.isArray(parsed)) comments = parsed;
  } catch {
    comments = [];
  }
  comments.push({ at: now, actor: 'HR Leave Admin', comment: reason });

  await pool.request()
    .input('Id', sql.NVarChar(120), target.requestId)
    .input('CommentsJson', sql.NVarChar(sql.MAX), JSON.stringify(comments))
    .query(`
UPDATE [hris].[LeaveApplications]
SET [CommentsJson]=@CommentsJson,
    [StatusName]=N'Cancelled',
    [WorkflowStage]=N'Closed',
    [ApprovalStatus]=N'Cancelled',
    [BalanceImpact]=0,
    [UpdatedAt]=SYSUTCDATETIME()
WHERE [Id]=@Id;
`);

  // 3) Restore UsedBalance & CurrentBalance
  const balRes = await pool.request()
    .input('Code', sql.NVarChar(40), target.code)
    .input('Days', sql.Decimal(9, 2), days)
    .query(`
UPDATE [hris].[LeaveBalances]
SET [UsedBalance] = CASE WHEN ISNULL([UsedBalance],0) - @Days < 0 THEN 0 ELSE ISNULL([UsedBalance],0) - @Days END,
    [CurrentBalance] = CASE
      WHEN ISNULL([CurrentBalance],0) + @Days > ISNULL([AccruedBalance],0)
        THEN ISNULL([AccruedBalance],0)
      ELSE ISNULL([CurrentBalance],0) + @Days
    END,
    [PendingBalance] = 0,
    [StatusName] = N'Healthy',
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [EmployeeId]=@Code AND [LeaveType]=N'Annual Leave';

SELECT EmployeeId, CurrentBalance, AccruedBalance, UsedBalance, PendingBalance
FROM [hris].[LeaveBalances]
WHERE EmployeeId=@Code AND LeaveType=N'Annual Leave';
`);

  // 4) Remove C-code timesheet leave markers
  let timesheet: any = null;
  try {
    timesheet = await syncCCodeLeaveToTimesheet({
      employeeId: employee.employeeId || target.code,
      employeeCode: target.code,
      employeeName: employee.fullName || null,
      leaveType: app.LeaveType || 'Annual Leave',
      startDate: app.StartDate,
      endDate: app.EndDate,
      requestId: target.requestId,
      mode: 'remove',
    });
  } catch (error) {
    timesheet = { error: error instanceof Error ? error.message : String(error) };
  }

  report.push({
    code: target.code,
    name: employee.fullName,
    requestId: target.requestId,
    dates: `${app.StartDate}..${app.EndDate}`,
    daysRestored: days,
    balanceAfter: balRes.recordset[0] || null,
    timesheetDaysCleared: timesheet?.daysUpdated ?? 0,
  });
}

invalidateEssPortalCache();
console.log(JSON.stringify(report, null, 2));
process.exit(0);
