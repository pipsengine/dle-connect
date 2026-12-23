/**
 * Re-running a pack in approval must name every approver whose sign-off is cleared.
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/lib/payroll-approval-rerun.test.ts
 */
import assert from 'node:assert/strict';
import {
  isPayrollRunInApproval,
  payrollApprovalSignoffsAffectedByRerun,
  payrollApprovalStageGateMessage,
} from './payroll-approval-workflow';
import type { UnifiedPayrollRun } from './payroll-run-store';

const run = (overrides: Partial<UnifiedPayrollRun>) => ({
  id: 'payroll-2026-12-salaried-DLE',
  period: '2026-12',
  periodLabel: 'December 2026 · DLE · Salaries',
  status: 'Computed',
  ...overrides,
}) as UnifiedPayrollRun;

assert.equal(isPayrollRunInApproval(run({ status: 'Computed' })), false);
assert.equal(isPayrollRunInApproval(run({ status: 'Rejected' })), false);
assert.equal(isPayrollRunInApproval(run({ status: 'Released' })), false);
assert.equal(isPayrollRunInApproval(run({ status: 'Submitted' })), true);
assert.equal(isPayrollRunInApproval(run({ status: 'Approved' })), true);

assert.deepEqual(payrollApprovalSignoffsAffectedByRerun(run({ status: 'Computed' })), []);

assert.deepEqual(
  payrollApprovalSignoffsAffectedByRerun(run({ status: 'Submitted', submittedAt: '2026-12-22T11:44:38Z' })),
  [{ stageId: 'hr-manager', title: 'HR Manager', signedBy: null }],
  'Submitted: the HR Manager was waiting, so their request is withdrawn',
);

assert.deepEqual(
  payrollApprovalSignoffsAffectedByRerun(run({
    status: 'HR Approved',
    hrReviewedAt: '2026-12-21T14:43:42Z',
    hrReviewedBy: 'Mr. OMOLOLU BANKOLE',
  })),
  [
    { stageId: 'hr-manager', title: 'HR Manager', signedBy: 'Mr. OMOLOLU BANKOLE' },
    { stageId: 'finance-manager', title: 'Finance Manager', signedBy: null },
  ],
  'HR Approved: HR signed, Finance was waiting',
);

assert.deepEqual(
  payrollApprovalSignoffsAffectedByRerun(run({
    status: 'Approved',
    hrReviewedAt: 'x', hrReviewedBy: 'HR',
    financeReviewedAt: 'x', financeReviewedBy: 'FM',
    cfoReviewedAt: 'x', cfoReviewedBy: 'CFO',
    approvedAt: 'x', approvedBy: 'MD',
  })).map((item) => item.signedBy),
  ['HR', 'FM', 'CFO', 'MD'],
  'Fully approved: all four sign-offs are cleared',
);

assert.equal(payrollApprovalStageGateMessage('finance-manager-approve', 'HR Approved'), null);
assert.equal(
  payrollApprovalStageGateMessage('finance-manager-approve', 'Finance Approved'),
  'Finance Manager approval is already done. This pack is now Finance Approved and waiting on CFO. Refresh the page to see the latest status.',
  'Stale screen after Finance approved: say already done, not "needs HR sign-off"',
);
assert.equal(
  payrollApprovalStageGateMessage('finance-manager-approve', 'Submitted'),
  'Finance Manager approval is not available yet: it needs HR Manager sign-off first. Current status: Submitted.',
);
assert.match(payrollApprovalStageGateMessage('hr-manager-approve', 'Approved') || '', /^HR Manager approval is already done\. This pack is now Approved\. /);
assert.match(payrollApprovalStageGateMessage('approve-run', 'Finance Approved') || '', /^MD \/ CEO approval is not available yet: it needs CFO sign-off first/);
assert.equal(payrollApprovalStageGateMessage('submit-run', 'Computed'), null);

console.log('payroll-approval-rerun tests passed');
