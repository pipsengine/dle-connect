/**
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/lib/finance-intelligence/reporting-dashboard.test.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import { canReadFinanceReports } from './reporting-dashboard-service';
import {
  buildReportingDashboard,
  reportingCatalogue,
  reportingTargetHref,
  resolveReportingFilters,
  type ReportingDashboardFacts,
} from './reporting-dashboard';
import { buildReportExport, reportFileName } from './reporting-export';

const filters = resolveReportingFilters({ year: '2026', period: 'November', currency: 'NGN' }, new Date('2026-11-30T12:00:00.000Z'));
const base = (): ReportingDashboardFacts => ({
  now: '2026-11-30T12:00:00.000Z',
  connected: true,
  ledgerConnected: false,
  filters,
  versions: [],
  register: [],
  scheduled: 2,
  scheduledPrevious: 1,
  pendingSignOff: 0,
  pendingSignOffPrevious: 0,
  exceptionsOpen: 1,
  exceptionsPrevious: 0,
  failedDeliveries: 0,
  downloads: [],
});

const empty = buildReportingDashboard(base());
assert.equal(empty.metrics.find((metric) => metric.label === 'Reports Generated')?.value, 0);
assert.equal(empty.metrics.find((metric) => metric.label === 'Scheduled Reports')?.value, 2);
assert.equal(empty.categories.reduce((sum, category) => sum + category.count, 0), reportingCatalogue().length);
assert.ok(empty.categories.every((category) => category.count > 0));
assert.equal(empty.reports.every((report) => report.status === 'Not generated'), true);
assert.equal(JSON.stringify(empty.metrics).includes('248'), false);
assert.equal(JSON.stringify(empty.metrics).includes('1276'), false);

const live = buildReportingDashboard({
  ...base(),
  versions: [{
    reportId: 'reporting-exposure-tax',
    category: 'Exposure Reporting',
    name: 'Tax Exposure',
    at: '2026-11-15T10:00:00.000Z',
  }],
  register: [{
    id: 'row-1',
    code: 'reporting-exposure-tax',
    name: 'Tax Exposure',
    category: 'Exposure Reporting',
    status: 'Completed',
    pendingSignOff: 0,
    lastGeneratedAt: '2026-11-15T10:00:00.000Z',
  }],
  downloads: [{ at: '2026-11-20T10:00:00.000Z' }],
});
assert.equal(live.metrics.find((metric) => metric.label === 'Reports Generated')?.value, 1);
assert.equal(live.metrics.find((metric) => metric.label === 'Compliance Reports')?.value, 1);
assert.equal(live.metrics.find((metric) => metric.label === 'Report Downloads')?.value, 1);
assert.equal(live.statuses.find((status) => status.label === 'Completed')?.count, 1);
assert.equal(live.reports.find((report) => report.id === 'reporting-exposure-tax')?.status, 'Completed');
assert.equal(live.months.at(-1)?.counts[2], 1);

assert.equal(reportingTargetHref('Report Builder'), '/finance/reporting/builder');
assert.equal(reportingTargetHref('Report Schedules'), '/finance/distribution/scheduled');
assert.equal(reportingTargetHref('Audit & History'), '/finance/audit');
assert.equal(reportingTargetHref('report:reporting-exposure-tax', live.reports), '/finance/reporting/exposure/tax');
assert.equal(reportingTargetHref('Unknown'), null);
assert.throws(() => resolveReportingFilters({ currency: 'USD' }, new Date('2026-11-30T12:00:00.000Z')), /NGN/);

assert.equal(canReadFinanceReports({ department: 'Security', roles: ['Employee'] }), false);
assert.equal(canReadFinanceReports({ department: 'Finance', roles: [] }), true);

const report = live.reports.find((item) => item.id === 'reporting-exposure-tax');
assert.ok(report);
const pdf = buildReportExport(report, 'pdf');
const xlsx = buildReportExport(report, 'xlsx');
const pptx = buildReportExport(report, 'pptx');
assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
assert.equal(pptx.body.subarray(0, 2).toString(), 'PK');
assert.equal(pptx.body.includes(Buffer.from('[Content_Types].xml')), true);
const book = XLSX.read(xlsx.body, { type: 'buffer' });
const sheet = XLSX.utils.sheet_to_json<string[]>(book.Sheets[book.SheetNames[0]], { header: 1 });
assert.equal(sheet.some((row) => row.join(' ').includes('Tax Exposure')), true);
assert.equal(reportFileName(report, 'xlsx').endsWith('.xlsx'), true);
assert.equal(pdf.contentType, 'application/pdf');
assert.doesNotMatch(pdf.body.toString(), /248 reports|1,276/);

const css = readFileSync('apps/dashboard/app/(finance)/finance/reporting-dashboard.css', 'utf8');
const client = readFileSync('apps/dashboard/app/(finance)/finance/ReportingDashboardClient.tsx', 'utf8');
assert.match(css, /grid-template-columns:repeat\(6/);
assert.match(css, /@container \(max-width:650px\)/);
for (const label of ['Reporting Dashboard', 'Report Builder', 'Scheduled Reports', 'Download']) {
  assert.match(client, new RegExp(label));
}

console.log('reporting dashboard tests passed');
