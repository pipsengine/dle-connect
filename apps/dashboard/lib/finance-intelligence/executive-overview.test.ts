/**
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/lib/finance-intelligence/executive-overview.test.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildExecutiveOverview,
  deltaPct,
  executiveDestinationHref,
  executiveDrillHref,
  emptyExecutiveOverview,
  parseExecutiveFilters,
  type ExecutiveFacts,
} from './executive-overview';

const now = new Date('2026-11-30T12:00:00.000Z');

const facts = (overrides: Partial<ExecutiveFacts> = {}): ExecutiveFacts => ({
  now: '2026-11-30T12:00:00.000Z',
  connected: true,
  ledgerConnected: false,
  year: 2026,
  month: 2,
  opexYtd: 800_000,
  opexLy: 400_000,
  paidYtd: 900_000,
  months: [
    { month: 1, expense: 100_000, outflow: 120_000 },
    { month: 2, expense: 700_000, outflow: 780_000 },
  ],
  projects: [
    { code: 'PRJ-1', name: 'Jetty', contractValue: 1_000_000, currency: 'NGN', actualCost: 400_000, commitments: 100_000 },
    { code: 'CORPORATE', name: 'Head office', contractValue: 5_000_000, currency: 'NGN', actualCost: 0, commitments: 0 },
    { code: 'PRJ-0', name: 'Unpriced', contractValue: 0, currency: 'NGN', actualCost: 50_000, commitments: 0 },
  ],
  pendingApprovals: 4,
  overdueApprovals: 1,
  readyForTreasury: 2,
  exceptions: 0,
  ...overrides,
});

const view = buildExecutiveOverview(facts());

assert.equal(deltaPct(110, 100), 10);
assert.equal(deltaPct(50, 0), null);

const filters = parseExecutiveFilters({ company: 'Dorman Long Nigeria Ltd', year: '2026', period: 'Nov', currency: 'ngn' }, now);
assert.equal(filters.company, 'Dorman Long Engineering');
assert.equal(filters.period, 'November');
assert.equal(filters.currency, 'NGN');
assert.equal(parseExecutiveFilters({}, now).period, 'November');
assert.throws(() => parseExecutiveFilters({ currency: 'USD' }, now), /NGN/);
assert.throws(() => parseExecutiveFilters({ company: 'Other Ltd' }, now), /company/i);
assert.throws(() => parseExecutiveFilters({ year: '2026', period: 'December' }, now), /not closed|future|period/i);

const opex = view.metrics.find((metric) => metric.label === 'Operating Expenses');
assert.equal(opex?.value, 800_000);
assert.equal(opex?.prior, 400_000);
assert.deepEqual(opex?.series, [100_000, 700_000]);
assert.equal(view.metrics.find((metric) => metric.label === 'Total Revenue')?.value, null);
assert.equal(view.metrics.find((metric) => metric.label === 'Gross Profit')?.value, null);
assert.equal(view.metrics.find((metric) => metric.label === 'Net Profit')?.value, null);
assert.equal(view.metrics.find((metric) => metric.label === 'Cash & Bank Balance')?.value, null);
assert.equal(view.metrics.find((metric) => metric.label === 'Budget Utilisation')?.value, 40);

assert.equal(view.budget.plan, 1_000_000);
assert.equal(view.budget.actual, 400_000);
assert.equal(view.budget.forecast, 500_000);
assert.equal(view.cash.inflow, null);
assert.equal(view.cash.outflow, 900_000);
assert.equal(view.bridge.find((row) => row.label === 'Operating Expenses')?.value, -800_000);
assert.equal(view.bridgeReady, false);
assert.equal(view.projects.length, 1);
assert.equal(view.projects[0]?.code, 'PRJ-1');
assert.equal(view.projects[0]?.margin, 50);
assert.equal(view.ageing.receivables.every((row) => row.value == null), true);
assert.equal(view.trend.every((row) => row.revenue == null), true);
assert.equal(view.pendingApprovals, 4);
assert.equal(view.insights.some((insight) => /48\.40|36\.75|11\.65/.test(insight.text)), false);

const unpriced = buildExecutiveOverview(facts({
  projects: [{ code: 'PRJ-0', name: 'Unpriced', contractValue: 0, currency: 'NGN', actualCost: 50_000, commitments: 0 }],
}));
assert.equal(unpriced.metrics.find((metric) => metric.label === 'Budget Utilisation')?.value, null);
assert.equal(unpriced.budget.plan, null);
assert.equal(unpriced.projects.length, 0);

const offline = emptyExecutiveOverview('2026-11-30T12:00:00.000Z', filters);
assert.equal(offline.connected, false);
assert.equal(offline.metrics.every((metric) => metric.value == null), true);

assert.equal(executiveDrillHref('Operating Expenses'), '/finance/reporting/management/expense');
assert.equal(executiveDrillHref('project:PRJ-1'), '/finance/data-explorer/project-cost?project=PRJ-1');
assert.equal(executiveDrillHref('unknown'), null);
assert.equal(executiveDestinationHref('work'), '/finance/approvals');
assert.equal(executiveDestinationHref('ai'), '/finance/ai-copilot');
assert.equal(executiveDestinationHref('payroll'), null);

const css = readFileSync('apps/dashboard/app/(finance)/finance/executive-overview.module.css', 'utf8');
const client = readFileSync('apps/dashboard/app/(finance)/finance/ExecutiveOverviewClient.tsx', 'utf8');
assert.match(css, /grid-template-columns:\s*repeat\(6/);
assert.match(css, /@media \(max-width: 1400px\)/);
assert.match(css, /@media \(max-width: 720px\)/);
for (const tab of ['Executive', 'Financial Performance', 'Budget & Forecast', 'Cash & Treasury', 'Projects', 'Risk & Compliance']) {
  assert.match(client, new RegExp(tab.replace('&', '&')));
}
for (const shortcut of ['My Work & Approvals', 'Financial Modelling', 'Financial Analysis', 'Financial Reporting', 'Ask Finance AI']) {
  assert.match(client, new RegExp(shortcut.replace('&', '&')));
}
assert.doesNotMatch(client, /48\.40|36\.75|₦18\.20|87\.3%/);

console.log('executive overview tests passed');
