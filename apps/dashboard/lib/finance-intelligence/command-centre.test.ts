/**
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/lib/finance-intelligence/command-centre.test.ts
 */
import assert from 'node:assert/strict';
import {
  activityTitle,
  buildCommandCentreView,
  classifyActivity,
  deltaPct,
  emptyCommandCentre,
  projectHealthLabel,
  rankExpenses,
  type CommandCentreFacts,
} from './command-centre';

const badges = emptyCommandCentre().badges;

const facts = (overrides: Partial<CommandCentreFacts> = {}): CommandCentreFacts => ({
  now: '2026-11-30T12:00:00.000Z',
  connected: true,
  company: 'Dorman Long Engineering',
  fiscalYear: 2026,
  periodLabel: 'November 2026',
  paidYtd: 1_500_000,
  opexYtd: 800_000,
  opexLy: 400_000,
  commitments: 250_000,
  readyForTreasury: 2,
  readyForTreasuryValue: 90_000,
  payroll: { category: 'Salaries & Wages', ytd: 200_000, ly: 100_000 },
  expenses: [
    { category: 'Fuel', ytd: 500_000, ly: 250_000 },
    { category: 'Logistics', ytd: 300_000, ly: 0 },
  ],
  projects: [
    {
      code: 'PRJ-1',
      name: 'Jetty',
      contractValue: 1_000_000,
      currency: 'NGN',
      health: 'Healthy',
      actualCost: 700_000,
      commitments: 400_000,
    },
    {
      code: 'CORPORATE',
      name: 'Head office',
      contractValue: 9_000_000,
      currency: 'NGN',
      health: 'Healthy',
      actualCost: 1,
      commitments: 1,
    },
  ],
  activities: [
    { actionType: 'Approved', beneficiary: 'ABC Steel Ltd', reference: 'DLE26111', at: '2026-11-30T08:00:00.000Z' },
  ],
  overdueApprovals: 1,
  pendingApprovals: 4,
  exceptions: 0,
  badges,
  ...overrides,
});

assert.equal(deltaPct(150, 100), 50);
assert.equal(deltaPct(50, 0), null);

const ranked = rankExpenses([
  { category: 'Fuel', ytd: 70, ly: 35 },
  { category: 'Fuel', ytd: 30, ly: 15 },
  { category: 'Other', ytd: 10, ly: 10 },
]);
assert.equal(ranked[0]?.category, 'Fuel');
assert.equal(ranked[0]?.actual, 100);
assert.equal(ranked[0]?.share, 90.9);
assert.equal(ranked[0]?.change, 100);

assert.equal(projectHealthLabel('Healthy', 100, 101), 'Over Budget');
assert.equal(projectHealthLabel('Healthy', 100, 90), 'At Risk');
assert.equal(projectHealthLabel('Healthy', 100, 50), 'On Track');
assert.equal(projectHealthLabel('Healthy', 0, 50_000), 'On Track');
assert.equal(projectHealthLabel('Watch', 0, 0), 'At Risk');

assert.equal(classifyActivity('Marked Paid'), 'purple');
assert.equal(classifyActivity('Returned'), 'warning');
assert.match(activityTitle('Approved', 'ABC Steel Ltd'), /ABC Steel Ltd approved/);

const view = buildCommandCentreView(facts());
assert.equal(view.kpis.find((item) => item.id === 'revenue')?.valueKnown, false);
assert.equal(view.kpis.find((item) => item.id === 'opex')?.value, 1_000_000);
assert.equal(view.kpis.find((item) => item.id === 'opex')?.deltaPct, 100);
assert.equal(view.kpis.find((item) => item.id === 'commitments')?.value, 250_000);
assert.equal(view.kpis.find((item) => item.id === 'budget')?.value, 1_000_000);
assert.equal(view.budget.utilisedPct, 110);
assert.equal(view.projects.length, 1);
assert.equal(view.projects[0]?.health, 'Over Budget');
assert.equal(view.projects.some((row) => row.project === 'CORPORATE'), false);
assert.equal(view.cashFlow.find((row) => row.label === 'Cash Outflows')?.amount, 1_500_000);
assert.equal(view.cashFlow.find((row) => row.label === 'Cash Inflows')?.amount, null);
assert.equal(view.alerts.length, 3);
assert.equal(view.activities[0]?.title, 'Payment to ABC Steel Ltd approved');
assert.equal(emptyCommandCentre().kpis.every((item) => item.value === 0), true);
assert.equal(emptyCommandCentre().integrationStatus, 'Database offline');

console.log('command-centre tests passed');
