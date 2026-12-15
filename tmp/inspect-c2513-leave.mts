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
const { readPayrollEmployees } = await import('../apps/dashboard/lib/payroll-employee-source');
const {
  isFourteenDayPaidLeaveEmployee,
  isLeaveTypeEligibleForEmployee,
  annualLeaveEntitlementForEmployee,
  validateLeaveAction,
  isConfirmedPermanent,
  hrSetAnnualLeaveRemovesConfirmationLock,
} = await import('../apps/dashboard/lib/leave-management-store');

const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');

const code = 'C2513';
const employee = (await readEmployeeFromDbByCode(code))
  || (await readPayrollEmployees()).employees.find((row) =>
    [row.employeeId, row.employeeCode].some((value) => String(value || '').trim().toUpperCase() === code),
  )
  || null;

const balances = await pool.request()
  .input('Code', sql.NVarChar(40), code)
  .query(`
SELECT LeaveType, CurrentBalance, AccruedBalance, UsedBalance, PendingBalance, CarryForwardBalance,
       ForfeitedBalance, StatusName, ExceptionsJson, SourceSystem, ManualAnnualEntitlement, ManualBalanceReason, UpdatedAt
FROM [hris].[LeaveBalances]
WHERE EmployeeId = @Code
ORDER BY LeaveType;
`);

const apps = await pool.request()
  .input('Code', sql.NVarChar(40), code)
  .query(`
SELECT Id, LeaveType,
       CONVERT(varchar(10), StartDate, 23) AS StartDate,
       CONVERT(varchar(10), EndDate, 23) AS EndDate,
       Days, StatusName, WorkflowStage, ApprovalStatus,
       BalanceImpact, AvailableBalance, SourceSystem, ExceptionsJson, CreatedAt, UpdatedAt
FROM [hris].[LeaveApplications]
WHERE EmployeeId = @Code
ORDER BY CreatedAt DESC;
`);

const annual = balances.recordset.find((row: any) => /annual/i.test(String(row.LeaveType || '')));
const availableBalance = Number(annual?.CurrentBalance ?? (employee ? annualLeaveEntitlementForEmployee(employee) : 0));
const validation = employee ? validateLeaveAction('apply', 'Employee', {
  balances: annual ? [{
    employeeId: code,
    leaveType: 'Annual Leave',
    currentBalance: Number(annual.CurrentBalance || 0),
    pendingBalance: Number(annual.PendingBalance || 0),
    manualAnnualEntitlement: annual.ManualAnnualEntitlement,
  }] : [],
  applications: [],
  summary: { pendingApplications: 0, pendingApprovals: 0 },
} as any, {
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
  confirmed: isConfirmedPermanent(employee) || hrSetAnnualLeaveRemovesConfirmationLock(annual?.ManualAnnualEntitlement),
  usesCarryForward: false,
  overlaps: false,
  blockedPeriod: false,
  availableBalance,
}) : null;

console.log(JSON.stringify({
  directoryMatch: employee ? {
    employeeId: employee.employeeId,
    employeeCode: employee.employeeCode,
    fullName: employee.fullName,
    status: employee.status,
    employmentType: employee.employmentType,
    employeeCategory: employee.employeeCategory,
    staffCategory: employee.staffCategory,
    payrollGroup: employee.payrollGroup,
    salaryGrade: employee.salaryGrade,
    jobGrade: employee.jobGrade,
    dateJoined: (employee as any).dateJoined,
    confirmationDueDate: (employee as any).confirmationDueDate,
    probationEndDate: (employee as any).probationEndDate,
  } : null,
  fourteenDay: employee ? isFourteenDayPaidLeaveEmployee(employee) : null,
  confirmedPermanent: employee ? isConfirmedPermanent(employee) : null,
  annualEligible: employee ? isLeaveTypeEligibleForEmployee(employee, 'Annual Leave') : null,
  annualDaysPolicy: employee ? annualLeaveEntitlementForEmployee(employee) : null,
  availableBalance,
  balances: balances.recordset,
  applications: apps.recordset,
  validate14Days: validation,
}, null, 2));

process.exit(0);
