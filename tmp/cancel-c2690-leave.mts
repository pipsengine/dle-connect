import sql from 'mssql';
import { getDleEnterpriseDbPool, loadWorkspaceEnv, readEmployeeFromDbByCode } from '../apps/dashboard/lib/dle-enterprise-db';
import { cancelEssLeaveRequest } from '../apps/dashboard/lib/leave-workflow-service';
import { syncCCodeLeaveToTimesheet } from '../apps/dashboard/lib/timesheet-leave-sync';
import { invalidateEssPortalCache } from '../apps/dashboard/lib/ess-portal-cache';

loadWorkspaceEnv();
const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');

const code = 'C2690';
const requestId = 'ess-1797247097138-hjhe1f';
const now = new Date().toISOString();
const reason = 'Leave approval cancelled per operations request: worker required to support operations during the holiday period; leave to be rescheduled to a later date.';

const employee = await readEmployeeFromDbByCode(code);
if (!employee) throw new Error(`Employee ${code} not found`);

const app = (await pool.request().input('Id', sql.NVarChar(120), requestId).query(`
SELECT Id, EmployeeId, LeaveType, Days, StatusName,
       CONVERT(varchar(10), StartDate, 23) AS StartDate,
       CONVERT(varchar(10), EndDate, 23) AS EndDate,
       CommentsJson
FROM [hris].[LeaveApplications] WHERE Id = @Id;`)).recordset[0] as any;
if (!app) throw new Error(`Request ${requestId} not found`);
if (app.StatusName !== 'Approved') throw new Error(`Request is ${app.StatusName}, not Approved; aborting.`);
const days = Number(app.Days || 0);

await cancelEssLeaveRequest({ requestId, actorName: 'HR Leave Admin', reason, employee });

let comments: any[] = [];
try { const p = JSON.parse(String(app.CommentsJson || '[]')); if (Array.isArray(p)) comments = p; } catch { comments = []; }
comments.push({ at: now, actor: 'HR Leave Admin', comment: reason });

await pool.request()
  .input('Id', sql.NVarChar(120), requestId)
  .input('CommentsJson', sql.NVarChar(sql.MAX), JSON.stringify(comments))
  .query(`
UPDATE [hris].[LeaveApplications]
SET [CommentsJson]=@CommentsJson, [StatusName]=N'Cancelled', [WorkflowStage]=N'Closed',
    [ApprovalStatus]=N'Cancelled', [BalanceImpact]=0, [UpdatedAt]=SYSUTCDATETIME()
WHERE [Id]=@Id;`);

const bal = await pool.request()
  .input('Code', sql.NVarChar(40), code)
  .input('Days', sql.Decimal(9, 2), days)
  .query(`
UPDATE [hris].[LeaveBalances]
SET [UsedBalance] = CASE WHEN ISNULL([UsedBalance],0) - @Days < 0 THEN 0 ELSE ISNULL([UsedBalance],0) - @Days END,
    [CurrentBalance] = CASE WHEN ISNULL([CurrentBalance],0) + @Days > ISNULL([AccruedBalance],0)
                            THEN ISNULL([AccruedBalance],0) ELSE ISNULL([CurrentBalance],0) + @Days END,
    [PendingBalance] = 0, [StatusName] = N'Healthy', [UpdatedAt] = SYSUTCDATETIME()
WHERE [EmployeeId]=@Code AND [LeaveType]=N'Annual Leave';

SELECT CurrentBalance, AccruedBalance, UsedBalance, PendingBalance
FROM [hris].[LeaveBalances] WHERE EmployeeId=@Code AND LeaveType=N'Annual Leave';`);

let timesheetCleared = 0;
try {
  const ts = await syncCCodeLeaveToTimesheet({
    employeeId: employee.employeeId || code,
    employeeCode: code,
    employeeName: employee.fullName || null,
    leaveType: app.LeaveType || 'Annual Leave',
    startDate: app.StartDate,
    endDate: app.EndDate,
    requestId,
    mode: 'remove',
  });
  timesheetCleared = ts?.daysUpdated ?? 0;
} catch (error) {
  timesheetCleared = -1;
}

invalidateEssPortalCache();
console.log(JSON.stringify({
  code,
  name: employee.fullName,
  requestId,
  dates: `${app.StartDate}..${app.EndDate}`,
  daysRestored: days,
  balanceAfter: bal.recordset[0] || null,
  timesheetDaysCleared: timesheetCleared,
}, null, 2));
process.exit(0);
