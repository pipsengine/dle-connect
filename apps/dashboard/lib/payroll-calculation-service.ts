import type { DleEmployeeDirectoryRow } from '@/lib/dle-enterprise-db';
import { applyPayrollEmployeeOptions } from '@/lib/payroll-employee-options-store';
import { invalidatePayrollEmployeeCache, payrollDataSourceInfo, readDirectoryEmployees, readPayrollEmployees } from '@/lib/payroll-employee-source';
import { mergeTimesheetDayRateEarnings, calculatePayrollEarnings, displayEmploymentGrade, resolvePayrollEarningProfile } from '@/lib/payroll-earnings-engine';
import { contractEmployeeCode, employeeStartsAfterPayrollPeriod, isEmployeeExcludedFromPayrollRun, isPensionEligibleStaff, isTimesheetWagePayrollEmployee, payrollActiveEmployees, payrollRunPackShortLabel, type PayrollRunExclusionEmployee } from '@/lib/payroll-employee-classification';
import { registerPayrollAdjustmentsChangeHandler, adjustmentsFileMtime } from '@/lib/payroll-period-earning-adjustments-store';
import { enterprisePayrollSourceLabel, isEnterprisePayrollPeriod } from '@/lib/payroll-enterprise-source';
import { activeTaxVersion, calculatePayrollTax, payrollInputFromEmployee, readPayrollTaxConfig } from '@/lib/payroll-tax-engine';
import { activePensionVersion, calculatePension, pensionInputFromEmployee, readPayrollPensionConfig } from '@/lib/payroll-pension-engine';
import { activeStatutoryFundsVersion, calculateStatutoryFunds, readStatutoryFundsConfig, statutoryFundInputFromEmployee } from '@/lib/payroll-statutory-funds-engine';
import { activeLoansVersion, calculateLoanRecovery, loanInputsFromApplications, readPayrollLoanApplications, readPayrollLoansConfig } from '@/lib/payroll-loans-engine';
import { normalizePayrollPeriod, syncLeaveAllowanceEventsForPayroll } from '@/lib/payroll-leave-allowance-store';
import { ensureDayrateScheduleOverrideLoaded } from '@/lib/dayrate-schedule-upload-sql';
import { ensureSalaryScheduleOverrideLoaded } from '@/lib/salary-schedule-upload-sql';
import { applySalaryScheduleCompanionPay, applySalaryScheduleEmployerCost, applySalaryScheduleFallbackForMissingGross, applySalaryScheduleOverrideToRecords, ngnSalaryScheduleKpi } from '@/lib/salary-schedule-overlay';
import { persistAppliedPayrollSchedulesToHris } from '@/lib/payroll-schedule-hris-persist';
import { applyDayrateScheduleOverrideToRecords } from '@/lib/dayrate-schedule-overlay';
import { applyApprovedFinalSettlementsToRecords } from '@/lib/final-payroll-settlement-overlay';
import { normalizePayrollMatchKey } from '@/lib/sage-people-payroll-store';
import { buildTimesheetHoursMapForPayrollPeriod, type PayrollTimesheetHoursEntry } from '@/lib/timesheet-entry-store';
import { readBiometricClockedDaysForPeriod } from '@/lib/biometric-live-attendance-store';
import { dayrateBookedHours } from '@/lib/dayrate-schedule-xlsx';
import { findDayrateScheduleOverrideRow, readAppliedDayrateScheduleOverride } from '@/lib/dayrate-schedule-override-read';
import { portalCCodePayrollFeedApplies } from '@/lib/timesheet-portal-payroll-feed';
import { explicitPayrollDayRate, isPayrollProfileTimesheetSourcePeriod, payrollExcelAmountOverlayApplies } from '@/lib/payroll-source-of-truth';
import { normalizeBankSortCode, withNormalizedBankCodes } from '@/lib/payroll-bank-constants';
import { isDleUsdMdEmployee, isDleUsdPayrollEmployee } from '@/lib/payroll-bank-schedule-packs';
import { applyLockedPayrollPackage, applyLockedPayrollPackageToRecords } from '@/lib/locked-payroll-package';
import { applySeptemberExcelNairaPackage, septemberExcelNairaPackageFor } from '@/lib/september-excel-naira-package';
import {
  applyGmOperationsGoalSeek,
  applyGmOperationsGoalSeekToRecords,
  GM_OPERATIONS_FALLBACK_FX,
  gmOperationsGoalSeekApplies,
} from '@/lib/gm-operations-goal-seek';
import { applyNayakGoalSeek, applyNayakGoalSeekToRecords } from '@/lib/nayak-goal-seek';
import { applySeniorUsdHalfPackage, applySeniorUsdHalfPackageToRecords } from '@/lib/senior-usd-half-package';
import { resolvePayrollRunUsdNgnRate } from '@/lib/payroll-run-fx';
import { resolvePayCurrency } from '@/lib/payroll-currency';
import { payrollPeriodLabel } from '@/lib/payroll-period-store';
import { findPayrollScheduleScope, resolvePayrollCompany, type PayrollCompany } from '@/lib/payroll-schedule-scope';
import { computePayrollReadinessStatus, enrichCalculationRecordsWithReadiness, summarizePayrollReadiness, type PayrollReadinessStatus } from '@/lib/payroll-readiness';
import { partitionPayrollIssues, payrollToleranceActive, reapplyPayrollValidationPolicy } from '@/lib/payroll-tolerance';
import type { PayrollRunSnapshot } from '@/lib/payroll-run-store';

export type PayrollRecordStatus = 'Ready' | 'Review' | 'Blocked';
export type PayrollTone = 'blue' | 'green' | 'amber' | 'red' | 'violet' | 'cyan' | 'slate';

export type PayrollCalculationRecord = {
  recordKey: string;
  employeeId: string;
  employeeCode: string;
  fullName: string;
  department: string;
  businessUnit: string;
  location: string;
  companyCode?: string;
  companyName?: string;
  jobTitle: string;
  employmentType: string;
  employmentStatus: string;
  payrollGroup: string;
  salaryGrade: string;
  jobGrade?: string;
  employmentGrade?: string;
  payCurrency: string;
  hasDualCurrencyPayroll?: boolean;
  usdPackageGross?: number | null;
  companionNgnPay?: {
    grossPay: number;
    totalDeductions: number;
    netPay: number;
    employerCost: number;
    shareLabel: string;
  } | null;
  /** Fixed naira equivalent of the dollar gross. Display only — not a second payment. */
  lockedNgnGross?: number | null;
  paymentRun: string;
  basePay: number;
  allowances: number;
  grossPay: number;
  periodPackageGross?: number;
  taxablePay: number;
  nonTaxablePay: number;
  earningProfile: string;
  earningProfileId: string;
  paye: number;
  pensionEmployee: number;
  pensionEmployer: number;
  statutoryEmployee: number;
  statutoryEmployer: number;
  loanRecovery: number;
  otherDeductions: number;
  totalDeductions: number;
  netPay: number;
  employerCost: number;
  deductionRatio: number;
  timesheetDaysWorked: number | null;
  timesheetWeekdayDays?: number | null;
  timesheetSaturdayDays?: number | null;
  timesheetSundayDays?: number | null;
  timesheetTotalDaysWorked?: number | null;
  timesheetBookedHours: number | null;
  sageActual: null | {
    employeeCode: string;
    directoryEmployeeCode: string;
    employeePayPeriodId: number;
    lastCalcDate: string | null;
    grossPay: number | null;
    taxablePay: number | null;
    paye: number | null;
    pensionEmployee: number | null;
    totalDeductions: number | null;
    netPay: number | null;
  };
  discrepancies: {
    status: 'Matched' | 'Variance' | 'Missing Sage';
    grossVariance: number | null;
    netVariance: number | null;
    deductionVariance: number | null;
  };
  status: PayrollRecordStatus;
  readinessStatus: PayrollReadinessStatus;
  issues: string[];
  payrollStatus: PayrollRecordStatus;
  riskSeverity: 'High' | 'Medium' | 'Low';
  exceptionCount: number;
  exceptions: string[];
  deferredWarnings: string[];
  deductions: number;
  pension: number;
  isDailyRate: boolean;
  ratePerDay: number | null;
  ratePerHour: number | null;
  hoursPerDay: number | null;
  bankName?: string;
  accountNo?: string;
  accountName?: string;
  bankCode?: string;
  branchName?: string;
  branchCode?: string;
  sortCode?: string;
  setupAssignedToPayroll: boolean;
  nhfApplicable: boolean;
  salaryStructure: string;
  earningLines: Array<Record<string, unknown>>;
  annualBenefitLines: Array<Record<string, unknown>>;
  deductionLines: Array<{ code: string; label: string; amount: number }>;
};

export type PayrollCalculationSummary = {
  employees: number;
  payrollEligible: number;
  ready: number;
  review: number;
  blocked: number;
  blockedEmployees: number;
  readyEmployees: number;
  reviewEmployees: number;
  readinessReadyEmployees: number;
  readinessAwaitingTimesheetEmployees: number;
  readinessReviewEmployees: number;
  readinessBlockedEmployees: number;
  basePay: number;
  allowances: number;
  grossPay: number;
  totalDeductions: number;
  deductions: number;
  netPay: number;
  employerCost: number;
  sageGrossPay: number;
  sageNetPay: number;
  grossVariance: number;
  netVariance: number;
  discrepancyCount: number;
  exceptionCount: number;
  deferredExceptionCount: number;
  averageDeductionRatio: number;
  payrollCoveragePct: number;
  /** HR Salary Schedule Summary (DLE Staff + DLE Contract) when an overlay is applied. */
  scheduleNetPay: number;
  scheduleGrossPay: number;
  scheduleEmployees: number;
};

export type PayrollCalculationResult = {
  generatedAt: string;
  source: string;
  dataSource: ReturnType<typeof payrollDataSourceInfo>;
  period: string;
  periodLabel: string;
  configurations: Record<string, { id: string; name: string; effectiveFrom: string }>;
  summary: PayrollCalculationSummary;
  records: PayrollCalculationRecord[];
  breakdowns: {
    byPayrollGroup: Array<{ label: string; employees: number; grossPay: number; netPay: number; exceptions: number }>;
    byDepartment: Array<{ label: string; employees: number; grossPay: number; netPay: number; exceptions: number }>;
    byEmploymentType: Array<{ label: string; employees: number; grossPay: number; netPay: number; exceptions: number }>;
    byComponent: Array<{ id: string; label: string; amount: number; tone: PayrollTone; payer: 'Employee' | 'Employer' | 'Both' }>;
  };
  controls: Array<{ id: string; label: string; status: string; detail: string; tone: PayrollTone }>;
  toleranceMode: boolean;
  enterpriseSourceActive: boolean;
};

const roundMoney = (value: number) => Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
const compact = (value: unknown) => String(value || '').trim();
const activeStatus = (value: unknown) => !compact(value).toLowerCase().match(/terminated|resigned|retired|inactive|deceased/);

const packageSetupEmployee = (employee: DleEmployeeDirectoryRow): DleEmployeeDirectoryRow => ({
  ...employee,
  // Keep configured package earning/deduction setup. Contributions snapshots are not formula inputs.
  sagePayrollContributions: undefined,
});

/** Dual-currency staff: NGN package lives on the DLE (local) run. */
const dualCurrencyLocalEmployee = (employee: DleEmployeeDirectoryRow): DleEmployeeDirectoryRow | null => {
  const localLines = employee.sageLocalPayrollEarnings || [];
  if (!employee.hasDualCurrencyPayroll || localLines.length === 0) return null;
  const localGrade = inferNgnGradeFromLocalEarnings(localLines) || employee.salaryGrade || employee.jobGrade;
  const localPayeRules = employee.payeCalculation
    ? {
        ...employee.payeCalculation,
        // USD-only PAYE controls must not drive the Naira run.
        usdFlatRate: undefined,
        monthlyPayeOverride: undefined,
        // ngnMonthlyPayeOverride is intentionally kept for the local NGN package.
      }
    : undefined;
  return {
    ...employee,
    payCurrency: employee.localPayCurrency || 'NGN',
    payrollGroup: employee.localPayrollGroup || 'DLE',
    periodSalary: employee.localPeriodSalary ?? employee.periodSalary,
    salaryGrade: localGrade,
    jobGrade: localGrade,
    payeCalculation: localPayeRules,
    sagePayrollEarnings: localLines,
    // Package deduction setup may seed additional EE pension; never copied as computed PAYE.
    sagePayrollDeductions: employee.sageLocalPayrollDeductions,
  };
};

const inferNgnGradeFromLocalEarnings = (
  lines: Array<{ code?: string | null; name?: string | null }>,
) => {
  const blob = lines.map((line) => `${line.code || ''} ${line.name || ''}`).join(' ').toUpperCase();
  if (/\bSNM|SENIOR MANAGEMENT/.test(blob)) return 'SNM - SENIOR MANAGEMENT';
  if (/\bMGT|MANAGEMENT/.test(blob)) return 'MGT - MANAGEMENT';
  if (/\bSNR|SENIOR\b/.test(blob)) return 'SNR - SENIOR';
  if (/\bJNR|JUNIOR/.test(blob)) return 'JNR - JUNIOR';
  return null;
};

/** Dual-currency staff: USD package lives on the DLE_USD (primary) run. */
const dualCurrencyUsdEmployee = (employee: DleEmployeeDirectoryRow): DleEmployeeDirectoryRow => ({
  ...employee,
  payCurrency: 'USD',
  payrollGroup: /USD/i.test(compact(employee.payrollGroup)) ? compact(employee.payrollGroup) : 'DLE_USD',
  periodSalary: Number(employee.periodSalary || 0) || usdPackageGrossFromEmployee(employee) || employee.periodSalary,
});

const employeeIsUsdPayrollPrimary = (employee: DleEmployeeDirectoryRow) =>
  resolvePayCurrency({
    payCurrency: employee.payCurrency,
    payrollGroup: employee.payrollGroup,
    salaryGrade: employee.salaryGrade,
    jobGrade: employee.jobGrade,
    businessUnit: employee.businessUnit,
  }) === 'USD'
  || /USD/i.test(compact(employee.payrollGroup));

const usdPackageGrossFromEmployee = (employee: DleEmployeeDirectoryRow) => {
  const lines = employee.sagePayrollEarnings || [];
  if (lines.length > 0) {
    return roundMoney(lines.reduce((sum, line) => sum + Number(line.amount || 0), 0));
  }
  const period = Number(employee.periodSalary || 0);
  return period > 0 ? roundMoney(period) : null;
};

const moneyVariance = (actual: number | null | undefined, expected: number | null | undefined) =>
  roundMoney(Number(expected || 0) - Number(actual || 0));

const varianceStatus = (variance: number, threshold = 1) => (Math.abs(variance) <= threshold ? 'Matched' : 'Variance');

const statusFromIssues = (issues: string[]): PayrollRecordStatus => {
  if (issues.some((issue) => /missing|not payroll active|no active|pay amount is missing/i.test(issue))) return 'Blocked';
  return issues.length ? 'Review' : 'Ready';
};

const contractPayrollCode = (employee: DleEmployeeDirectoryRow) => {
  const code = compact(employee.employeeCode || employee.employeeId).toUpperCase();
  return contractEmployeeCode(employee) || /^L\d+/.test(code);
};

const skipSageVarianceCheck = (employee: DleEmployeeDirectoryRow, dailyRateEmployee: boolean, toleranceMode: boolean, enterpriseSourceActive: boolean) =>
  enterpriseSourceActive || toleranceMode || dailyRateEmployee || contractPayrollCode(employee);

const dailyRateValues = (employee: DleEmployeeDirectoryRow, _dailyRateEmployee: boolean) => {
  const hoursPerPeriod = Number(employee.hoursPerPeriod || 0);
  const { ratePerDay, ratePerHour, hoursPerDay } = explicitPayrollDayRate(employee);
  const workingDays = hoursPerPeriod > 0 && hoursPerDay > 0 ? hoursPerPeriod / hoursPerDay : 22;
  return { ratePerDay, ratePerHour, hoursPerDay, workingDays };
};

const resolveBiometricClockedDays = (
  employee: Pick<DleEmployeeDirectoryRow, 'employeeId' | 'employeeCode' | 'id' | 'fullName'> & { sourceEmployeeId?: string | null },
  clockedDays: Map<string, number>,
) => {
  const keys = [
    employee.employeeId,
    employee.employeeCode,
    employee.id,
    employee.sourceEmployeeId,
  ]
    .flatMap((key) => {
      const raw = compact(key);
      const normalized = normalizePayrollMatchKey(raw);
      const stripped = raw.replace(/^(P|IT|NYSC|L|C)(?=\d)/i, '');
      return [raw, normalized, compact(stripped), normalizePayrollMatchKey(stripped)];
    })
    .map((key) => compact(key).toUpperCase())
    .filter(Boolean);
  for (const key of keys) {
    const days = clockedDays.get(key);
    if (days != null && days > 0) return days;
  }
  return 0;
};

export const readApprovedTimesheetHoursForPayrollPeriod = async (period: string) => buildTimesheetHoursMapForPayrollPeriod(period);

const resolveTimesheetHoursForEmployee = (
  employee: Pick<DleEmployeeDirectoryRow, 'employeeId' | 'employeeCode' | 'id' | 'fullName'>,
  timesheetHours: Map<string, PayrollTimesheetHoursEntry>,
) => {
  const keys = [employee.employeeId, employee.employeeCode, employee.id, employee.fullName, normalizePayrollMatchKey(employee.employeeId), normalizePayrollMatchKey(employee.employeeCode), normalizePayrollMatchKey(employee.fullName)]
    .map((key) => compact(key))
    .filter(Boolean);
  return keys.map((key) => timesheetHours.get(key) || timesheetHours.get(normalizePayrollMatchKey(key))).find(Boolean) || null;
};

const applyDailyRateFromTimesheets = (
  employee: DleEmployeeDirectoryRow,
  amounts: ReturnType<typeof calculatePayrollEarnings>,
  timesheetHours: Map<string, PayrollTimesheetHoursEntry>,
  period: string,
) => {
  const profileId = resolvePayrollEarningProfile(employee);
  if (!isTimesheetWagePayrollEmployee(employee, profileId)) return amounts;

  const rates = dailyRateValues(employee, true);
  const timesheet = resolveTimesheetHoursForEmployee(employee, timesheetHours);
  const portalFeed = portalCCodePayrollFeedApplies(period) && contractEmployeeCode(employee);
  const excel = portalFeed ? null : findDayrateScheduleOverrideRow(period, employee);
  const appliedSchedule = portalFeed ? null : readAppliedDayrateScheduleOverride(period);
  // Once HR stores a dayrate schedule it defines the payable roster as well as the
  // amounts, so anyone absent from the sheet is out of this run. The Excel export
  // already builds its roster from the sheet; the run has to agree with it.
  // With no stored schedule, the timesheet remains the roster.
  if (appliedSchedule?.rows?.length && !excel) {
    return {
      ...amounts,
      periodPackageGross: 0,
      grossPay: 0,
      basePay: 0,
      allowances: 0,
      taxablePay: 0,
      nonTaxablePay: 0,
      earningLines: [],
      paidEarningLines: [],
      annualBenefitLines: amounts.annualBenefitLines || [],
      profileName: 'Daily Rate (Not In HR Dayrate Schedule — Excluded)',
    };
  }
  let weekdayDays = 0;
  if (excel) {
    weekdayDays = excel.weekdayDays > 0 ? excel.weekdayDays : 0;
  } else if (timesheet) {
    weekdayDays = timesheet.weekdayDays != null
      ? timesheet.weekdayDays
      : (timesheet.daysWorked > 0
        ? timesheet.daysWorked
        : (timesheet.bookedHours > 0 ? timesheet.bookedHours / rates.hoursPerDay : 0));
  }
  const saturdayHours = excel ? Number(excel.saturdayHours || 0) : Number(timesheet?.saturdayHours || 0);
  const sundayHours = excel ? Number(excel.sundayHours || 0) : Number(timesheet?.sundayHours || 0);
  const publicHolidayHours = excel ? Number(excel.publicHolidayHours || 0) : Number(timesheet?.publicHolidayHours || 0);
  const nightDays = excel && Number(excel.nightAmt || 0) > 0 ? 0 : Number(excel?.nightDays || timesheet?.nightDays || 0);
  const weekendHours = saturdayHours + sundayHours + publicHolidayHours;
  const excelHasPay = Boolean(excel && (
    dayrateBookedHours(excel) > 0
    || Number(excel.excelWeekdayEarning || 0) > 0
    || Number(excel.excelGross || 0) > 0
  ));
  // Daily-rate staff are timesheet-driven only when no dayrate schedule is stored.
  // A stored schedule can still pay weekday earnings, OT, or weekend hours when weekday days are zero.
  if (weekdayDays <= 0 && weekendHours <= 0 && nightDays <= 0 && !excelHasPay) {
    return {
      ...amounts,
      periodPackageGross: 0,
      grossPay: 0,
      basePay: 0,
      allowances: 0,
      taxablePay: 0,
      nonTaxablePay: 0,
      earningLines: [],
      paidEarningLines: [],
      annualBenefitLines: amounts.annualBenefitLines || [],
      profileName: 'Daily Rate (No Timesheet — Excluded)',
    };
  }

  const sheetRate = excel && Number(excel.excelDailyRate || 0) > 0 ? Number(excel.excelDailyRate) : 0;
  const ratePerDay = sheetRate || rates.ratePerDay || (rates.ratePerHour > 0 ? rates.ratePerHour * rates.hoursPerDay : 0);
  if (ratePerDay <= 0) {
    return {
      ...amounts,
      periodPackageGross: 0,
      grossPay: 0,
      basePay: 0,
      allowances: 0,
      taxablePay: 0,
      nonTaxablePay: 0,
      earningLines: [],
      paidEarningLines: [],
      annualBenefitLines: amounts.annualBenefitLines || [],
      profileName: 'Daily Rate (No Rate — Blocked)',
    };
  }
  const merged = mergeTimesheetDayRateEarnings(employee, {
    ratePerDay,
    daysWorked: weekdayDays,
    weekdayOvertimeHours: timesheet?.weekdayOvertimeHours,
    saturdayHours,
    sundayHours,
    publicHolidayHours,
    nightDays,
    period,
  });
  return {
    ...merged,
    profileName: excel
      ? 'Daily Rate (HR Dayrate Schedule Override)'
      : merged.profileName.includes('Sage Aligned')
        ? 'Daily Rate (Timesheet Driven, Sage Aligned)'
        : 'Daily Rate (Timesheet Driven)',
  };
};

export const groupPayrollCalculationRecords = (records: PayrollCalculationRecord[], key: keyof PayrollCalculationRecord) =>
  Array.from(
    records.reduce((map, record) => {
      const label = String(record[key] || 'Unassigned');
      const current = map.get(label) || { label, employees: 0, grossPay: 0, netPay: 0, exceptions: 0 };
      current.employees += 1;
      current.grossPay += record.grossPay;
      current.netPay += record.netPay;
      current.exceptions += record.exceptionCount;
      map.set(label, current);
      return map;
    }, new Map<string, { label: string; employees: number; grossPay: number; netPay: number; exceptions: number }>()).values(),
  )
    .map((item) => ({ ...item, grossPay: roundMoney(item.grossPay), netPay: roundMoney(item.netPay) }))
    .sort((a, b) => b.grossPay - a.grossPay);

/** KPI / summary money must not mix USD package rows into NGN totals. */
const isNgnPayrollRecord = (record: Pick<PayrollCalculationRecord, 'payCurrency' | 'payrollGroup'>) =>
  !isDleUsdPayrollEmployee(record);

/** Prefer NGN rows for pack summaries; fall back to all rows when the filtered set is USD-only. */
export const summaryPayrollRecords = (records: PayrollCalculationRecord[]) => {
  const ngn = records.filter(isNgnPayrollRecord);
  return ngn.length > 0 ? ngn : records;
};

const sumPayrollMoneyTotals = (records: PayrollCalculationRecord[]) =>
  records.reduce(
    (sum, record) => ({
      basePay: sum.basePay + Number(record.basePay || 0),
      allowances: sum.allowances + Number(record.allowances || 0),
      grossPay: sum.grossPay + Number(record.grossPay || 0),
      deductions: sum.deductions + Number(record.totalDeductions || 0),
      netPay: sum.netPay + Number(record.netPay || 0),
      employerCost: sum.employerCost + Number(record.employerCost || 0),
      sageGrossPay: sum.sageGrossPay + Number(record.sageActual?.grossPay || 0),
      sageNetPay: sum.sageNetPay + Number(record.sageActual?.netPay || 0),
      paye: sum.paye + Number(record.paye || 0),
      pensionEmployee: sum.pensionEmployee + Number(record.pensionEmployee || 0),
      pensionEmployer: sum.pensionEmployer + Number(record.pensionEmployer || 0),
      statutoryEmployee: sum.statutoryEmployee + Number(record.statutoryEmployee || 0),
      statutoryEmployer: sum.statutoryEmployer + Number(record.statutoryEmployer || 0),
      loanRecovery: sum.loanRecovery + Number(record.loanRecovery || 0),
    }),
    {
      basePay: 0,
      allowances: 0,
      grossPay: 0,
      deductions: 0,
      netPay: 0,
      employerCost: 0,
      sageGrossPay: 0,
      sageNetPay: 0,
      paye: 0,
      pensionEmployee: 0,
      pensionEmployer: 0,
      statutoryEmployee: 0,
      statutoryEmployer: 0,
      loanRecovery: 0,
    },
  );

/** Split a full-period calculation into a salaried or daily-rate pack (cost totals follow the filtered set). */
export const filterPayrollCalculationByPack = (
  calculation: PayrollCalculationResult,
  pack: import('@/lib/payroll-employee-classification').PayrollRunPack,
  company?: import('@/lib/payroll-schedule-scope').PayrollCompany | null,
): PayrollCalculationResult => {
  const records = calculation.records.filter((record) => {
    if (pack === 'daily-rate') {
      if (!record.isDailyRate) return false;
      if (Number(record.grossPay || 0) <= 0) return false;
    } else if (record.isDailyRate) {
      return false;
    }
    if (company) return resolvePayrollCompany(record) === company;
    return true;
  });
  const summaryRecords = summaryPayrollRecords(records);
  const ready = summaryRecords.filter((record) => record.status === 'Ready');
  const review = summaryRecords.filter((record) => record.status === 'Review');
  const blocked = summaryRecords.filter((record) => record.status === 'Blocked');
  const readiness = summarizePayrollReadiness(summaryRecords);
  const exceptionCount = summaryRecords.reduce((sum, record) => sum + Number(record.exceptionCount || 0), 0);
  const deferredExceptionCount = summaryRecords.reduce((sum, record) => sum + Number(record.deferredWarnings?.length || 0), 0);
  const totals = sumPayrollMoneyTotals(summaryRecords);
  const scheduleKpi = pack !== 'daily-rate' && company
    ? ngnSalaryScheduleKpi(calculation.period, company)
    : null;
  // Live schedule rows are authoritative. Excel Summary KPI can lag CONT.STAFF detail / omit MD NGN.
  const netPay = roundMoney(totals.netPay);
  const grossPay = roundMoney(totals.grossPay);
  const deductions = roundMoney(totals.deductions);
  const employees = summaryRecords.length;
  const readyCount = ready.length;
  const component = (componentId: string, label: string, amount: number, tone: PayrollTone, payer: 'Employee' | 'Employer' | 'Both') =>
    ({ id: componentId, label, amount: roundMoney(amount), tone, payer });
  const packLabel = company ? findPayrollScheduleScope(pack, company).shortLabel : payrollRunPackShortLabel(pack);
  return {
    ...calculation,
    periodLabel: `${calculation.periodLabel} · ${packLabel}`,
    summary: {
      ...calculation.summary,
      employees,
      payrollEligible: employees,
      ready: readyCount,
      review: review.length,
      blocked: blocked.length,
      readyEmployees: readyCount,
      reviewEmployees: review.length,
      blockedEmployees: blocked.length,
      readinessReadyEmployees: readiness.readinessReadyEmployees,
      readinessAwaitingTimesheetEmployees: readiness.readinessAwaitingTimesheetEmployees,
      readinessReviewEmployees: readiness.readinessReviewEmployees,
      readinessBlockedEmployees: readiness.readinessBlockedEmployees,
      basePay: roundMoney(totals.basePay),
      allowances: roundMoney(totals.allowances),
      grossPay,
      totalDeductions: deductions,
      deductions,
      netPay,
      employerCost: roundMoney(totals.employerCost),
      sageGrossPay: roundMoney(totals.sageGrossPay),
      sageNetPay: roundMoney(totals.sageNetPay),
      grossVariance: roundMoney(totals.sageGrossPay - grossPay),
      netVariance: roundMoney(totals.sageNetPay - netPay),
      exceptionCount,
      deferredExceptionCount,
      averageDeductionRatio: grossPay > 0 ? roundMoney(deductions / grossPay) : 0,
      payrollCoveragePct: summaryRecords.length
        ? Math.round((summaryRecords.filter((record) => record.setupAssignedToPayroll).length / summaryRecords.length) * 1000) / 10
        : 0,
      scheduleNetPay: scheduleKpi?.netPay ?? 0,
      scheduleGrossPay: scheduleKpi?.grossPay ?? 0,
      scheduleEmployees: scheduleKpi?.employees ?? 0,
    },
    records,
    breakdowns: {
      byPayrollGroup: groupPayrollCalculationRecords(summaryRecords, 'payrollGroup'),
      byDepartment: groupPayrollCalculationRecords(summaryRecords, 'department').slice(0, 12),
      byEmploymentType: groupPayrollCalculationRecords(summaryRecords, 'employmentType'),
      byComponent: [
        component('paye', 'PAYE', totals.paye, 'violet', 'Employee'),
        component('pension-employee', 'Employee Pension', totals.pensionEmployee, 'blue', 'Employee'),
        component('statutory-employee', 'NHF/Statutory Employee', totals.statutoryEmployee, 'cyan', 'Employee'),
        component('loan', 'Loan Recovery', totals.loanRecovery, 'amber', 'Employee'),
        component('pension-employer', 'Employer Pension', totals.pensionEmployer, 'green', 'Employer'),
        component('statutory-employer', 'NSITF/ITF Employer', totals.statutoryEmployer, 'slate', 'Employer'),
      ],
    },
    controls: [
      ...calculation.controls.filter((item) => item.id !== 'pack-split'),
      {
        id: 'pack-split',
        label: 'Payroll Pack',
        status: packLabel,
        detail: pack === 'daily-rate'
          ? 'Contract daily-rate staff with booked timesheet hours only. Zero timesheet / zero gross excluded. Cost = approved timesheet days × rate.'
          : 'Permanent, lumpsum, NYSC/IT and other non–daily-rate staff. Timesheet PROCESS/POST feeds OT separately; this pack uses salary/stipend profiles.',
        tone: pack === 'daily-rate' ? 'amber' : 'blue',
      },
    ],
  };
};

const PAYROLL_CALC_CACHE_TTL_MS = Number(process.env.HRIS_PAYROLL_CALC_CACHE_MS || 300000);
const PAYROLL_CONFIG_CACHE_MS = Number(process.env.HRIS_PAYROLL_CONFIG_CACHE_MS || 300000);
const payrollCalculationCache = new Map<string, {
  key: string;
  expiresAt: number;
  result?: PayrollCalculationResult;
  inFlight?: Promise<PayrollCalculationResult>;
}>();

type PayrollConfigBundle = {
  expiresAt: number;
  taxConfig: Awaited<ReturnType<typeof readPayrollTaxConfig>>;
  pensionConfig: Awaited<ReturnType<typeof readPayrollPensionConfig>>;
  fundsConfig: Awaited<ReturnType<typeof readStatutoryFundsConfig>>;
  loansConfig: Awaited<ReturnType<typeof readPayrollLoansConfig>>;
  loanApplications: Awaited<ReturnType<typeof readPayrollLoanApplications>>;
};

let payrollConfigCache: PayrollConfigBundle | null = null;

const readPayrollConfigBundle = async () => {
  const now = Date.now();
  if (payrollConfigCache && payrollConfigCache.expiresAt > now) return payrollConfigCache;
  const [taxConfig, pensionConfig, fundsConfig, loansConfig, loanApplications] = await Promise.all([
    readPayrollTaxConfig(),
    readPayrollPensionConfig(),
    readStatutoryFundsConfig(),
    readPayrollLoansConfig(),
    readPayrollLoanApplications(),
  ]);
  payrollConfigCache = {
    expiresAt: now + PAYROLL_CONFIG_CACHE_MS,
    taxConfig,
    pensionConfig,
    fundsConfig,
    loansConfig,
    loanApplications,
  };
  return payrollConfigCache;
};

export const invalidatePayrollConfigCache = () => {
  payrollConfigCache = null;
};

const readEmployeesForPayrollCalculation = async (period: string) => {
  if (isEnterprisePayrollPeriod(period)) {
    const directory = await readDirectoryEmployees();
    return {
      ...directory,
      employees: await applyPayrollEmployeeOptions(payrollActiveEmployees(directory.employees)),
    };
  }
  return readPayrollEmployees();
};

const emptyPayrollSummary = (): PayrollCalculationSummary => ({
  employees: 0,
  payrollEligible: 0,
  ready: 0,
  review: 0,
  blocked: 0,
  blockedEmployees: 0,
  readyEmployees: 0,
  reviewEmployees: 0,
  readinessReadyEmployees: 0,
  readinessAwaitingTimesheetEmployees: 0,
  readinessReviewEmployees: 0,
  readinessBlockedEmployees: 0,
  basePay: 0,
  allowances: 0,
  grossPay: 0,
  totalDeductions: 0,
  deductions: 0,
  netPay: 0,
  employerCost: 0,
  sageGrossPay: 0,
  sageNetPay: 0,
  grossVariance: 0,
  netVariance: 0,
  discrepancyCount: 0,
  exceptionCount: 0,
  deferredExceptionCount: 0,
  averageDeductionRatio: 0,
  payrollCoveragePct: 0,
  scheduleNetPay: 0,
  scheduleGrossPay: 0,
  scheduleEmployees: 0,
});

const snapshotSummaryFromRecords = (snapshot: PayrollRunSnapshot, records: PayrollCalculationRecord[]) => {
  const raw = snapshot.summary as Record<string, number>;
  const ready = Number(raw.readyEmployees ?? raw.ready ?? records.filter((record) => record.payrollStatus === 'Ready').length);
  const review = Number(raw.reviewEmployees ?? raw.review ?? records.filter((record) => record.payrollStatus === 'Review').length);
  const blocked = Number(raw.blockedEmployees ?? raw.blocked ?? records.filter((record) => record.payrollStatus === 'Blocked').length);
  const employees = Number(raw.employees ?? records.length);
  const payrollEligible = Number(raw.payrollEligible ?? records.filter((record) => !['Terminated', 'Resigned', 'Retired', 'Inactive'].includes(record.employmentStatus)).length);
  return {
    employees,
    payrollEligible,
    readyEmployees: ready,
    reviewEmployees: review,
    blockedEmployees: blocked,
    basePay: roundMoney(Number(raw.basePay ?? records.reduce((sum, record) => sum + Number(record.basePay || 0), 0))),
    allowances: roundMoney(Number(raw.allowances ?? records.reduce((sum, record) => sum + Number(record.allowances || 0), 0))),
    grossPay: roundMoney(Number(raw.grossPay ?? records.reduce((sum, record) => sum + Number(record.grossPay || 0), 0))),
    deductions: roundMoney(Number(raw.deductions ?? raw.totalDeductions ?? records.reduce((sum, record) => sum + Number(record.deductions || 0), 0))),
    netPay: roundMoney(Number(raw.netPay ?? records.reduce((sum, record) => sum + Number(record.netPay || 0), 0))),
    exceptionCount: Number(raw.exceptionCount ?? records.reduce((sum, record) => sum + Number(record.exceptionCount || 0), 0)),
    deferredExceptionCount: Number(raw.deferredExceptionCount ?? records.reduce((sum, record) => sum + Number(record.deferredWarnings?.length || 0), 0)),
  };
};

const buildPayrollCalculationShell = async (
  period: string,
  options?: { fromSnapshot?: boolean; employeeCount?: number },
): Promise<PayrollCalculationResult> => {
  const toleranceMode = payrollToleranceActive(period);
  const enterpriseSourceActive = isEnterprisePayrollPeriod(period);
  const fromSnapshot = Boolean(options?.fromSnapshot);
  const [employeeSource, { taxConfig, pensionConfig, fundsConfig, loansConfig }] = await Promise.all([
    fromSnapshot ? Promise.resolve(null) : readEmployeesForPayrollCalculation(period),
    readPayrollConfigBundle(),
  ]);
  const taxVersion = activeTaxVersion(taxConfig);
  const pensionVersion = activePensionVersion(pensionConfig);
  const fundsVersion = activeStatutoryFundsVersion(fundsConfig);
  const loansVersion = activeLoansVersion(loansConfig);
  if (!taxVersion || !pensionVersion || !fundsVersion || !loansVersion) {
    throw new Error('One or more active payroll configuration versions are missing.');
  }
  return {
    generatedAt: new Date().toISOString(),
    source: fromSnapshot ? 'Frozen payroll run snapshot' : enterprisePayrollSourceLabel(period),
    dataSource: fromSnapshot
      ? payrollDataSourceInfo({
          source: enterpriseSourceActive ? 'DLE_Enterprise HRIS' : 'Local HRIS payroll cache',
          databaseAvailable: true,
          warning: null,
          employees: [],
        })
      : payrollDataSourceInfo(employeeSource!),
    period,
    periodLabel: payrollPeriodLabel(period),
    configurations: {
      tax: { id: taxVersion.id, name: taxVersion.name, effectiveFrom: taxVersion.effectiveFrom },
      pension: { id: pensionVersion.id, name: pensionVersion.name, effectiveFrom: pensionVersion.effectiveFrom },
      statutoryFunds: { id: fundsVersion.id, name: fundsVersion.name, effectiveFrom: fundsVersion.effectiveFrom },
      loans: { id: loansVersion.id, name: loansVersion.name, effectiveFrom: loansVersion.effectiveFrom },
    },
    summary: emptyPayrollSummary(),
    records: [],
    breakdowns: {
      byPayrollGroup: [],
      byDepartment: [],
      byEmploymentType: [],
      byComponent: [],
    },
    controls: [
      {
        id: 'employees',
        label: 'Employee Source',
        status: fromSnapshot || employeeSource?.databaseAvailable ? 'Passed' : 'Review',
        detail: fromSnapshot
          ? `${Number(options?.employeeCount || 0)} employees from the stored payroll snapshot`
          : `${employeeSource?.employees.length || 0} employees loaded from ${employeeSource?.source || 'payroll'}`,
        tone: (fromSnapshot || employeeSource?.databaseAvailable ? 'green' : 'amber') as PayrollTone,
      },
      { id: 'config', label: 'Configuration Versions', status: 'Passed', detail: 'PAYE, pension, statutory funds, and loan policies resolved by active effective versions.', tone: 'blue' },
      { id: 'timesheets', label: 'Timesheet Payroll Feed', status: 'Snapshot', detail: 'Loaded from frozen payroll run snapshot.', tone: 'green' },
      { id: 'exceptions', label: 'Exception Gate', status: 'Snapshot', detail: 'Exception counts restored from frozen payroll run snapshot.', tone: 'blue' },
      ...(enterpriseSourceActive
        ? [{ id: 'enterprise-source', label: 'Authoritative Payroll Source', status: 'DLE_Enterprise', detail: 'Frozen payroll snapshot from DLE_Enterprise HRIS.', tone: 'green' as PayrollTone }]
        : [{ id: 'sage-discrepancy', label: 'Sage Comparison', status: 'Snapshot', detail: 'Loaded from frozen payroll run snapshot.', tone: 'blue' as PayrollTone }]),
    ],
    toleranceMode,
    enterpriseSourceActive,
  };
};

const snapshotViewCache = new Map<string, { expiresAt: number; value: PayrollCalculationResult }>();

export const buildPayrollCalculationFromSnapshot = async (period: string, snapshot: PayrollRunSnapshot): Promise<PayrollCalculationResult> => {
  const cacheKey = `${normalizePayrollPeriod(period) || period}:${snapshot.capturedAt}:${snapshot.records.length}`;
  const cachedView = snapshotViewCache.get(cacheKey);
  if (cachedView && cachedView.expiresAt > Date.now()) return cachedView.value;
  const shell = await buildPayrollCalculationShell(period, { fromSnapshot: true, employeeCount: snapshot.records.length });
  const toleranceMode = shell.toleranceMode;
  await ensureSalaryScheduleOverrideLoaded(normalizePayrollPeriod(period) || period);
  const payrollFx = await resolvePayrollRunUsdNgnRate(period).catch(() => null);
  const goalSeekFx = Number(payrollFx?.rate) > 0 ? Number(payrollFx?.rate) : GM_OPERATIONS_FALLBACK_FX;
  const records = applySeniorUsdHalfPackageToRecords(
    applyNayakGoalSeekToRecords(
      applySalaryScheduleEmployerCost(
        applySalaryScheduleCompanionPay(
          reapplyPayrollValidationPolicy(
            enrichCalculationRecordsWithReadiness(snapshot.records),
            toleranceMode,
          ),
          period,
        ),
        period,
      ),
      period,
      goalSeekFx,
    ),
    period,
    goalSeekFx,
  );
  const summary = snapshotSummaryFromRecords(snapshot, records);
  const readiness = summarizePayrollReadiness(records);
  const exceptionCount = records.reduce((sum, record) => sum + Number(record.exceptionCount || 0), 0);
  const deferredExceptionCount = records.reduce((sum, record) => sum + Number(record.deferredWarnings?.length || 0), 0);
  const totals = records.reduce(
    (sum, record) => ({
      paye: sum.paye + record.paye,
      pensionEmployee: sum.pensionEmployee + record.pensionEmployee,
      pensionEmployer: sum.pensionEmployer + record.pensionEmployer,
      statutoryEmployee: sum.statutoryEmployee + record.statutoryEmployee,
      statutoryEmployer: sum.statutoryEmployer + record.statutoryEmployer,
      loanRecovery: sum.loanRecovery + record.loanRecovery,
    }),
    { paye: 0, pensionEmployee: 0, pensionEmployer: 0, statutoryEmployee: 0, statutoryEmployer: 0, loanRecovery: 0 },
  );
  const component = (componentId: string, label: string, amount: number, tone: PayrollTone, payer: 'Employee' | 'Employer' | 'Both') =>
    ({ id: componentId, label, amount: roundMoney(amount), tone, payer });
  const result: PayrollCalculationResult = {
    ...shell,
    generatedAt: snapshot.capturedAt || shell.generatedAt,
    source: 'Frozen payroll run snapshot',
    summary: {
      ...shell.summary,
      employees: summary.employees,
      payrollEligible: summary.payrollEligible,
      ready: summary.readyEmployees,
      review: summary.reviewEmployees,
      blocked: summary.blockedEmployees,
      readyEmployees: summary.readyEmployees,
      reviewEmployees: summary.reviewEmployees,
      blockedEmployees: summary.blockedEmployees,
      readinessReadyEmployees: readiness.readinessReadyEmployees,
      readinessAwaitingTimesheetEmployees: readiness.readinessAwaitingTimesheetEmployees,
      readinessReviewEmployees: readiness.readinessReviewEmployees,
      readinessBlockedEmployees: readiness.readinessBlockedEmployees,
      basePay: summary.basePay,
      allowances: summary.allowances,
      grossPay: summary.grossPay,
      totalDeductions: summary.deductions,
      deductions: summary.deductions,
      netPay: summary.netPay,
      exceptionCount,
      deferredExceptionCount,
      payrollCoveragePct: summary.employees
        ? Math.round((records.filter((record) => record.setupAssignedToPayroll).length / summary.employees) * 1000) / 10
        : 0,
    },
    records,
    breakdowns: {
      byPayrollGroup: groupPayrollCalculationRecords(records, 'payrollGroup'),
      byDepartment: groupPayrollCalculationRecords(records, 'department').slice(0, 12),
      byEmploymentType: groupPayrollCalculationRecords(records, 'employmentType'),
      byComponent: [
        component('paye', 'PAYE', totals.paye, 'violet', 'Employee'),
        component('pension-employee', 'Employee Pension', totals.pensionEmployee, 'blue', 'Employee'),
        component('statutory-employee', 'NHF/Statutory Employee', totals.statutoryEmployee, 'cyan', 'Employee'),
        component('loan', 'Loan Recovery', totals.loanRecovery, 'amber', 'Employee'),
        component('pension-employer', 'Employer Pension', totals.pensionEmployer, 'green', 'Employer'),
        component('statutory-employer', 'NSITF/ITF Employer', totals.statutoryEmployer, 'slate', 'Employer'),
      ],
    },
  };
  snapshotViewCache.set(cacheKey, { expiresAt: Date.now() + 120_000, value: result });
  return result;
};

export const buildUncalculatedPayrollDisplay = async (period: string): Promise<PayrollCalculationResult> => {
  const shell = await buildPayrollCalculationShell(period, { fromSnapshot: true, employeeCount: 0 });
  return shell;
};

export const calculatePayrollForPeriod = async (
  requestedPeriod: string,
  options?: { forceRefresh?: boolean; pack?: import('@/lib/payroll-employee-classification').PayrollRunPack; company?: PayrollCompany | null },
): Promise<PayrollCalculationResult> => {
  const cacheKey = `${requestedPeriod}:${adjustmentsFileMtime()}`;
  const cached = payrollCalculationCache.get(requestedPeriod);
  let full: PayrollCalculationResult;
  if (!options?.forceRefresh && cached?.result && cached.key === cacheKey && cached.expiresAt > Date.now()) {
    full = cached.result;
  } else if (!options?.forceRefresh && cached?.inFlight && cached.key === cacheKey) {
    full = await cached.inFlight;
  } else {
    const inFlight = computePayrollForPeriod(requestedPeriod).then((result) => {
      payrollCalculationCache.set(requestedPeriod, {
        key: cacheKey,
        expiresAt: Date.now() + PAYROLL_CALC_CACHE_TTL_MS,
        result,
      });
      return result;
    });
    payrollCalculationCache.set(requestedPeriod, { key: cacheKey, expiresAt: 0, inFlight });
    full = await inFlight;
  }
  if (payrollExcelAmountOverlayApplies(requestedPeriod)) {
    void persistAppliedPayrollSchedulesToHris(requestedPeriod);
  }
  if (options?.pack) return filterPayrollCalculationByPack(full, options.pack, options.company);
  return full;
};

export const invalidatePayrollCalculationCache = (period?: string) => {
  if (period) {
    payrollCalculationCache.delete(period);
    return;
  }
  payrollCalculationCache.clear();
};

registerPayrollAdjustmentsChangeHandler((period) => invalidatePayrollCalculationCache(period));

const computePayrollForPeriod = async (requestedPeriod: string): Promise<PayrollCalculationResult> => {
  if (isPayrollProfileTimesheetSourcePeriod(requestedPeriod)) {
    invalidatePayrollEmployeeCache();
  }
  const toleranceMode = payrollToleranceActive(requestedPeriod);
  const enterpriseSourceActive = isEnterprisePayrollPeriod(requestedPeriod);
  // The applied dayrate upload decides the month's wages, so it is loaded from SQL
  // before any employee is costed or any timesheet hours are resolved.
  await ensureDayrateScheduleOverrideLoaded(normalizePayrollPeriod(requestedPeriod) || requestedPeriod);
  await ensureSalaryScheduleOverrideLoaded(normalizePayrollPeriod(requestedPeriod) || requestedPeriod);
  const [
    employeeSource,
    { taxConfig, pensionConfig, fundsConfig, loansConfig, loanApplications },
    timesheetHours,
    biometricClockedDays,
  ] = await Promise.all([
    readEmployeesForPayrollCalculation(requestedPeriod),
    readPayrollConfigBundle(),
    readApprovedTimesheetHoursForPayrollPeriod(requestedPeriod),
    readBiometricClockedDaysForPeriod(requestedPeriod).catch(() => new Map<string, number>()),
  ]);

  const taxVersion = activeTaxVersion(taxConfig);
  const pensionVersion = activePensionVersion(pensionConfig);
  const fundsVersion = activeStatutoryFundsVersion(fundsConfig);
  const loansVersion = activeLoansVersion(loansConfig);
  if (!taxVersion || !pensionVersion || !fundsVersion || !loansVersion) {
    throw new Error('One or more active payroll configuration versions are missing.');
  }

  try {
    await syncLeaveAllowanceEventsForPayroll(requestedPeriod);
  } catch (error) {
    console.warn('[PayrollCalculation] Leave allowance sync skipped:', error instanceof Error ? error.message : error);
  }

  const loanInputs = loanInputsFromApplications(employeeSource.employees, loanApplications).reduce((map, input) => {
    const current = map.get(input.employee.employeeId) || [];
    current.push(input);
    map.set(input.employee.employeeId, current);
    return map;
  }, new Map<string, ReturnType<typeof loanInputsFromApplications>>());

  const calculationOptionsForEmployee = (employee: DleEmployeeDirectoryRow, forcePackageLines = false) => {
    const base = { period: requestedPeriod, includePeriodAdjustments: true as const };
    const packageLines = employee.sagePayrollEarnings || [];
    if (forcePackageLines || packageLines.length > 0) {
      return { ...base, useHrisPackageLines: true as const, ignoreHrisPackageLines: false as const };
    }
    return { ...base, ignoreHrisPackageLines: true as const };
  };

  const payrollFx = await resolvePayrollRunUsdNgnRate(requestedPeriod).catch(() => null);
  const goalSeekFx = Number(payrollFx?.rate) > 0 ? Number(payrollFx?.rate) : GM_OPERATIONS_FALLBACK_FX;

  const payrollEmployees = employeeSource.employees
    .filter((employee) => !isEmployeeExcludedFromPayrollRun(employee as PayrollRunExclusionEmployee))
    .filter((employee) => !employeeStartsAfterPayrollPeriod(employee, requestedPeriod))
    .map((employee) => applyNayakGoalSeek(
      applyGmOperationsGoalSeek(
        applySeniorUsdHalfPackage(
          applySeptemberExcelNairaPackage(applyLockedPayrollPackage(employee, requestedPeriod), requestedPeriod),
          requestedPeriod,
          goalSeekFx,
        ),
        requestedPeriod,
        goalSeekFx,
      ),
      requestedPeriod,
      goalSeekFx,
    ));

  type PayrollRunVariant = {
    runKey: string;
    payrollGroup: string;
    payCurrency: 'NGN' | 'USD';
    calculationEmployee: DleEmployeeDirectoryRow;
    usePackageLines: boolean;
    skipSageCompare: boolean;
    hasDualCurrencyPayroll: boolean;
    usdPackageGross: number | null;
  };

  const variantsForEmployee = (employee: DleEmployeeDirectoryRow): PayrollRunVariant[] => {
    const local = dualCurrencyLocalEmployee(employee);
    const usdPrimary = employeeIsUsdPayrollPrimary(employee);
    if (local && usdPrimary) {
      const usdEmployee = dualCurrencyUsdEmployee(employee);
      return [
        {
          runKey: 'DLE-NGN',
          payrollGroup: compact(local.payrollGroup) || 'DLE',
          payCurrency: 'NGN',
          calculationEmployee: local,
          usePackageLines: (local.sagePayrollEarnings || []).length > 0,
          skipSageCompare: false,
          hasDualCurrencyPayroll: true,
          usdPackageGross: usdPackageGrossFromEmployee(employee),
        },
        {
          runKey: 'DLE_USD-USD',
          payrollGroup: compact(usdEmployee.payrollGroup) || 'DLE_USD',
          payCurrency: 'USD',
          calculationEmployee: usdEmployee,
          usePackageLines: (usdEmployee.sagePayrollEarnings || []).length > 0,
          skipSageCompare: true,
          hasDualCurrencyPayroll: true,
          usdPackageGross: usdPackageGrossFromEmployee(employee),
        },
      ];
    }
    if (usdPrimary) {
      const usdEmployee = dualCurrencyUsdEmployee(employee);
      return [{
        runKey: 'DLE_USD-USD',
        payrollGroup: compact(usdEmployee.payrollGroup) || 'DLE_USD',
        payCurrency: 'USD',
        calculationEmployee: usdEmployee,
        usePackageLines: (employee.sagePayrollEarnings || []).length > 0,
        skipSageCompare: true,
        hasDualCurrencyPayroll: false,
        usdPackageGross: usdPackageGrossFromEmployee(employee),
      }];
    }
    const packageEmployee = packageSetupEmployee(employee);
    return [{
      runKey: 'PRIMARY',
      payrollGroup: compact(employee.payrollGroup) || 'Unassigned',
      payCurrency: resolvePayCurrency({
        payCurrency: employee.payCurrency,
        payrollGroup: employee.payrollGroup,
        salaryGrade: employee.salaryGrade,
        jobGrade: employee.jobGrade,
        businessUnit: employee.businessUnit,
      }) as 'NGN' | 'USD',
      calculationEmployee: packageEmployee,
      usePackageLines: (packageEmployee.sagePayrollEarnings || []).length > 0,
      skipSageCompare: false,
      hasDualCurrencyPayroll: false,
      usdPackageGross: null,
    }];
  };

  const builtRecords: PayrollCalculationRecord[] = payrollEmployees.flatMap((employee, index) => {
    return variantsForEmployee(employee).flatMap((variant, variantIndex) => {
    const calculationOptions = calculationOptionsForEmployee(variant.calculationEmployee, variant.usePackageLines);
    const calculationEmployee = variant.calculationEmployee;
    const baseAmounts = calculatePayrollEarnings(calculationEmployee, calculationOptions);
    const amounts = applyDailyRateFromTimesheets(employee, baseAmounts, timesheetHours, requestedPeriod);
    const dailyRatePreview = isTimesheetWagePayrollEmployee(employee, amounts.profileId);
    const dailyRateEmployee = dailyRatePreview;
    const scheduleRow = dailyRateEmployee ? findDayrateScheduleOverrideRow(requestedPeriod, employee) : null;
    const timesheetPreview = resolveTimesheetHoursForEmployee(employee, timesheetHours);
    const hasBookedTimesheet = Boolean(
      timesheetPreview && (Number(timesheetPreview.daysWorked || 0) > 0 || Number(timesheetPreview.bookedHours || 0) > 0),
    );
    // Daily-rate with no booked timesheet is not in this run, unless the applied
    // dayrate schedule lists them. Missing rate with timesheet days stays in the
    // run as Blocked instead of inventing a salary rate.
    if (dailyRatePreview && !hasBookedTimesheet && !scheduleRow) {
      return [];
    }
    const pension = calculatePension(pensionInputFromEmployee(calculationEmployee, calculationOptions), pensionVersion);
    const tax = calculatePayrollTax(
      {
        ...payrollInputFromEmployee(calculationEmployee, calculationOptions, amounts),
        additionalEmployeePensionMonthly: variant.payCurrency === 'USD' ? 0 : pension.voluntaryContribution,
      },
      taxVersion,
    );
    const funds = calculateStatutoryFunds(statutoryFundInputFromEmployee(calculationEmployee, employeeSource.employees.length, calculationOptions), fundsVersion);
    const loans = variant.payCurrency === 'USD'
      ? []
      : (loanInputs.get(employee.employeeId) || []).map((loanInput) => calculateLoanRecovery(loanInput, loansVersion));
    const usdPayeOverride = variant.payCurrency === 'USD'
      ? Number(employee.payeCalculation?.monthlyPayeOverride)
      : NaN;
    const ngnPayeOverride = variant.payCurrency === 'USD'
      ? NaN
      : Number(
        calculationEmployee.payeCalculation?.ngnMonthlyPayeOverride
          ?? employee.payeCalculation?.ngnMonthlyPayeOverride,
      );
    const stipendEmployee = amounts.profileId === 'stipend-non-taxable';
    const paye = stipendEmployee
      ? 0
      : variant.payCurrency === 'USD'
        ? (Number.isFinite(usdPayeOverride) ? roundMoney(usdPayeOverride) : roundMoney(tax.monthlyPaye))
        : (Number.isFinite(ngnPayeOverride) ? roundMoney(ngnPayeOverride) : tax.monthlyPaye);
    const usdRun = variant.payCurrency === 'USD';
    const paidLines = amounts.paidEarningLines || amounts.earningLines || [];
    // Housing on a dollar-only package can carry pension. Dual-currency staff already
    // have that pension on the naira run, so the dollar run stays PAYE only.
    const usdHousingPension = usdRun
      && !variant.hasDualCurrencyPayroll
      && paidLines.some((line) => /HOUS/i.test(`${line.code || ''} ${line.name || ''}`));
    const skipFunds = usdRun || dailyRateEmployee || !isPensionEligibleStaff(employee);
    // MD (2) deducts PAYE only. Pension stays off, the same way a USD package with no housing has no pension.
    const mdEmployee = isDleUsdMdEmployee(employee);
    const skipPension = dailyRateEmployee || !isPensionEligibleStaff(employee) || (usdRun && !usdHousingPension) || mdEmployee;
    // Goal Seek cash net is gross − PAYE (pension refund is tax-only in the HR sample).
    const goalSeekEmployee = gmOperationsGoalSeekApplies(employee, requestedPeriod);
    const statutoryPension = skipPension || goalSeekEmployee ? 0 : roundMoney(pension.employeeContribution);
    // Employee pension on the salary is the 8% only. Voluntary PENSION_EE2 is not deducted.
    const additionalPension = 0;
    const employeePension = roundMoney(statutoryPension + additionalPension);
    const statutoryEmployee = skipFunds ? 0 : funds.employeeDeductions;
    const loanRecovery = roundMoney(loans.reduce((sum, loan) => sum + loan.payrollRecovery, 0));
    const taxComponentMonthly = (componentId: string) => (tax.statutoryItems.find((item) => item.id === componentId)?.amount || 0) / 12;
    const nhf = skipFunds ? 0 : roundMoney(taxComponentMonthly('nhf'));
    const nhfFundDeduction = skipFunds ? 0 : roundMoney(funds.fundResults.find((item) => item.id === 'nhf')?.monthlyAmount || 0);
    const statutoryEmployeeDeductions = roundMoney(Math.max(0, statutoryEmployee - (nhf > 0 && nhfFundDeduction > 0 ? nhfFundDeduction : 0)));
    const unionDues = skipFunds ? 0 : roundMoney(taxComponentMonthly('union-dues'));
    const otherStatutory = skipFunds ? 0 : roundMoney(taxComponentMonthly('other-statutory'));
    const excelNaira = usdRun ? null : septemberExcelNairaPackageFor(employee, requestedPeriod);
    const excelOtherDeduction = roundMoney(excelNaira?.otherDeduction || 0);
    const otherDeductions = roundMoney(unionDues + otherStatutory + excelOtherDeduction);
    const pensionExact = skipPension || goalSeekEmployee
      ? 0
      : Number(pension.unroundedEmployeeContribution || 0) + additionalPension;
    const payeExact = stipendEmployee || dailyRateEmployee || Number.isFinite(usdPayeOverride) || Number.isFinite(ngnPayeOverride)
      ? paye
      : Number(tax.monthlyPayeExact ?? paye);
    const exactDeductions = payeExact + pensionExact + statutoryEmployeeDeductions + loanRecovery + nhf + otherDeductions;
    const totalDeductions = roundMoney(paye + employeePension + statutoryEmployeeDeductions + loanRecovery + nhf + otherDeductions);
    // Net is the 2-decimal result of gross minus the unrounded statutory amounts.
    // Rounding each deduction first, then subtracting, leaves a 1 kobo gap against the salary schedule.
    const netPay = roundMoney(Math.max(0, amounts.grossPay - exactDeductions));
    // Goal Seek suppresses employee pension cash only; employer pension still posts when eligible.
    const employerPension = skipPension ? 0 : pension.employerContribution;
    const employerStatutory = skipFunds ? 0 : funds.employerCosts;
    const employerCost = dailyRateEmployee
      ? roundMoney(amounts.grossPay)
      : roundMoney(amounts.grossPay + employerPension + employerStatutory);
    const deductionRatio = amounts.grossPay > 0 ? roundMoney((totalDeductions / amounts.grossPay) * 100) : 0;
    const rates = dailyRateValues(employee, dailyRateEmployee);
    const timesheet = resolveTimesheetHoursForEmployee(employee, timesheetHours);
    const sheetRate = scheduleRow && Number(scheduleRow.excelDailyRate || 0) > 0 ? Number(scheduleRow.excelDailyRate) : 0;
    const weekdayDays = dailyRateEmployee
      ? (scheduleRow ? Number(scheduleRow.weekdayDays || 0) : Number(timesheet?.weekdayDays ?? timesheet?.daysWorked ?? 0))
      : 0;
    const saturdayDays = dailyRateEmployee ? Number(timesheet?.saturdayDays || 0) : 0;
    const sundayDays = dailyRateEmployee ? Number(timesheet?.sundayDays || 0) : 0;
    const biometricDays = dailyRateEmployee ? 0 : resolveBiometricClockedDays(employee, biometricClockedDays);
    const totalDaysWorked = dailyRateEmployee
      ? weekdayDays + saturdayDays + sundayDays
      : biometricDays;
    const pensionIssues = (variant.payCurrency === 'USD' || mdEmployee
      ? []
      : (!dailyRateEmployee && !stipendEmployee && isPensionEligibleStaff(employee)
        ? pension.issues
        : pension.issues.filter((issue) => !/employment type is not eligible|not a permanent \(P\) staff code/i.test(issue)))
    ).filter((issue) => issue !== 'RSA PIN is not on file' && issue !== 'PFA provider is not assigned');
    const statutoryIssues = variant.payCurrency === 'USD'
      ? []
      : (stipendEmployee || dailyRateEmployee || !isPensionEligibleStaff(employee))
        ? funds.issues.filter((issue) => !/monthly payroll amount is missing|no statutory fund eligibility/i.test(issue))
        : funds.issues;

    const issues = [
      ...amounts.grossPay <= 0 ? ['Gross pay is missing'] : [],
      ...!employee.setupAssignedToPayroll ? ['Payroll setup is not assigned'] : [],
      ...!compact(variant.payrollGroup) ? ['Payroll group is missing'] : [],
      ...!compact(variant.payCurrency) ? ['Pay currency is missing'] : [],
      ...!activeStatus(employee.status) ? ['Employee is not payroll active'] : [],
      ...dailyRateEmployee && !timesheet && !scheduleRow ? ['Approved timesheet hours are not available for daily-rate payroll'] : [],
      ...dailyRateEmployee && !scheduleRow && timesheet && Number(timesheet.weekdayDays ?? timesheet.daysWorked ?? 0) <= 0
        && Number(timesheet.bookedHours || 0) <= 0
        && Number(timesheet.saturdayHours || 0) <= 0
        && Number(timesheet.sundayHours || 0) <= 0
        ? ['Approved timesheet hours are not available for daily-rate payroll']
        : [],
      ...dailyRateEmployee && rates.ratePerDay <= 0 && rates.ratePerHour <= 0 ? ['Daily or hourly rate is missing'] : [],
      ...dailyRateEmployee && amounts.grossPay <= 0 ? ['Daily-rate gross is zero'] : [],
      ...(variant.payCurrency === 'USD' ? [] : pensionIssues.map((issue) => `Pension: ${issue}`)),
      ...(variant.payCurrency === 'USD' ? [] : statutoryIssues.map((issue) => `Statutory: ${issue}`)),
      ...loans.flatMap((loan) => loan.issues.filter((issue) => issue !== 'Loan is not approved for payroll recovery').map((issue) => `Loan: ${issue}`)),
      ...(variant.payCurrency === 'USD' ? [] : deductionRatio > 45 ? ['Deduction ratio exceeds 45% control threshold'] : []),
      ...netPay <= 0 && amounts.grossPay > 0 ? ['Net pay is zero after deductions'] : [],
    ];

    const { blocking, deferred } = partitionPayrollIssues(issues, toleranceMode);
    const status = statusFromIssues(blocking);
    const readinessStatus = computePayrollReadinessStatus(employee, {
      dailyRateEmployee,
      timesheet,
      grossPay: amounts.grossPay,
      ratePerDay: rates.ratePerDay,
      ratePerHour: rates.ratePerHour,
    });
    const riskSeverity: 'High' | 'Medium' | 'Low' = blocking.some((issue) => /not payroll active|Gross pay is missing|Payroll setup/.test(issue))
      ? 'High'
      : blocking.length
        ? 'Medium'
        : 'Low';

    return {
      recordKey: `${requestedPeriod}-${employee.employeeDbId || 'row'}-${employee.employeeId || employee.employeeCode || 'employee'}-${variant.runKey}-${index}-${variantIndex}`,
      employeeId: employee.employeeId,
      employeeCode: employee.employeeCode,
      fullName: employee.fullName,
      department: employee.department,
      businessUnit: employee.businessUnit,
      location: employee.location,
      jobTitle: employee.jobTitle,
      employmentType: employee.employmentType,
      employmentStatus: employee.status,
      payrollGroup: variant.payrollGroup,
      salaryGrade: dailyRateEmployee ? (rates.ratePerDay > 0 ? 'Daily Rate' : 'Zero Daily Rate') : employee.salaryGrade || employee.jobGrade || 'Unassigned',
      jobGrade: compact(employee.jobGrade),
      employmentGrade: displayEmploymentGrade(employee),
      payCurrency: variant.payCurrency,
      hasDualCurrencyPayroll: variant.hasDualCurrencyPayroll,
      usdPackageGross: variant.usdPackageGross,
      paymentRun: employee.paymentRun || 'Monthly',
      basePay: amounts.basePay,
      allowances: amounts.allowances,
      grossPay: amounts.grossPay,
      periodPackageGross: amounts.periodPackageGross ?? amounts.grossPay,
      taxablePay: amounts.taxablePay,
      nonTaxablePay: amounts.nonTaxablePay,
      earningProfile: amounts.profileName,
      earningProfileId: amounts.profileId,
      paye: roundMoney(paye),
      pensionEmployee: roundMoney(employeePension),
      pensionEmployer: roundMoney(employerPension),
      statutoryEmployee: roundMoney(statutoryEmployeeDeductions),
      statutoryEmployer: roundMoney(employerStatutory),
      loanRecovery: roundMoney(loanRecovery),
      otherDeductions,
      totalDeductions,
      netPay,
      employerCost,
      deductionRatio,
      timesheetDaysWorked: dailyRateEmployee ? weekdayDays : (biometricDays || null),
      timesheetWeekdayDays: dailyRateEmployee ? weekdayDays : null,
      timesheetSaturdayDays: dailyRateEmployee ? saturdayDays : null,
      timesheetSundayDays: dailyRateEmployee ? sundayDays : null,
      timesheetTotalDaysWorked: totalDaysWorked || null,
      timesheetBookedHours: timesheet?.bookedHours ?? null,
      sageActual: null,
      discrepancies: {
        status: 'Matched' as const,
        grossVariance: 0,
        netVariance: 0,
        deductionVariance: 0,
      },
      status,
      readinessStatus,
      issues: blocking,
      payrollStatus: status,
      riskSeverity,
      exceptionCount: blocking.length,
      exceptions: blocking,
      deferredWarnings: deferred,
      deductions: totalDeductions,
      pension: roundMoney(employeePension),
      isDailyRate: dailyRateEmployee,
      companyCode: scheduleRow?.company,
      companyName: scheduleRow?.company,
      ratePerDay: sheetRate || rates.ratePerDay || null,
      ratePerHour: rates.ratePerHour || null,
      hoursPerDay: rates.hoursPerDay,
      bankName: employee.bankName,
      accountNo: employee.accountNo,
      accountName: employee.accountName,
      bankCode: withNormalizedBankCodes({
        bankName: employee.bankName,
        bankCode: employee.bankCode,
        branchCode: employee.branchCode,
      }).bankCode,
      branchName: employee.branchName,
      branchCode: withNormalizedBankCodes({
        bankName: employee.bankName,
        bankCode: employee.bankCode,
        branchCode: employee.branchCode,
      }).branchCode,
      sortCode: normalizeBankSortCode({
        bankName: employee.bankName,
        branchCode: employee.branchCode,
        bankCode: employee.bankCode,
      }),
      setupAssignedToPayroll: Boolean(employee.setupAssignedToPayroll),
      nhfApplicable: nhf > 0,
      salaryStructure: dailyRateEmployee ? 'Daily Rate' : employee.salaryGrade || employee.jobGrade || 'Unassigned',
      earningLines: (amounts.paidEarningLines || amounts.earningLines).map((line) => ({ ...line, amount: roundMoney(line.amount) })),
      annualBenefitLines: amounts.annualBenefitLines.map((line) => ({ ...line, amount: roundMoney(line.amount) })),
      deductionLines: [
            { code: 'PAYE', label: 'PAYE', amount: roundMoney(paye) },
            { code: 'PENSION_EE', label: 'Pension', amount: roundMoney(statutoryPension) },
            { code: 'PENSION_EE2', label: 'Additional Employee Pension', amount: roundMoney(additionalPension) },
            { code: 'NHF', label: 'NHF', amount: roundMoney(nhf) },
            { code: 'LOAN', label: 'Loan Recovery', amount: roundMoney(loanRecovery) },
            { code: 'SNR_UNION', label: 'Union Dues', amount: roundMoney(unionDues) },
            { code: 'OTHER', label: 'Other Deductions', amount: roundMoney(otherStatutory + excelOtherDeduction) },
          ].filter((line) => line.amount > 0),
    };
    });
  });

  const records = applySeniorUsdHalfPackageToRecords(
    applyNayakGoalSeekToRecords(
      applyGmOperationsGoalSeekToRecords(
        applySalaryScheduleEmployerCost(
        applyLockedPayrollPackageToRecords(
          await applyApprovedFinalSettlementsToRecords(
            applyDayrateScheduleOverrideToRecords(
              applySalaryScheduleFallbackForMissingGross(
                applySalaryScheduleOverrideToRecords(builtRecords, requestedPeriod),
                requestedPeriod,
              ),
              requestedPeriod,
            ),
            requestedPeriod,
          ),
          requestedPeriod,
        ),
        requestedPeriod,
      ),
      requestedPeriod,
      goalSeekFx,
    ),
    requestedPeriod,
    goalSeekFx,
    ),
    requestedPeriod,
    goalSeekFx,
  );

  const summaryRecords = summaryPayrollRecords(records);
  const totals = summaryRecords.reduce(
    (sum, record) => ({
      basePay: sum.basePay + record.basePay,
      allowances: sum.allowances + record.allowances,
      grossPay: sum.grossPay + record.grossPay,
      paye: sum.paye + record.paye,
      pensionEmployee: sum.pensionEmployee + record.pensionEmployee,
      pensionEmployer: sum.pensionEmployer + record.pensionEmployer,
      statutoryEmployee: sum.statutoryEmployee + record.statutoryEmployee,
      statutoryEmployer: sum.statutoryEmployer + record.statutoryEmployer,
      loanRecovery: sum.loanRecovery + record.loanRecovery,
      totalDeductions: sum.totalDeductions + record.totalDeductions,
      netPay: sum.netPay + record.netPay,
      employerCost: sum.employerCost + record.employerCost,
      exceptionCount: sum.exceptionCount + record.exceptionCount,
      deferredExceptionCount: sum.deferredExceptionCount + record.deferredWarnings.length,
      sageGrossPay: sum.sageGrossPay + Number(record.sageActual?.grossPay || 0),
      sageNetPay: sum.sageNetPay + Number(record.sageActual?.netPay || 0),
      grossVariance: sum.grossVariance + Number(record.discrepancies.grossVariance || 0),
      netVariance: sum.netVariance + Number(record.discrepancies.netVariance || 0),
      discrepancyCount: sum.discrepancyCount + (record.discrepancies.status === 'Variance' || record.discrepancies.status === 'Missing Sage' ? 1 : 0),
    }),
    {
      basePay: 0,
      allowances: 0,
      grossPay: 0,
      paye: 0,
      pensionEmployee: 0,
      pensionEmployer: 0,
      statutoryEmployee: 0,
      statutoryEmployer: 0,
      loanRecovery: 0,
      totalDeductions: 0,
      netPay: 0,
      employerCost: 0,
      exceptionCount: 0,
      deferredExceptionCount: 0,
      sageGrossPay: 0,
      sageNetPay: 0,
      grossVariance: 0,
      netVariance: 0,
      discrepancyCount: 0,
    },
  );

  const ready = summaryRecords.filter((record) => record.status === 'Ready');
  const review = summaryRecords.filter((record) => record.status === 'Review');
  const blocked = summaryRecords.filter((record) => record.status === 'Blocked');
  const eligible = summaryRecords.filter((record) => !['Terminated', 'Resigned', 'Retired', 'Inactive'].includes(record.employmentStatus));
  const readiness = summarizePayrollReadiness(summaryRecords);

  const summary: PayrollCalculationSummary = {
    employees: summaryRecords.length,
    payrollEligible: eligible.length,
    ready: ready.length,
    review: review.length,
    blocked: blocked.length,
    blockedEmployees: blocked.length,
    readyEmployees: ready.length,
    reviewEmployees: review.length,
    readinessReadyEmployees: readiness.readinessReadyEmployees,
    readinessAwaitingTimesheetEmployees: readiness.readinessAwaitingTimesheetEmployees,
    readinessReviewEmployees: readiness.readinessReviewEmployees,
    readinessBlockedEmployees: readiness.readinessBlockedEmployees,
    basePay: roundMoney(totals.basePay),
    allowances: roundMoney(totals.allowances),
    grossPay: roundMoney(totals.grossPay),
    totalDeductions: roundMoney(totals.totalDeductions),
    deductions: roundMoney(totals.totalDeductions),
    netPay: roundMoney(totals.netPay),
    employerCost: roundMoney(totals.employerCost),
    sageGrossPay: roundMoney(totals.sageGrossPay),
    sageNetPay: roundMoney(totals.sageNetPay),
    grossVariance: roundMoney(totals.grossVariance),
    netVariance: roundMoney(totals.netVariance),
    discrepancyCount: totals.discrepancyCount,
    exceptionCount: totals.exceptionCount,
    deferredExceptionCount: totals.deferredExceptionCount,
    averageDeductionRatio: totals.grossPay ? roundMoney((totals.totalDeductions / totals.grossPay) * 100) : 0,
    payrollCoveragePct: summaryRecords.length
      ? Math.round((summaryRecords.filter((record) => record.setupAssignedToPayroll).length / summaryRecords.length) * 1000) / 10
      : 0,
    scheduleNetPay: 0,
    scheduleGrossPay: 0,
    scheduleEmployees: 0,
  };

  const component = (componentId: string, label: string, amount: number, tone: PayrollTone, payer: 'Employee' | 'Employer' | 'Both') =>
    ({ id: componentId, label, amount: roundMoney(amount), tone, payer });

  return {
    generatedAt: new Date().toISOString(),
    source: enterprisePayrollSourceLabel(requestedPeriod),
    dataSource: payrollDataSourceInfo(employeeSource),
    period: requestedPeriod,
    periodLabel: payrollPeriodLabel(requestedPeriod),
    configurations: {
      tax: { id: taxVersion.id, name: taxVersion.name, effectiveFrom: taxVersion.effectiveFrom },
      pension: { id: pensionVersion.id, name: pensionVersion.name, effectiveFrom: pensionVersion.effectiveFrom },
      statutoryFunds: { id: fundsVersion.id, name: fundsVersion.name, effectiveFrom: fundsVersion.effectiveFrom },
      loans: { id: loansVersion.id, name: loansVersion.name, effectiveFrom: loansVersion.effectiveFrom },
    },
    summary,
    records,
    breakdowns: {
      byPayrollGroup: groupPayrollCalculationRecords(summaryRecords, 'payrollGroup'),
      byDepartment: groupPayrollCalculationRecords(summaryRecords, 'department').slice(0, 12),
      byEmploymentType: groupPayrollCalculationRecords(summaryRecords, 'employmentType'),
      byComponent: [
        component('paye', 'PAYE', totals.paye, 'violet', 'Employee'),
        component('pension-employee', 'Employee Pension', totals.pensionEmployee, 'blue', 'Employee'),
        component('statutory-employee', 'NHF/Statutory Employee', totals.statutoryEmployee, 'cyan', 'Employee'),
        component('loan', 'Loan Recovery', totals.loanRecovery, 'amber', 'Employee'),
        component('pension-employer', 'Employer Pension', totals.pensionEmployer, 'green', 'Employer'),
        component('statutory-employer', 'NSITF/ITF Employer', totals.statutoryEmployer, 'slate', 'Employer'),
      ],
    },
    controls: [
      { id: 'employees', label: 'Employee Source', status: employeeSource.databaseAvailable ? 'Passed' : 'Review', detail: `${employeeSource.employees.length} employees loaded from ${employeeSource.source}`, tone: employeeSource.databaseAvailable ? 'green' : 'amber' },
      { id: 'config', label: 'Configuration Versions', status: 'Passed', detail: 'PAYE, pension, statutory funds, and loan policies resolved by active effective versions.', tone: 'blue' },
      { id: 'timesheets', label: 'Timesheet Payroll Feed', status: timesheetHours.size > 0 ? 'Passed' : 'Blocked', detail: timesheetHours.size > 0 ? `${timesheetHours.size} daily-rate timesheet records loaded. Daily-rate staff without booked timesheet hours are excluded from payroll.` : 'No approved timesheet payroll feed for this period. Daily-rate staff require booked timesheet hours to be included.', tone: timesheetHours.size > 0 ? 'green' : 'red' },
      { id: 'exceptions', label: 'Exception Gate', status: summary.blocked > 0 ? 'Blocked' : summary.review > 0 ? 'Review' : 'Passed', detail: toleranceMode ? `${summary.blocked} blocked, ${summary.review} review. ${summary.deferredExceptionCount} items deferred to June.` : `${summary.blocked} blocked, ${summary.review} review, ${summary.exceptionCount} total flags.`, tone: summary.blocked > 0 ? 'red' : summary.review > 0 ? 'amber' : 'green' },
      ...(enterpriseSourceActive
        ? [{ id: 'enterprise-source', label: 'Authoritative Payroll Source', status: 'DLE_Enterprise', detail: `${employeeSource.employees.length} employees calculated from DLE_Enterprise HRIS setup, timesheets, and payroll rules. Sage is not used for this period.`, tone: 'green' as PayrollTone }]
        : [{ id: 'sage-discrepancy', label: 'Sage Comparison', status: toleranceMode ? 'Deferred' : summary.discrepancyCount > 0 ? 'Review' : 'Matched', detail: toleranceMode ? `${summary.discrepancyCount} Sage variances deferred to cutover reconciliation.` : `${summary.discrepancyCount} generated-vs-Sage discrepancy records. Gross variance ${roundMoney(summary.grossVariance)}.`, tone: (toleranceMode ? 'blue' : summary.discrepancyCount > 0 ? 'amber' : 'green') as PayrollTone }]),
      ...(toleranceMode && !enterpriseSourceActive ? [{ id: 'tolerance', label: 'Cutover Tolerance', status: 'Active', detail: 'Timesheet, pension setup, and Sage variance checks are deferred. Only blocking master-data issues stop payroll.', tone: 'blue' as PayrollTone }] : []),
    ],
    toleranceMode,
    enterpriseSourceActive,
  };
};

export const maskPayrollCalculationRecords = (records: PayrollCalculationRecord[]) =>
  records.map((record) => ({
    ...record,
    basePay: null as unknown as number,
    allowances: null as unknown as number,
    grossPay: null as unknown as number,
    paye: null as unknown as number,
    pensionEmployee: null as unknown as number,
    pensionEmployer: null as unknown as number,
    statutoryEmployee: null as unknown as number,
    statutoryEmployer: null as unknown as number,
    loanRecovery: null as unknown as number,
    otherDeductions: null as unknown as number,
    totalDeductions: null as unknown as number,
    netPay: null as unknown as number,
    employerCost: null as unknown as number,
    deductionRatio: null as unknown as number,
    deductions: null as unknown as number,
    pension: null as unknown as number,
    taxablePay: null as unknown as number,
    nonTaxablePay: null as unknown as number,
    sageActual: null,
    discrepancies: { status: record.discrepancies.status, grossVariance: null, netVariance: null, deductionVariance: null },
    earningLines: record.earningLines.map((line) => ({ ...line, amount: null })),
    annualBenefitLines: record.annualBenefitLines.map((line) => ({ ...line, amount: null })),
    deductionLines: record.deductionLines.map((line) => ({ ...line, amount: null })),
    companionNgnPay: record.companionNgnPay
      ? {
          ...record.companionNgnPay,
          grossPay: null as unknown as number,
          totalDeductions: null as unknown as number,
          netPay: null as unknown as number,
          employerCost: null as unknown as number,
        }
      : record.companionNgnPay,
  }));
