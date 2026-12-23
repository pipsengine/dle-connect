/**
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/lib/payroll-pension-eligibility.test.ts
 */
import assert from 'node:assert/strict';
import { isPCodePayrollEmployee, isPensionEligibleStaff } from './payroll-employee-classification';
import { calculatePension, matchPensionProviderId, pensionInputFromEmployee, pensionRemittanceCoversBothCurrencyLegs, shouldUsePensionSnapshot, type PensionVersion } from './payroll-pension-engine';
import { calculateStatutoryFunds, type StatutoryFundsVersion } from './payroll-statutory-funds-engine';
import { buildSalarySetupExportReport } from './payroll-salary-setup-export';

assert.equal(isPCodePayrollEmployee({ employeeId: 'P0387', employeeCode: 'P0387' }), true);
assert.equal(isPensionEligibleStaff({ employeeId: 'P0013', employeeCode: 'P0013' }), true);
assert.equal(isPensionEligibleStaff({ employeeId: 'L2289', employeeCode: 'L2289' }), false);
assert.equal(isPensionEligibleStaff({ employeeId: 'C1065', employeeCode: 'C1065' }), false);
assert.equal(isPensionEligibleStaff({ employeeId: 'PEX001', employeeCode: 'PEX001' }), false);
assert.equal(isPensionEligibleStaff({ employeeId: 'IT0001', employeeCode: 'IT0001' }), false);
assert.equal(isPensionEligibleStaff({ employeeId: 'NYSC0032', employeeCode: 'NYSC0032' }), false);

const version: PensionVersion = {
  id: 'test',
  name: 'test',
  status: 'Active',
  effectiveFrom: '2014-07-01',
  effectiveTo: null,
  currency: 'NGN',
  basis: 'test',
  notes: '',
  rules: {
    employeeRate: 0.08,
    employerRate: 0.1,
    minimumCombinedRate: 0.18,
    employerFullResponsibilityMinimumRate: 0.2,
    voluntaryContributionRate: 0,
    remittanceDueDays: 7,
    basisComponents: ['basic'],
    fallbackBasis: 'monthly_base_plus_allowances',
    eligibleEmploymentTypes: ['Permanent', 'Contract'],
    excludedEmploymentTypes: ['Intern', 'NYSC', 'Daily'],
  },
  providers: [],
  regulatoryChanges: [],
};

const perm = calculatePension({
  employee: { employeeId: 'P0387', employeeCode: 'P0387', employmentType: 'Permanent', status: 'Active' } as any,
  monthlyBasePay: 400000,
  monthlyAllowances: 100000,
  rsaPin: 'PEN100038712345',
  providerId: 'leadway',
}, version);
assert.equal(perm.eligible, true);
assert.ok(perm.employeeContribution > 0);
assert.ok(perm.employerContribution > 0);

const lumpsum = calculatePension({
  employee: { employeeId: 'L2289', employeeCode: 'L2289', employmentType: 'Contract', status: 'Active' } as any,
  monthlyBasePay: 500000,
  monthlyAllowances: 0,
  rsaPin: 'PEN999',
  providerId: 'leadway',
}, version);
assert.equal(lumpsum.eligible, false);
assert.equal(lumpsum.employeeContribution, 0);
assert.equal(lumpsum.employerContribution, 0);

const fundsVersion: StatutoryFundsVersion = {
  id: 'test',
  name: 'test',
  status: 'Active',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  currency: 'NGN',
  basis: 'test',
  notes: '',
  funds: [{
    id: 'nhf',
    label: 'NHF',
    shortName: 'NHF',
    enabled: true,
    payer: 'Employee',
    deductFromEmployee: true,
    calculationBasis: 'percent_of_monthly_base',
    rate: 0.025,
    monthlyCap: null,
    annualCap: null,
    minimumMonthlyIncome: 0,
    eligibilityMode: 'all',
    eligibleEmploymentTypes: ['Permanent', 'Contract'],
    remittanceFrequency: 'Monthly',
    authority: 'FMBN',
    accountingTreatment: 'deduction',
  }],
  regulatoryChanges: [],
};

const lumpsumFunds = calculateStatutoryFunds({
  employee: { employeeId: 'L2289', employeeCode: 'L2289', employmentType: 'Contract', status: 'Active', nhfApplicable: true } as any,
  monthlyBasePay: 500000,
  monthlyAllowances: 0,
  organizationEmployeeCount: 200,
}, fundsVersion);
assert.equal(lumpsumFunds.fundResults[0]?.eligible, false);
assert.equal(lumpsumFunds.fundResults[0]?.monthlyAmount, 0);

const report = buildSalarySetupExportReport([
  {
    employeeId: 'L2289',
    fullName: 'Contract Staff',
    department: 'Works',
    pension: 40000,
    deductionLines: [{ code: 'PENSION_EE', label: 'Pension', amount: 40000 }],
  },
  {
    employeeId: 'P0387',
    fullName: 'Permanent Staff',
    department: 'HR',
    pension: 25000,
    deductionLines: [{ code: 'PENSION_EE', label: 'Pension', amount: 25000 }],
  },
]);
const pensionIdx = report.columns.indexOf('Pension');
assert.ok(pensionIdx >= 0);
assert.equal(report.rows[0][pensionIdx], '');
assert.equal(report.rows[1][pensionIdx], 25000);

const mamora = pensionInputFromEmployee({
  employeeId: 'P0458',
  employeeCode: 'P0458',
  fullName: 'Mrs ABIODUN OLUWAFUNMI MAMORA',
  employmentType: 'Permanent',
  status: 'Active',
  hasDualCurrencyPayroll: true,
  periodSalary: 4419.17,
  localPeriodSalary: 6100527.02,
  sagePayrollEarnings: [
    { code: 'EXP_BASIC_TAX', name: 'EXP_ SMGT BASIC', amount: 883.83 },
    { code: 'EXP_HOUSING_TAX', name: 'EXP_SMGT HOUSING', amount: 662.88 },
    { code: 'EXP_TRANSP', name: 'EXP_SNMG TRANSPORT', amount: 441.92 },
    { code: 'EXP_OTHALL', name: 'EXP_ SMGT OTHER ALLOWANCE', amount: 2430.54 },
  ],
  sageLocalPayrollEarnings: [
    { code: 'BASIC', name: 'BASIC SALARY', amount: 1177707.92 },
    { code: 'SNMHOUSINGTAX', name: 'SENIOR MANAGEMENT HOUSING_TAX', amount: 883280.94 },
    { code: 'SNMTRANSPTAX', name: 'SENIOR MANAGER TRANSPORT', amount: 588853.96 },
    { code: 'SNMOTHALLTAX', name: 'SENIOR MANAGEMENT OTHER ALLOWANCE_T', amount: 3238696.77 },
    { code: 'PENSION_REFUND', name: 'PENSION REFUND', amount: 211987.43 },
  ],
} as any, { useHrisPackageLines: true });
const mamoraBasis = Math.round((mamora.monthlyBasePay + mamora.monthlyAllowances) * 100) / 100;
assert.equal(mamoraBasis, 2649842.82, 'Mamora pension basis is naira basic + housing + transport');
const mamoraPension = calculatePension({ ...mamora, rsaPin: 'PEN0458', providerId: 'leadway' }, version);
assert.equal(mamoraPension.employeeContribution, 211987.43);
assert.equal(mamoraPension.employerContribution, 264984.28);

const nairaRow = { usdPayroll: false, rank: 2 };
const dollarRow = { usdPayroll: true, rank: 2 };
assert.equal(shouldUsePensionSnapshot(nairaRow, dollarRow), false, 'dollar payroll must not replace naira pension');
assert.equal(shouldUsePensionSnapshot(dollarRow, nairaRow), true, 'naira payroll replaces a dollar pension row');
assert.equal(shouldUsePensionSnapshot(undefined, dollarRow), true);

const providers = [
  { id: '021', name: 'Stanbic IBTC Pension Managers Limited' },
  { id: '023', name: 'Leadway Pensure PFA Limited' },
  { id: '024', name: 'Access ARM Pensions Limited' },
  { id: '026', name: 'ARM Pension Managers (PFA) Limited' },
  { id: '030', name: 'FCMB Pensions Limited' },
];
assert.equal(matchPensionProviderId(['21'], providers), '021');
assert.equal(matchPensionProviderId(['FCMB Pensions Limited'], providers), '030');
assert.equal(matchPensionProviderId(['Access ARM Pensions Limited'], providers), '024');
assert.equal(matchPensionProviderId(['ARM Pension Managers (PFA) Limited'], providers), '026');
assert.equal(matchPensionProviderId(['Pension Fund'], providers), '');
assert.equal(pensionRemittanceCoversBothCurrencyLegs({ employeeCode: 'P0364', fullName: 'MGBEOJI NKEIRU' }, '2026-12'), true);
assert.equal(pensionRemittanceCoversBothCurrencyLegs({ employeeCode: 'P0442', fullName: 'ODULATE TEMITOPE' }, '2026-12'), true);
assert.equal(pensionRemittanceCoversBothCurrencyLegs({ employeeCode: 'P0457', fullName: 'AINA' }, '2026-12'), false);
assert.equal(Math.round(223999.28 * 2 * 100) / 100, 447998.56);
assert.equal(Math.round(236211.71 * 2 * 100) / 100, 472423.42);
assert.equal(Math.round(295264.64 * 2 * 100) / 100, 590529.28);

console.log('payroll-pension-eligibility.test.ts ok');
