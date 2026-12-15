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

const requestId = 'ess-1792506739149-c5om45';
const employeeCode = 'C2513';
const now = new Date().toISOString();
const reason = 'HR admin reversal so employee can re-apply for full 14-day Annual Leave entitlement. Prior approved leave 23 Oct–2 Nov 2026 (7 days) reversed.';

const { getDleEnterpriseDbPool, readEmployeeFromDbByCode } = await import('../apps/dashboard/lib/dle-enterprise-db');
const { cancelEssLeaveRequest } = await import('../apps/dashboard/lib/leave-workflow-service');
const { syncCCodeLeaveToTimesheet } = await import('../apps/dashboard/lib/timesheet-leave-sync');
const {
  validateLeaveAction,
  annualLeaveEntitlementForEmployee,
  isConfirmedPermanent,
  hrSetAnnualLeaveRemovesConfirmationLock,
  isFourteenDayPaidLeaveEmployee,
} = await import('../apps/dashboard/lib/leave-management-store');

const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');

const employee = await readEmployeeFromDbByCode(employeeCode);
if (!employee) throw new Error(`Employee ${employeeCode} not found`);

const beforeApp = await pool.request()
  .input('Id', sql.NVarChar(120), requestId)
  .query(`
SELECT Id, EmployeeId, LeaveType, Days, StatusName,
       CONVERT(varchar(10), StartDate, 23) AS StartDate,
       CONVERT(varchar(10), EndDate, 23) AS EndDate,
       CommentsJson
FROM [hris].[LeaveApplications]
WHERE Id=@Id;
`);
const app = beforeApp.recordset[0] as {
  Id: string;
  EmployeeId: string;
  LeaveType: string;
  Days: number;
  StatusName: string;
  StartDate: string;
  EndDate: string;
  CommentsJson?: string;
} | undefined;
if (!app) throw new Error(`Leave request ${requestId} not found`);
if (!/^C2513$/i.test(String(app.EmployeeId || ''))) {
  throw new Error(`Leave request employee mismatch: ${app.EmployeeId}`);
}

const days = Number(app.Days || 0);
console.log('BEFORE_APP', JSON.stringify(app, null, 2));

// 1) Cancel in ESS JSON store + mark Cancelled in DB (release-pending only; Approved needs used restore below).
const cancelled = await cancelEssLeaveRequest({
  requestId,
  actorName: 'HR Leave Admin',
  reason,
  employee,
});
console.log('CANCEL', cancelled);

// 2) Append audit comment on the DB application row.
let comments: Array<Record<string, unknown>> = [];
try {
  const parsed = JSON.parse(String(app.CommentsJson || '[]'));
  if (Array.isArray(parsed)) comments = parsed;
} catch {
  comments = [];
}
comments.push({
  at: now,
  actor: 'HR Leave Admin',
  comment: reason,
});

await pool.request()
  .input('Id', sql.NVarChar(120), requestId)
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

// 3) Restore used/current balance for the reversed approved leave.
const balanceUpdate = await pool.request()
  .input('Code', sql.NVarChar(40), employeeCode)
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
    [ForfeitedBalance] = 0,
    [StatusName] = N'Healthy',
    [ExceptionsJson] = N'[]',
    [SourceSystem] = N'DLE_Enterprise',
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [EmployeeId]=@Code AND [LeaveType]=N'Annual Leave';

SELECT LeaveType, CurrentBalance, AccruedBalance, UsedBalance, PendingBalance,
       CarryForwardBalance, ForfeitedBalance, StatusName, UpdatedAt
FROM [hris].[LeaveBalances]
WHERE EmployeeId=@Code AND LeaveType=N'Annual Leave';
`);

console.log('BALANCE_AFTER', JSON.stringify(balanceUpdate.recordset[0] || null, null, 2));

// 4) Remove C-code timesheet leave markers for that period if present.
try {
  const timesheet = await syncCCodeLeaveToTimesheet({
    employeeId: employee.employeeId || employeeCode,
    employeeCode,
    employeeName: employee.fullName || null,
    leaveType: app.LeaveType || 'Annual Leave',
    startDate: app.StartDate,
    endDate: app.EndDate,
    requestId,
    mode: 'remove',
  });
  console.log('TIMESHEET_REMOVE', JSON.stringify(timesheet, null, 2));
} catch (error) {
  console.log('TIMESHEET_REMOVE_SKIP', error instanceof Error ? error.message : String(error));
}

const annual = balanceUpdate.recordset[0] as {
  CurrentBalance: number;
  AccruedBalance: number;
  UsedBalance: number;
  PendingBalance: number;
  ManualAnnualEntitlement?: number | null;
};
const availableBalance = Number(annual?.CurrentBalance || 0);
const payload = {
  balances: [{
    employeeId: employeeCode,
    leaveType: 'Annual Leave',
    currentBalance: availableBalance,
    pendingBalance: Number(annual?.PendingBalance || 0),
    manualAnnualEntitlement: null,
  }],
  applications: [],
  summary: { pendingApplications: 0, pendingApprovals: 0 },
} as any;

const validate14 = validateLeaveAction('apply', 'Employee', payload, {
  employeeId: employee.employeeId,
  employeeCode: employee.employeeCode,
  employeeCategory: employee.employeeCategory || employee.employmentType,
  employmentType: employee.employmentType,
  staffCategory: employee.staffCategory,
  payrollGroup: employee.payrollGroup,
  salaryGrade: employee.salaryGrade,
  jobGrade: employee.jobGrade,
  employmentStatus: employee.status,
  gender: employee.gender,
  leaveType: 'Annual Leave',
  days: 14,
  startDate: '2026-12-14',
  endDate: '2026-12-31',
  confirmed: isConfirmedPermanent(employee) || hrSetAnnualLeaveRemovesConfirmationLock(null),
  usesCarryForward: false,
  overlaps: false,
  blockedPeriod: false,
  availableBalance,
});

const afterApp = await pool.request()
  .input('Id', sql.NVarChar(120), requestId)
  .query(`SELECT Id, StatusName, ApprovalStatus, WorkflowStage, Days, BalanceImpact FROM [hris].[LeaveApplications] WHERE Id=@Id;`);

console.log(JSON.stringify({
  employee: {
    code: employeeCode,
    name: employee.fullName,
    fourteenDay: isFourteenDayPaidLeaveEmployee(employee),
    entitlement: annualLeaveEntitlementForEmployee(employee),
  },
  reversedRequest: afterApp.recordset[0] || null,
  availableBalance,
  validate14,
}, null, 2));

process.exit(validate14.ok ? 0 : 1);
