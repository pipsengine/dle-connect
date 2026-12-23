/**
 * Project payment classification and cost snapshot.
 * Run: npx tsx lib/projects-engineering/payment-cost.test.ts
 */
import assert from 'node:assert/strict';
import { deriveProjectCostSnapshot, projectBudgetAtCompletion, projectBudgetSourceLabel } from './cost-control';
import {
  classifyProjectPayment,
  groupPaymentLines,
  mergeLabourActuals,
  paymentAmountNgn,
  type ProjectPaymentLine,
} from './payment-cost';
import { amountsFromLegacy, analyzeProjectPayment, nairaReport, spendByCurrency } from './dual-currency';
import { parseProjectCreate } from './validators';
import { addLabourToActuals, payrollPeriodEnd, postedThroughFromPeriods, summarizeProjectLabourActuals } from './project-labour-actuals';

assert.equal(classifyProjectPayment({ projectCode: '', status: 'Paid', paidAt: '2026-11-01' }), null);
assert.equal(classifyProjectPayment({ projectCode: '[Corporate]', status: 'Paid', paidAt: '2026-11-01' }), null);
assert.equal(classifyProjectPayment({ projectCode: 'DL2606', status: 'Draft' }), null);
assert.equal(classifyProjectPayment({ projectCode: 'DL2606', status: 'Returned' }), null);
assert.equal(classifyProjectPayment({ projectCode: 'DL2606', status: 'Cancelled', paidAt: '2026-11-01' }), null);
assert.equal(classifyProjectPayment({ projectCode: 'DL2606', status: 'Approved' }), 'commitment');
assert.equal(classifyProjectPayment({ projectCode: 'DL2606', status: 'Ready for Treasury' }), 'commitment');
assert.equal(classifyProjectPayment({ projectCode: 'DL2606', status: 'Pending Approval' }), 'commitment');
assert.equal(classifyProjectPayment({ projectCode: 'dl2606', status: 'Paid' }), 'actual');
assert.equal(classifyProjectPayment({ projectCode: 'DL2606', status: 'Awaiting Retirement', paidAt: '2026-11-01' }), 'actual');
assert.equal(classifyProjectPayment({ projectCode: 'DL2606', status: 'Payment Processing', paidAt: '2026-11-02' }), 'actual');

assert.equal(paymentAmountNgn(5000, 'NGN', null), 5000);
assert.equal(paymentAmountNgn(10, 'USD', JSON.stringify({ amountNgn: 15000 })), 15000);
assert.equal(paymentAmountNgn(0, 'NGN', JSON.stringify({ amountNgn: 0 })), 0);

const line = (partial: Partial<ProjectPaymentLine>): ProjectPaymentLine => ({
  requestId: partial.requestId || '1',
  requestNumber: partial.requestNumber || 'PREQ-1',
  projectCode: partial.projectCode || 'DL2606',
  paymentType: partial.paymentType || 'Supplier Invoice',
  beneficiaryName: 'Vendor',
  description: '',
  expenseCode: '',
  amountNgn: partial.amountNgn || 0,
  amountNative: partial.amountNative,
  fxKnown: partial.fxKnown,
  currencyCode: partial.currencyCode || 'NGN',
  status: partial.status || 'Paid',
  kind: partial.kind || 'actual',
  paidAt: partial.paidAt || null,
  postedAt: null,
});

const grouped = groupPaymentLines([
  line({ requestId: 'a', amountNgn: 40, kind: 'actual', projectCode: 'dl2606' }),
  line({ requestId: 'b', amountNgn: 10, kind: 'commitment', status: 'Approved', projectCode: 'DL2606' }),
  line({ requestId: 'c', amountNgn: 5, kind: 'actual', projectCode: 'DL9999' }),
]);
assert.equal(grouped.get('DL2606')?.actual, 40);
assert.equal(grouped.get('DL2606')?.commitments, 10);
assert.equal(grouped.get('DL2606')?.actualCount, 1);
assert.equal(grouped.get('DL9999')?.actual, 5);

const project = {
  contractValue: 100,
  actual: 50,
  planned: 50,
  costPerformance: 1,
  schedulePerformance: 1,
  health: 'Healthy',
};

assert.equal(projectBudgetAtCompletion(project), 100);
assert.equal(projectBudgetAtCompletion({ ...project, budgetedValue: 80 }), 80);
assert.equal(projectBudgetSourceLabel({ ...project, budgetedValue: 80 }), 'Budgeted value');
assert.equal(projectBudgetSourceLabel(project), 'Fallback · contract value');

const fromPayments = deriveProjectCostSnapshot(project, { actual: 40, commitments: 10 });
assert.equal(fromPayments.bac, 100);
assert.equal(fromPayments.actual, 40);
assert.equal(fromPayments.commitments, 10);
assert.equal(fromPayments.ev, 50);
assert.equal(fromPayments.cpi, 1.25);
assert.equal(fromPayments.etc, 40);
assert.equal(fromPayments.eac, 80);
assert.equal(fromPayments.fromPayments, true);

const budgetedBac = deriveProjectCostSnapshot(
  { ...project, budgetedValue: 80 },
  { actual: 40, commitments: 10 },
);
assert.equal(budgetedBac.bac, 80);
assert.equal(budgetedBac.ev, 40);

const overrun = deriveProjectCostSnapshot(
  { ...project, actual: 0, costPerformance: 1 },
  { actual: 90, commitments: 30 },
);
assert.equal(overrun.etc, 30);
assert.equal(overrun.eac, 120);
assert.equal(overrun.vac, -20);

const proxy = deriveProjectCostSnapshot(project);
assert.notEqual(proxy.actual, 40);
assert.equal(proxy.fromPayments, false);

assert.equal(payrollPeriodEnd('2026-11'), '2026-11-15');
assert.equal(payrollPeriodEnd('bad'), '');
assert.equal(postedThroughFromPeriods(['2026-10', '2026-12', 'nope']), '2026-12-15');

const labourLines = [
  { projectCode: 'DL2601', employeeCode: 'C1', workDate: '2026-11-02', approval: 'Submitted', uniqueHours: 8, totalCostKobo: 800000 },
  { projectCode: 'DL2601', employeeCode: 'C2', workDate: '2026-11-03', approval: 'Payroll Posted', uniqueHours: 4, totalCostKobo: 500000 },
  { projectCode: 'DL2601', employeeCode: 'C1', workDate: '2026-12-20', approval: 'Submitted', uniqueHours: 8, totalCostKobo: 800000 },
  { projectCode: 'DL2601', employeeCode: 'C3', workDate: '2026-12-20', approval: 'Payroll Ready', uniqueHours: 8, totalCostKobo: 100000 },
  { projectCode: 'DL2601', employeeCode: 'C4', workDate: '2026-11-02', approval: 'Returned', uniqueHours: 8, totalCostKobo: 900000 },
  { projectCode: 'DL1949', employeeCode: 'C1', workDate: '2026-11-02', approval: 'Payroll Posted', uniqueHours: 8, totalCostKobo: 900000 },
  { projectCode: 'DL2606', employeeCode: 'C9', workDate: '2026-11-02', approval: 'Submitted', uniqueHours: 8, totalCostKobo: null },
];
const labour = summarizeProjectLabourActuals(labourLines, '2026-11-15');
assert.equal(labour.length, 1);
assert.equal(labour[0].projectCode, 'DL2601');
assert.equal(labour[0].amountNgn, 14000);
assert.equal(labour[0].employees, 3);
assert.equal(labour[0].hours, 20);

const merged = mergeLabourActuals(grouped, labour);
assert.equal(merged.get('DL2606')?.actual, 40);
assert.equal(merged.get('DL2601')?.actual, 14000);
assert.equal(merged.get('DL2601')?.lines[0].expenseCode, 'LABOUR');
const mergedAgain = mergeLabourActuals(merged, labour);
assert.equal(mergedAgain.get('DL2601')?.actual, 14000);
assert.equal(mergedAgain.get('DL2601')?.lines.filter((line) => line.expenseCode === 'LABOUR').length, 1);

const withLabour = deriveProjectCostSnapshot(project, { actual: merged.get('DL2601')!.actual, commitments: 0 });
assert.equal(withLabour.actual, 14000);

const financeProjects = addLabourToActuals(
  [{ code: 'dl2601', actualCost: 1000 }, { code: 'DL9999', actualCost: 5 }],
  labour,
);
assert.equal(financeProjects[0].actualCost, 15000);
assert.equal(financeProjects[1].actualCost, 5);

const usdJob = amountsFromLegacy('USD', 5757284.1, 5000000);
assert.equal(usdJob.contractValueUsd, 5757284.1);
assert.equal(usdJob.contractValueNgn, 0);
assert.equal(usdJob.budgetValueUsd, 5000000);
assert.equal(nairaReport(usdJob).translated, false);

const rated = { ...usdJob, budgetRate: 1500, dualCurrencySet: true };
const usdSpend = spendByCurrency([
  line({ amountNgn: 1500000, amountNative: 1000, currencyCode: 'USD', fxKnown: true, kind: 'actual' }),
  line({ amountNgn: 200000, currencyCode: 'NGN', kind: 'actual', requestId: 'ngn' }),
]);
const reported = nairaReport(rated, usdSpend);
assert.equal(reported.translated, true);
assert.equal(reported.contractNgn, 8635926150);
assert.equal(reported.budgetNgn, 7500000000);
assert.equal(reported.performanceActualNgn, 1700000);
assert.equal(reported.cashActualNgn, 1700000);
assert.equal(reported.fxVarianceNgn, 0);

const fxSpend = spendByCurrency([
  line({ amountNgn: 1800000, amountNative: 1000, currencyCode: 'USD', fxKnown: true, kind: 'actual' }),
]);
assert.equal(nairaReport(rated, fxSpend).fxVarianceNgn, 300000);

const saved = parseProjectCreate({
  code: 'DL2601',
  name: 'Marconi Yinson',
  projectType: 'ENGINEERING',
  currency: 'USD',
  contractValue: 0,
  contractValueUsd: 5757284.1,
  contractValueNgn: 0,
  budgetValueUsd: 5000000,
  budgetValueNgn: 0,
  budgetRate: 1500,
  budgetRateDate: '2026-12-17',
  plannedStart: '2026-01-01',
  plannedFinish: '2026-12-31',
  projectManagerEmployeeCode: 'P0455',
  projectManagerName: 'Idris Asipita Abubakar',
  clientName: 'Marconi EPC',
  location: 'IDL_ORO',
  description: 'Dual currency contract and budget for the Marconi modification.',
});
assert.equal(saved.error, undefined);
assert.equal(saved.data?.contractValueUsd, 5757284.1);
assert.equal(saved.data?.currency, 'USD');
assert.equal(saved.data?.budgetRate, 1500);
const missingRate = parseProjectCreate({ ...saved.data, budgetRate: 0, budgetRateDate: '' });
assert.match(missingRate.error || '', /budget rate/i);

const dualProject = {
  currency: 'USD',
  contractValue: 100,
  budgetedValue: 80,
  contractValueUsd: 100,
  contractValueNgn: 40,
  budgetValueUsd: 50,
  budgetValueNgn: 20,
  dualCurrencySet: true,
};
const usdAnalysis = analyzeProjectPayment({
  project: dualProject,
  lines: [
    line({ requestId: 'usd-1', amountNgn: 15000, amountNative: 10, currencyCode: 'USD', fxKnown: true, kind: 'actual' }),
    line({ requestId: 'ngn-1', amountNgn: 5, currencyCode: 'NGN', kind: 'commitment', status: 'Approved' }),
  ],
  requestId: 'usd-new',
  currencyCode: 'USD',
  netAmount: 8,
  paymentType: 'Supplier Invoice Payment',
  amountNgn: 12000,
  status: 'Pending Approval',
});
assert.equal(usdAnalysis.budget, 50);
assert.equal(usdAnalysis.budgetUsd, 50);
assert.equal(usdAnalysis.budgetNgn, 20);
assert.equal(usdAnalysis.committed, 18);
assert.equal(usdAnalysis.variance, 32);
assert.equal(usdAnalysis.thisAmountNgn, 12000);
assert.equal(usdAnalysis.paymentType, 'Supplier Invoice Payment');

const ngnAnalysis = analyzeProjectPayment({
  project: dualProject,
  lines: [
    line({ requestId: 'usd-1', amountNgn: 15000, amountNative: 10, currencyCode: 'USD', fxKnown: true, kind: 'actual' }),
    line({ requestId: 'ngn-1', amountNgn: 5, currencyCode: 'NGN', kind: 'actual' }),
  ],
  requestId: 'ngn-1',
  currencyCode: 'NGN',
  netAmount: 5,
  paymentType: 'Cash Advance Payment',
  status: 'Paid',
});
assert.equal(ngnAnalysis.budget, 20);
assert.equal(ngnAnalysis.budgetUsd, 50);
assert.equal(ngnAnalysis.budgetNgn, 20);
assert.equal(ngnAnalysis.committed, 5);
assert.equal(ngnAnalysis.thisAmountNgn, null);

const legacyUsdProject = {
  currency: 'USD',
  contractValue: 203519,
  budgetedValue: 94065,
};
const legacyNgnPayment = analyzeProjectPayment({
  project: legacyUsdProject,
  lines: [
    line({ requestId: 'ngn-legacy', amountNgn: 2311250, currencyCode: 'NGN', kind: 'commitment', status: 'Pending Approval' }),
  ],
  requestId: 'ngn-legacy',
  currencyCode: 'NGN',
  netAmount: 2311250,
  paymentType: 'Supplier Invoice Payment',
  status: 'Pending Approval',
});
assert.equal(legacyNgnPayment.budgetUsd, 94065);
assert.equal(legacyNgnPayment.budgetNgn, 0);
assert.equal(legacyNgnPayment.budget, 0);
assert.equal(legacyNgnPayment.committed, 2311250);

const legacyUsdPayment = analyzeProjectPayment({
  project: legacyUsdProject,
  lines: [],
  requestId: 'usd-legacy',
  currencyCode: 'USD',
  netAmount: 1000,
  paymentType: 'Supplier Invoice Payment',
  amountNgn: 1500000,
  status: 'Pending Approval',
});
assert.equal(legacyUsdPayment.budget, 94065);
assert.equal(legacyUsdPayment.budgetUsd, 94065);
assert.equal(legacyUsdPayment.committed, 1000);

console.log('payment-cost.test.ts: ok');
