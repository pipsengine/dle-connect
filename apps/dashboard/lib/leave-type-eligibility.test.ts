/**
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/lib/leave-type-eligibility.test.ts
 */
import {
  isFourteenDayPaidLeaveEmployee,
  isLeaveTypeEligibleForEmployee,
} from './leave-management-store';

const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(message);
};

const dailyRate = {
  employeeId: 'C0129',
  employeeCode: 'C0129',
  employmentType: 'Daily Rate',
  employeeCategory: 'Daily Rate',
  staffCategory: 'Daily Rate',
  payrollGroup: 'Daily Rate',
  salaryGrade: '',
  jobGrade: '',
  status: 'Active',
  gender: 'Male',
};

const permanent = {
  employeeId: 'P0001',
  employeeCode: 'P0001',
  employmentType: 'Permanent',
  employeeCategory: 'Permanent',
  staffCategory: 'Permanent',
  payrollGroup: 'Monthly',
  salaryGrade: '',
  jobGrade: '',
  status: 'Confirmed',
  gender: 'Female',
  confirmationDueDate: '2020-01-01',
  dateJoined: '2018-01-01',
  yearsOfService: 8,
};

assert(isFourteenDayPaidLeaveEmployee(dailyRate), 'daily rate is 14-day staff');
assert(isLeaveTypeEligibleForEmployee(dailyRate, 'Annual Leave'), 'daily rate gets annual');
assert(!isLeaveTypeEligibleForEmployee(dailyRate, 'Sick Leave'), 'daily rate no sick');
assert(!isLeaveTypeEligibleForEmployee(dailyRate, 'Exam Leave'), 'daily rate no exam');
assert(!isLeaveTypeEligibleForEmployee(dailyRate, 'Compassionate Leave'), 'daily rate no compassionate');
assert(!isLeaveTypeEligibleForEmployee(dailyRate, 'Maternity Leave'), 'male daily rate no maternity');

assert(isLeaveTypeEligibleForEmployee(permanent, 'Annual Leave'), 'permanent gets annual');
assert(isLeaveTypeEligibleForEmployee(permanent, 'Sick Leave'), 'permanent gets sick');
assert(isLeaveTypeEligibleForEmployee(permanent, 'Exam Leave'), 'permanent gets exam');
assert(isLeaveTypeEligibleForEmployee(permanent, 'Compassionate Leave'), 'permanent gets compassionate');
assert(isLeaveTypeEligibleForEmployee(permanent, 'Maternity Leave'), 'confirmed female permanent gets maternity');

console.log('leave-type-eligibility.test: OK');
