/**
 * Clear Sick/Exam/Compassionate bookable balances for 14-day leave staff.
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json tmp/clear-ineligible-c-code-leave.mts
 */
import fs from 'node:fs';
import path from 'node:path';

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
]) {
  loadEnvFile(path.join(root, rel));
}

const { getDleEnterpriseDbPool } = await import('../apps/dashboard/lib/dle-enterprise-db');
const { readPayrollEmployees } = await import('../apps/dashboard/lib/payroll-employee-source');
const {
  isFourteenDayPaidLeaveEmployee,
  PERMANENT_ONLY_LEAVE_TYPES,
} = await import('../apps/dashboard/lib/leave-management-store');

const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DLE Enterprise DB not configured');

const { employees } = await readPayrollEmployees();
const targets = employees.filter((employee) => isFourteenDayPaidLeaveEmployee(employee));
console.log(`Fourteen-day staff to clean: ${targets.length}`);

let updated = 0;
for (const employee of targets) {
  const keys = [...new Set(
    [employee.employeeId, employee.employeeCode, employee.sourceEmployeeId]
      .map((value) => String(value || '').trim())
      .filter(Boolean),
  )];
  if (!keys.length) continue;
  for (const leaveType of PERMANENT_ONLY_LEAVE_TYPES) {
    const keyParams = keys.map((_, index) => `@k${index}`).join(', ');
    const request = pool.request()
      .input('LeaveType', leaveType)
      .input('ExceptionsJson', JSON.stringify([
        'Cleared: not eligible for this leave type (contract/daily-rate/lumpsum/NYSC/IT — Annual Leave only)',
      ]));
    keys.forEach((key, index) => request.input(`k${index}`, key));
    const result = await request.query(`
UPDATE [hris].[LeaveBalances]
SET [CurrentBalance]=0,
    [AccruedBalance]=0,
    [PendingBalance]=0,
    [CarryForwardBalance]=0,
    [LiabilityValue]=0,
    [StatusName]=N'Blocked',
    [ExceptionsJson]=@ExceptionsJson,
    [SourceSystem]=N'DLE_Enterprise',
    [UpdatedAt]=SYSUTCDATETIME()
WHERE [LeaveType]=@LeaveType
  AND [EmployeeId] IN (${keyParams})
  AND (
    ISNULL([CurrentBalance],0) > 0
    OR ISNULL([AccruedBalance],0) > 0
    OR ISNULL([PendingBalance],0) > 0
    OR ISNULL([CarryForwardBalance],0) > 0
  );`);
    const n = Number(result.rowsAffected?.[0] || 0);
    if (n > 0) {
      updated += n;
      console.log(`Cleared ${leaveType} for ${employee.employeeCode || employee.employeeId} (${n} row)`);
    }
  }
}

const verify = await pool.request().query(`
SELECT TOP 20 b.[EmployeeId], b.[LeaveType], b.[CurrentBalance], b.[AccruedBalance], b.[SourceSystem], e.employment_type
FROM [hris].[LeaveBalances] b
LEFT JOIN [hris].[Employees] e ON e.employee_code = b.[EmployeeId]
WHERE b.[LeaveType] IN (N'Sick Leave', N'Compassionate Leave', N'Exam Leave')
  AND (
    ISNULL(b.[CurrentBalance],0) > 0
    OR ISNULL(b.[AccruedBalance],0) > 0
  )
  AND (
    e.employment_type LIKE N'%Contract%'
    OR e.employment_type LIKE N'%Daily%'
    OR e.employment_type LIKE N'%Casual%'
    OR b.[EmployeeId] LIKE N'C%'
    OR b.[EmployeeId] LIKE N'L%'
  )
ORDER BY b.[EmployeeId], b.[LeaveType];`);

console.log(JSON.stringify({ updatedRows: updated, remainingSample: verify.recordset }, null, 2));
process.exit(0);
