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

const { getDleEnterpriseDbPool, readEmployeeFromDbByCode } = await import('../apps/dashboard/lib/dle-enterprise-db');
const {
  syncLeaveBalances,
  validateLeaveAction,
  annualLeaveEntitlementForEmployee,
  isConfirmedPermanent,
  hrSetAnnualLeaveRemovesConfirmationLock,
  isFourteenDayPaidLeaveEmployee,
} = await import('../apps/dashboard/lib/leave-management-store');

const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');

const code = 'C2513';
const employee = await readEmployeeFromDbByCode(code);
if (!employee) throw new Error('Employee not found');

// Clear stale forfeited days that are not tied to carry-forward policy for this 14-day staffer.
const cleared = await pool.request()
  .input('Code', sql.NVarChar(40), code)
  .query(`
UPDATE [hris].[LeaveBalances]
SET [ForfeitedBalance]=0,
    [UpdatedAt]=SYSUTCDATETIME(),
    [ExceptionsJson]=N'[]',
    [SourceSystem]=N'DLE_Enterprise'
WHERE [EmployeeId]=@Code
  AND [LeaveType]=N'Annual Leave'
  AND ISNULL([ForfeitedBalance],0) > 0
  AND ISNULL([CarryForwardBalance],0) = 0;

SELECT @@ROWCOUNT AS rowsUpdated;
`);

// Re-sync so Current/Used/Accrued stay aligned to approved 2026 applications.
await syncLeaveBalances([employee]);

const balance = await pool.request()
  .input('Code', sql.NVarChar(40), code)
  .query(`
SELECT LeaveType, CurrentBalance, AccruedBalance, UsedBalance, PendingBalance,
       CarryForwardBalance, ForfeitedBalance, StatusName, ManualAnnualEntitlement, ExceptionsJson, UpdatedAt
FROM [hris].[LeaveBalances]
WHERE EmployeeId=@Code AND LeaveType=N'Annual Leave';
`);

const annual = balance.recordset[0];
const availableBalance = Number(annual?.CurrentBalance || 0);
const bodyBase = {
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
  startDate: '2026-12-14',
  endDate: '2026-12-31',
  confirmed: isConfirmedPermanent(employee) || hrSetAnnualLeaveRemovesConfirmationLock(annual?.ManualAnnualEntitlement),
  usesCarryForward: false,
  overlaps: false,
  blockedPeriod: false,
  availableBalance,
};

const payload = {
  balances: [{
    employeeId: code,
    leaveType: 'Annual Leave',
    currentBalance: availableBalance,
    pendingBalance: Number(annual?.PendingBalance || 0),
    manualAnnualEntitlement: annual?.ManualAnnualEntitlement,
  }],
  applications: [],
  summary: { pendingApplications: 0, pendingApprovals: 0 },
} as any;

console.log(JSON.stringify({
  employee: {
    code,
    name: employee.fullName,
    employmentType: employee.employmentType,
    fourteenDay: isFourteenDayPaidLeaveEmployee(employee),
    entitlement: annualLeaveEntitlementForEmployee(employee),
  },
  clearedForfeitedRows: cleared.recordset?.[0]?.rowsUpdated ?? cleared.rowsAffected,
  balanceAfter: annual,
  validate14: validateLeaveAction('apply', 'Employee', payload, { ...bodyBase, days: 14 }),
  validate7: validateLeaveAction('apply', 'Employee', payload, { ...bodyBase, days: 7 }),
}, null, 2));

process.exit(0);
