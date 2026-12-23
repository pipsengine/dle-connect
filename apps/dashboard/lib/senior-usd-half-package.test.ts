/**
 * Nkeiru (P0364) and Mamora (P0458) half-dollar package from November 2026.
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/lib/senior-usd-half-package.test.ts
 */
import assert from 'node:assert/strict';
import type { DleEmployeeDirectoryRow } from './dle-enterprise-db';
import {
  applySeniorUsdHalfPackage,
  applySeniorUsdHalfPackageToRecords,
  evaluateSeniorUsdHalfPackage,
  SENIOR_USD_HALF_MONTHLY_GROSS_USD,
  SENIOR_USD_HALF_PENSION_RELIEF_FROM_PERIOD,
  seniorUsdHalfPackageApplies,
  seniorUsdHalfPackageFor,
} from './senior-usd-half-package';
import { septemberExcelNairaPackageFor } from './september-excel-naira-package';

const nkeiru = { employeeCode: 'P0364', fullName: 'MGBEOJI NKEIRU' } as DleEmployeeDirectoryRow;
const mamora = { employeeCode: 'P0458', fullName: 'Mrs ABIODUN OLUWAFUNMI MAMORA' } as DleEmployeeDirectoryRow;

assert.equal(seniorUsdHalfPackageApplies(nkeiru, '2026-10'), false);
assert.equal(seniorUsdHalfPackageApplies(mamora, '2026-11'), true);
assert.equal(seniorUsdHalfPackageApplies({ employeeCode: 'P0442', fullName: 'ODULATE' }, '2026-11'), false);
assert.equal(septemberExcelNairaPackageFor(nkeiru, '2026-10')?.grossNgn, 5888539.59);
assert.equal(septemberExcelNairaPackageFor(mamora, '2026-11'), null);

assert.equal(SENIOR_USD_HALF_MONTHLY_GROSS_USD, 4419.17);

const november = evaluateSeniorUsdHalfPackage(1332.99, '2026-11');
assert.equal(november.usd.gross, 4419.17);
assert.equal(november.usd.basic, 883.83);
assert.equal(november.usd.housing, 662.88);
assert.equal(november.usd.transport, 441.92);
assert.equal(november.usd.other, 2430.54);
assert.equal(november.ngn.gross, round2(november.ngn.basic + november.ngn.housing + november.ngn.transport + november.ngn.other));
assert.equal(november.payeUsd, round2(november.payeNgn / 1332.99));
assert.equal(november.netUsd, round2(november.usd.gross - november.payeUsd));

const later = evaluateSeniorUsdHalfPackage(1500, '2026-11');
assert.equal(later.usd.gross, november.usd.gross);
assert.ok(later.ngn.gross > november.ngn.gross);
assert.notEqual(later.payeUsd, november.payeUsd);
assert.notEqual(later.netUsd, november.netUsd);

assert.equal(SENIOR_USD_HALF_PENSION_RELIEF_FROM_PERIOD, '2026-12');
const novemberPaid = evaluateSeniorUsdHalfPackage(1386, '2026-11');
assert.equal(novemberPaid.ngn.gross, 6124969.62);
assert.equal(novemberPaid.payeNgn, 1348325.74);
assert.equal(novemberPaid.pensionEmployeeNgn, 220499.29);

const decemberStored = evaluateSeniorUsdHalfPackage(1399, '2026-12');
assert.equal(decemberStored.ngn.gross, 6182418.83);
assert.equal(decemberStored.pensionEmployeeNgn, 222567.47);
assert.equal(decemberStored.payeNgn, 1307046.17);
assert.equal(decemberStored.netNgn, round2(decemberStored.ngn.gross - decemberStored.payeNgn - decemberStored.bht * 0.08));
assert.ok(decemberStored.payeNgn < evaluateSeniorUsdHalfPackage(1399, '2026-11').payeNgn);

const decemberLive = evaluateSeniorUsdHalfPackage(1400, '2026-12');
assert.equal(decemberLive.ngn.gross, 6186838);
assert.equal(decemberLive.payeNgn, 1308111.19);
assert.equal(seniorUsdHalfPackageFor(nkeiru, '2026-12', 1399)?.payeNgn, 1307046.17);
assert.equal(seniorUsdHalfPackageFor(mamora, '2026-11', 1386)?.payeNgn, 1348325.74);

const applied = applySeniorUsdHalfPackage(mamora, '2026-11', 1332.99);
assert.equal(applied.periodSalary, 4419.17);
assert.equal(applied.localPeriodSalary, november.ngn.gross);
assert.equal(applied.payeCalculation?.monthlyPayeOverride, november.payeUsd);
assert.equal(applied.payeCalculation?.ngnMonthlyPayeOverride, november.payeNgn);
assert.equal(applied.hasDualCurrencyPayroll, true);
assert.equal(applied.sagePayrollEarnings?.length, 4);
assert.equal(applied.sageLocalPayrollEarnings?.length, 4);
assert.equal(seniorUsdHalfPackageFor(nkeiru, '2026-10', 1332.99), null);
assert.equal(applySeniorUsdHalfPackage(nkeiru, '2026-10', 1500).periodSalary, undefined);

const [usdRow, ngnRow] = applySeniorUsdHalfPackageToRecords([
  {
    employeeCode: 'P0364',
    fullName: 'MGBEOJI NKEIRU',
    payCurrency: 'USD',
    grossPay: 4000,
    basePay: 800,
    allowances: 3200,
    paye: 900,
    totalDeductions: 900,
    netPay: 3100,
    employerCost: 4000,
    earningLines: [],
  },
  {
    employeeCode: 'P0364',
    fullName: 'MGBEOJI NKEIRU',
    payCurrency: 'NGN',
    grossPay: 5000000,
    basePay: 1000000,
    allowances: 4000000,
    paye: 1000000,
    pensionEmployee: 200000,
    totalDeductions: 1200000,
    netPay: 3800000,
    employerCost: 5500000,
    earningLines: [],
    deductionLines: [
      { code: 'PAYE', label: 'PAYE', amount: 1000000 },
      { code: 'PENSION_EE', label: 'Pension', amount: 200000 },
    ],
  },
], '2026-11', 1500);

assert.equal(usdRow.grossPay, 4419.17);
assert.equal(usdRow.paye, later.payeUsd);
assert.equal(usdRow.netPay, later.netUsd);
assert.equal(ngnRow.grossPay, later.ngn.gross);
assert.equal(ngnRow.paye, later.payeNgn);
assert.equal(ngnRow.pensionEmployee, later.pensionEmployeeNgn);
assert.equal(ngnRow.netPay, later.netNgn);
assert.equal(ngnRow.deductionLines?.find((line) => line.code === 'PAYE')?.amount, later.payeNgn);

const octoberRows = applySeniorUsdHalfPackageToRecords([
  {
    employeeCode: 'P0458',
    payCurrency: 'USD',
    grossPay: 4000,
    basePay: 800,
    allowances: 3200,
    totalDeductions: 900,
    netPay: 3100,
    employerCost: 4000,
    earningLines: [{ code: 'OLD', name: 'Old', amount: 4000 }],
  },
], '2026-10', 1500);
assert.equal(octoberRows[0].grossPay, 4000);

const [decemberNgn] = applySeniorUsdHalfPackageToRecords([
  {
    employeeCode: 'P0458',
    fullName: 'Mrs. ABIODUN OLUWAFUNMI MAMORA',
    payCurrency: 'NGN',
    grossPay: 6182418.83,
    basePay: 1236478.17,
    allowances: 4945940.66,
    paye: 1362688.04,
    pensionEmployee: 222567.47,
    totalDeductions: 1585255.51,
    netPay: 4597163.32,
    employerCost: 6500000,
    earningLines: [],
    deductionLines: [
      { code: 'PAYE', label: 'PAYE', amount: 1362688.04 },
      { code: 'PENSION_EE', label: 'Pension', amount: 222567.47 },
    ],
  },
], '2026-12', 1399);
assert.equal(decemberNgn.paye, 1307046.17);
assert.equal(decemberNgn.netPay, decemberStored.netNgn);
assert.equal(decemberNgn.deductionLines?.find((line) => line.code === 'PAYE')?.amount, 1307046.17);

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

console.log('senior-usd-half-package.test.ts ok');
