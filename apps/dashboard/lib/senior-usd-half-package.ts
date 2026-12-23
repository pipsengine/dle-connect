import type { DleEmployeeDirectoryRow } from '@/lib/dle-enterprise-db';
import { GM_OPERATIONS_FALLBACK_FX } from '@/lib/gm-operations-goal-seek';
import { roundMoney } from '@/lib/payroll-package-lines';

/**
 * Nkeiru Mgbeoji (P0364) and Abiodun Mamora (P0458) from November 2026.
 * Annual gross is $106,060, split 50% USD / 50% NGN.
 * Dollar gross stays at half. Naira gross is that same half times the
 * payroll USD/NGN rate for the month. PAYE is Nigerian tax on the naira
 * gross; dollar PAYE is that naira PAYE divided by the same rate, so the
 * dollar PAYE and net move when the rate moves.
 * From December 2026, employee pension reduces chargeable income, the same
 * as other permanent staff. November stays on the paid figures.
 */
export const SENIOR_USD_HALF_FROM_PERIOD = '2026-11';
export const SENIOR_USD_HALF_PENSION_RELIEF_FROM_PERIOD = '2026-12';
export const SENIOR_USD_HALF_ANNUAL_GROSS_USD = 106_060;
export const SENIOR_USD_HALF_MONTHLY_GROSS_USD = roundMoney(SENIOR_USD_HALF_ANNUAL_GROSS_USD / 2 / 12);
export const SENIOR_USD_HALF_ANNUAL_RENT_RELIEF = 500_000;
const PENSION_EMPLOYEE_RATE = 0.08;
const PENSION_EMPLOYER_RATE = 0.1;

const SENIOR_USD_HALF_EMPLOYEES = [
  { code: 'P0364', names: ['NKEIRU', 'MGBEOJI'] },
  { code: 'P0458', names: ['MAMORA'] },
] as const;

export type SeniorUsdHalfPackage = {
  employeeCode: string;
  fxRate: number;
  grossUsd: number;
  grossNgn: number;
  payeUsd: number;
  payeNgn: number;
  netUsd: number;
  netNgn: number;
  pensionEmployeeNgn: number;
  pensionEmployerNgn: number;
  linesUsd: Array<{ code: string; name: string; amount: number }>;
  linesNgn: Array<{ code: string; name: string; amount: number }>;
};

const periodKey = (period?: string | null) => {
  const match = String(period || '').match(/\d{4}-\d{2}/);
  return match ? match[0] : '';
};

const packageMatchesEmployee = (employee: {
  employeeCode?: string | null;
  employeeId?: string | null;
  sourceEmployeeId?: string | null;
  fullName?: string | null;
}) => {
  const codes = [employee.employeeCode, employee.employeeId, employee.sourceEmployeeId]
    .map((value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, ''))
    .filter(Boolean);
  const name = String(employee.fullName || '').toUpperCase();
  return SENIOR_USD_HALF_EMPLOYEES.some((person) => {
    const shortCode = person.code.replace(/^P/, '');
    if (codes.some((code) => code === person.code || code === shortCode)) return true;
    return person.names.some((part) => name.includes(part));
  });
};

export const seniorUsdHalfPackageApplies = (
  employee: {
    employeeCode?: string | null;
    employeeId?: string | null;
    sourceEmployeeId?: string | null;
    fullName?: string | null;
  },
  period?: string | null,
) => {
  const key = periodKey(period);
  if (key && key < SENIOR_USD_HALF_FROM_PERIOD) return false;
  return packageMatchesEmployee(employee);
};

const NTA_BANDS: Array<[number, number]> = [
  [800_000, 0],
  [2_200_000, 0.15],
  [9_000_000, 0.18],
  [13_000_000, 0.21],
  [25_000_000, 0.23],
  [Number.POSITIVE_INFINITY, 0.25],
];

const payeAnnualFromChargeable = (chargeable: number) => {
  let rem = Math.max(0, chargeable);
  let tax = 0;
  for (const [width, rate] of NTA_BANDS) {
    const slice = Math.min(rem, width);
    tax += slice * rate;
    rem -= slice;
    if (rem <= 0) break;
  }
  return tax;
};

const splitUsdLines = (grossUsd: number) => {
  const basic = roundMoney(grossUsd * 0.2);
  const housing = roundMoney(grossUsd * 0.15);
  const transport = roundMoney(grossUsd * 0.1);
  const other = roundMoney(grossUsd - basic - housing - transport);
  return {
    basic,
    housing,
    transport,
    other,
    gross: roundMoney(basic + housing + transport + other),
  };
};

const pensionReliefApplies = (period?: string | null) => {
  const key = periodKey(period);
  if (!key) return true;
  return key >= SENIOR_USD_HALF_PENSION_RELIEF_FROM_PERIOD;
};

/** PAYE on annual naira gross after pension relief (from December 2026) and ₦500,000 rent relief. NHF does not apply. */
export const evaluateSeniorUsdHalfPackage = (fxRate: number, period?: string | null) => {
  const fx = Number(fxRate) > 0 ? Number(fxRate) : GM_OPERATIONS_FALLBACK_FX;
  const usd = splitUsdLines(SENIOR_USD_HALF_MONTHLY_GROSS_USD);
  const nBasic = roundMoney(usd.basic * fx);
  const nHousing = roundMoney(usd.housing * fx);
  const nTransport = roundMoney(usd.transport * fx);
  const nOther = roundMoney(usd.other * fx);
  const ngnGross = roundMoney(nBasic + nHousing + nTransport + nOther);
  const bht = nBasic + nHousing + nTransport;
  const pensionEmployeeNgn = roundMoney(bht * PENSION_EMPLOYEE_RATE);
  const pensionEmployerNgn = roundMoney(bht * PENSION_EMPLOYER_RATE);
  // Keep the 8% product exact until monthly PAYE is rounded, matching permanent staff.
  const annualPensionRelief = pensionReliefApplies(period) ? bht * PENSION_EMPLOYEE_RATE * 12 : 0;
  const chargeable = Math.max(0, ngnGross * 12 - annualPensionRelief - SENIOR_USD_HALF_ANNUAL_RENT_RELIEF);
  const payeNgn = roundMoney(payeAnnualFromChargeable(chargeable) / 12);
  const payeUsd = roundMoney(payeNgn / fx);
  const netNgn = roundMoney(ngnGross - payeNgn - bht * PENSION_EMPLOYEE_RATE);
  const netUsd = roundMoney(usd.gross - payeUsd);
  return {
    fx,
    usd,
    ngn: { basic: nBasic, housing: nHousing, transport: nTransport, other: nOther, gross: ngnGross },
    bht,
    pensionEmployeeNgn,
    pensionEmployerNgn,
    payeNgn,
    payeUsd,
    netNgn,
    netUsd,
  };
};

export const seniorUsdHalfPackageFor = (
  employee: {
    employeeCode?: string | null;
    employeeId?: string | null;
    sourceEmployeeId?: string | null;
    fullName?: string | null;
  },
  period?: string | null,
  fxRate?: number | null,
): SeniorUsdHalfPackage | null => {
  if (!seniorUsdHalfPackageApplies(employee, period)) return null;
  const solved = evaluateSeniorUsdHalfPackage(Number(fxRate) > 0 ? Number(fxRate) : GM_OPERATIONS_FALLBACK_FX, period);
  const codes = [employee.employeeCode, employee.employeeId, employee.sourceEmployeeId]
    .map((value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
  const name = String(employee.fullName || '').toUpperCase();
  const code = SENIOR_USD_HALF_EMPLOYEES.find((person) => {
    const shortCode = person.code.replace(/^P/, '');
    return codes.some((item) => item === person.code || item === shortCode)
      || person.names.some((part) => name.includes(part));
  })?.code || 'P0364';
  return {
    employeeCode: code,
    fxRate: roundMoney(solved.fx),
    grossUsd: solved.usd.gross,
    grossNgn: solved.ngn.gross,
    payeUsd: solved.payeUsd,
    payeNgn: solved.payeNgn,
    netUsd: solved.netUsd,
    netNgn: solved.netNgn,
    pensionEmployeeNgn: solved.pensionEmployeeNgn,
    pensionEmployerNgn: solved.pensionEmployerNgn,
    linesUsd: [
      { code: 'EXP_SMGT_BASIC', name: 'Basic', amount: solved.usd.basic },
      { code: 'EXP_SMGT_HOUSING', name: 'Housing', amount: solved.usd.housing },
      { code: 'EXP_SMNG_TRANSPORT', name: 'Transport', amount: solved.usd.transport },
      { code: 'EXP_SMGT_OTHER', name: 'Other allowance', amount: solved.usd.other },
    ],
    linesNgn: [
      { code: 'BASIC', name: 'BASIC SALARY', amount: solved.ngn.basic },
      { code: 'SNMHOUSINGTAX', name: 'SENIOR MANAGEMENT HOUSING_TAX', amount: solved.ngn.housing },
      { code: 'SNMTRANSPTAX', name: 'SENIOR MANAGER TRANSPORT', amount: solved.ngn.transport },
      { code: 'SNMOTHALLTAX', name: 'SENIOR MANAGEMENT OTHER ALLOWANCE_T', amount: solved.ngn.other },
    ],
  };
};

const toEarningLines = (lines: Array<{ code: string; name: string; amount: number }>) =>
  lines.map((item) => ({
    code: item.code,
    name: item.name,
    amount: item.amount,
    taxableAmount: item.amount,
    sourceAmount: item.amount,
    runFrequency: 'monthly' as const,
    includeInMonthlyPayroll: true,
  }));

export const applySeniorUsdHalfPackage = <T extends DleEmployeeDirectoryRow>(
  employee: T,
  period?: string | null,
  fxRate?: number | null,
): T => {
  const pack = seniorUsdHalfPackageFor(employee, period, fxRate);
  if (!pack) return employee;
  return {
    ...employee,
    payCurrency: employee.payCurrency || 'USD',
    periodSalary: pack.grossUsd,
    basicSalary: pack.linesUsd[0]?.amount ?? pack.grossUsd * 0.2,
    hasDualCurrencyPayroll: true,
    localPayCurrency: 'NGN',
    localPayrollGroup: employee.localPayrollGroup || 'DLE',
    localPeriodSalary: pack.grossNgn,
    sagePayrollEarnings: toEarningLines(pack.linesUsd) as T['sagePayrollEarnings'],
    sageLocalPayrollEarnings: toEarningLines(pack.linesNgn) as T['sageLocalPayrollEarnings'],
    annualRentRelief: SENIOR_USD_HALF_ANNUAL_RENT_RELIEF,
    payeCalculation: {
      ...(employee.payeCalculation || {}),
      includeRefundInTaxable: false,
      annualRentRelief: SENIOR_USD_HALF_ANNUAL_RENT_RELIEF,
      monthlyPayeOverride: pack.payeUsd,
      ngnMonthlyPayeOverride: pack.payeNgn,
    },
  };
};

type HalfPackageRecord = {
  employeeCode?: string | null;
  employeeId?: string | null;
  sourceEmployeeId?: string | null;
  fullName?: string | null;
  payCurrency?: string | null;
  payrollGroup?: string | null;
  isDailyRate?: boolean;
  grossPay: number;
  basePay: number;
  allowances: number;
  paye?: number;
  pensionEmployee?: number;
  pensionEmployer?: number;
  pension?: number;
  statutoryEmployee?: number;
  statutoryEmployer?: number;
  loanRecovery?: number;
  otherDeductions?: number;
  totalDeductions: number;
  deductions?: number;
  netPay: number;
  employerCost: number;
  periodPackageGross?: number;
  taxablePay?: number;
  nonTaxablePay?: number;
  usdPackageGross?: number | null;
  deductionRatio?: number;
  lockedNgnGross?: number | null;
  deductionLines?: Array<{ code?: string; label?: string; amount: number }>;
  earningLines: Array<Record<string, unknown>>;
};

const isUsdRecord = (record: HalfPackageRecord) => {
  const currency = String(record.payCurrency || '').toUpperCase();
  if (currency === 'USD' || currency === 'US$') return true;
  if (currency === 'NGN' || currency === 'NAIRA') return false;
  return /USD/i.test(String(record.payrollGroup || ''));
};

const earningLinesFor = (lines: Array<{ code: string; name: string; amount: number }>, gross: number) =>
  lines.map((line) => ({
    code: line.code,
    name: line.name,
    amount: line.amount,
    taxable: true,
    percentOfGross: gross ? line.amount / gross : 0,
  }));

const withPayeAndPension = (
  lines: Array<{ code?: string; label?: string; amount: number }> | undefined,
  paye: number,
  pension: number,
) => {
  const source = Array.isArray(lines) ? lines.map((line) => ({ ...line })) : [];
  let sawPaye = false;
  let sawPension = false;
  const next = source.flatMap((line) => {
    const blob = `${line.code || ''} ${line.label || ''}`;
    if (/PAYE/i.test(blob)) {
      sawPaye = true;
      return paye > 0 ? [{ ...line, amount: paye }] : [];
    }
    if (/PENSION/i.test(blob)) {
      sawPension = true;
      return pension > 0 ? [{ ...line, amount: pension }] : [];
    }
    return [line];
  });
  if (!sawPaye && paye > 0) next.unshift({ code: 'PAYE', label: 'PAYE', amount: paye });
  if (!sawPension && pension > 0) next.push({ code: 'PENSION_EE', label: 'Pension', amount: pension });
  return next;
};

/** Keep both legs on the register when a stored run is opened at that month's rate. */
export const applySeniorUsdHalfPackageToRecords = <T extends HalfPackageRecord>(
  records: T[],
  period?: string | null,
  fxRate?: number | null,
): T[] => records.map((record) => {
  const pack = seniorUsdHalfPackageFor(record, period, fxRate);
  if (!pack || record.isDailyRate) return record;
  const usd = isUsdRecord(record);
  const gross = usd ? pack.grossUsd : pack.grossNgn;
  const basic = usd ? (pack.linesUsd[0]?.amount || 0) : (pack.linesNgn[0]?.amount || 0);
  const paye = usd ? pack.payeUsd : pack.payeNgn;
  const pensionEmployee = usd ? 0 : pack.pensionEmployeeNgn;
  const pensionEmployer = usd ? 0 : pack.pensionEmployerNgn;
  const priorPaye = roundMoney(Number(record.paye || 0));
  const priorPension = roundMoney(Number(record.pensionEmployee || record.pension || 0));
  const kept = roundMoney(Math.max(0, Number(record.totalDeductions || 0) - priorPaye - (usd ? 0 : priorPension)));
  const totalDeductions = roundMoney(paye + pensionEmployee + kept);
  const nairaBht = usd ? 0 : pack.linesNgn.slice(0, 3).reduce((sum, line) => sum + line.amount, 0);
  const nsitf = roundMoney(gross * 0.01);
  const itf = roundMoney(gross * 0.01);
  const employerOnTop = usd
    ? roundMoney(Math.max(0, Number(record.employerCost || 0) - Number(record.grossPay || 0)))
    : roundMoney(pensionEmployer + nsitf + itf);
  return {
    ...record,
    basePay: basic,
    allowances: roundMoney(gross - basic),
    grossPay: gross,
    periodPackageGross: gross,
    taxablePay: gross,
    nonTaxablePay: 0,
    usdPackageGross: pack.grossUsd,
    paye,
    pensionEmployee,
    pensionEmployer: usd ? Number(record.pensionEmployer || 0) : pensionEmployer,
    pension: pensionEmployee,
    statutoryEmployer: usd ? Number(record.statutoryEmployer || 0) : roundMoney(nsitf + itf),
    totalDeductions,
    deductions: totalDeductions,
    netPay: roundMoney(Math.max(0, gross - paye - nairaBht * PENSION_EMPLOYEE_RATE - kept)),
    employerCost: roundMoney(gross + employerOnTop),
    deductionRatio: gross > 0 ? roundMoney((totalDeductions / gross) * 100) : 0,
    lockedNgnGross: pack.grossNgn,
    deductionLines: withPayeAndPension(record.deductionLines, paye, pensionEmployee),
    earningLines: earningLinesFor(usd ? pack.linesUsd : pack.linesNgn, gross),
  } as T;
});
