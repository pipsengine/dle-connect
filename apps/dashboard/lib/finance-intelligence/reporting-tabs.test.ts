/**
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/lib/finance-intelligence/reporting-tabs.test.ts
 */
import assert from 'node:assert/strict';
import { resolveReportingFilters } from './reporting-dashboard';
import {
  buildReportingTab,
  planReportingTabAction,
  reportingInitialTab,
  reportingTabCatalogue,
  reportingTabHref,
  type ReportingTabFacts,
} from './reporting-tabs';

const filters = resolveReportingFilters({ year: '2026', period: 'December', currency: 'NGN' }, new Date('2026-12-01T08:00:00.000Z'));
const facts = (): ReportingTabFacts => ({
  now: '2026-12-01T08:00:00.000Z',
  ledgerConnected: false,
  filters,
  reports: [],
  versions: [],
  signOffs: [],
  packs: [],
  schedules: [],
  paymentOpex: null,
});

const statements = buildReportingTab('statements', facts());
assert.equal(statements.metrics[0]?.value, String(reportingTabCatalogue('statements').length));
assert.equal(statements.metrics.find((metric) => metric.label === 'Generated Statements')?.value, '0');
assert.equal(statements.rows.every((row) => row.status === 'Not generated'), true);
assert.equal(JSON.stringify(statements).includes('48.40'), false);
assert.equal(JSON.stringify(statements).includes('248'), false);
assert.match(statements.insights.join(' '), /Sage X3/);

const generated = buildReportingTab('statements', {
  ...facts(),
  reports: [{ code: 'reporting-statements-profit-or-loss', name: 'Statement of Profit or Loss', category: 'Financial Statements', status: 'Generated', pendingSignOff: 0, lastGeneratedAt: '2026-12-01T07:00:00.000Z', version: 2 }],
  versions: [{ reportId: 'reporting-statements-profit-or-loss', at: '2026-12-01T07:00:00.000Z' }],
});
assert.equal(generated.metrics.find((metric) => metric.label === 'Generated Statements')?.value, '1');
assert.equal(generated.rows.find((row) => row.id === 'reporting-statements-profit-or-loss')?.version, 'v2');

const management = buildReportingTab('management', { ...facts(), paymentOpex: 680079336.79 });
assert.match(management.metrics.find((metric) => metric.label === 'Operating expenses recorded')?.value || '', /₦/);
assert.equal(management.metrics.find((metric) => metric.label === 'Revenue / EBITDA / profit')?.value, '—');
assert.equal(JSON.stringify(management).includes('36.75'), false);

const packs = buildReportingTab('packs', facts());
assert.equal(packs.metrics.find((metric) => metric.label === 'Total Packs')?.value, '0');
assert.equal(packs.rows.length, 0);

const exposure = buildReportingTab('exposure', facts());
assert.equal(exposure.metrics.find((metric) => metric.label === 'Receivables')?.value, '—');
assert.equal(JSON.stringify(exposure).includes('12.40'), false);

const command = planReportingTabAction({
  tab: 'statements',
  action: 'Generate statement',
  values: { reportId: 'reporting-statements-profit-or-loss' },
  facts: facts(),
});
assert.equal(command.kind, 'generate');
if (command.kind === 'generate') {
  assert.equal(command.snapshot.ledgerFigures, null);
  assert.equal(JSON.stringify(command.snapshot).includes('48.40'), false);
}
assert.throws(() => planReportingTabAction({ tab: 'statements', action: 'Generate statement', values: { reportId: 'missing' }, facts: facts() }), /catalogue/);
assert.throws(() => planReportingTabAction({ tab: 'statements', action: 'Submit for sign-off', id: 'reporting-statements-profit-or-loss', facts: facts() }), /Generate/);
assert.throws(() => planReportingTabAction({ tab: 'packs', action: 'Create pack', values: { name: 'Q4' }, facts: facts() }), /pack type/);

const pack = planReportingTabAction({
  tab: 'packs',
  action: 'Create pack',
  values: { name: 'December management pack', reportId: 'reporting-packs-monthly-management' },
  facts: facts(),
});
assert.equal(pack.kind, 'pack');

const schedule = planReportingTabAction({
  tab: 'schedules',
  action: 'Create Schedule',
  values: { name: 'Month end statements', frequency: 'Monthly', date: '2026-12-02T18:00', recipient: 'Finance' },
  facts: facts(),
});
assert.equal(schedule.kind, 'schedule');
if (schedule.kind === 'schedule') assert.equal(schedule.nextRun?.startsWith('2026-12-02T17:00'), true);

assert.throws(() => planReportingTabAction({
  tab: 'schedules',
  action: 'Pause / Resume',
  id: 'missing',
  facts: facts(),
}), /not in the register/);

const paused = planReportingTabAction({
  tab: 'schedules',
  action: 'Pause / Resume',
  id: 'sch-1',
  facts: { ...facts(), schedules: [{ id: 'sch-1', reportId: null, name: 'Month end', category: 'Financial Statements', frequency: 'Monthly', nextRun: null, lastRun: null, status: 'Scheduled', recipients: '', lastResult: '', createdAt: '2026-12-01T00:00:00.000Z' }] },
});
assert.deepEqual(paused, { kind: 'schedule-status', id: 'sch-1', status: 'Paused' });

assert.equal(reportingInitialTab('/finance/reporting/statements'), 'Financial Statements');
assert.equal(reportingInitialTab('/finance/reporting', 'schedules'), 'Report Schedules');
assert.equal(reportingTabHref('Audit & History'), '/finance/audit');
assert.equal(reportingTabHref('Receivable Ageing'), '/finance/reporting/exposure/receivable-ageing');

console.log('reporting tab tests passed');
