import { FINANCE_PAGES } from '@/lib/finance-intelligence/nav';
import {
  EXECUTIVE_MONTHS,
  type ResolvedExecutiveFilters,
} from '@/lib/finance-intelligence/executive-overview';
import { reportingCatalogue } from '@/lib/finance-intelligence/reporting-dashboard';

export const REPORTING_TAB_IDS = ['statements', 'management', 'exposure', 'packs', 'schedules'] as const;
export type ReportingTabId = (typeof REPORTING_TAB_IDS)[number];

export const REPORTING_TAB_LABEL: Record<ReportingTabId, string> = {
  statements: 'Financial Statements',
  management: 'Management Reporting',
  exposure: 'Exposure Reporting',
  packs: 'Reporting Packs',
  schedules: 'Report Schedules',
};

const CATEGORY: Record<Exclude<ReportingTabId, 'schedules'>, string> = {
  statements: 'Financial Statements',
  management: 'Management Reporting',
  exposure: 'Exposure Reporting',
  packs: 'Reporting Packs',
};

export type ReportingTabCatalogueItem = {
  id: string;
  name: string;
  category: string;
  description: string;
  href: string;
  frequency: string;
};

export type ReportingTabReport = {
  code: string;
  name: string;
  category: string;
  status: string;
  pendingSignOff: number;
  lastGeneratedAt: string | null;
  version: number;
};

export type ReportingTabSignOff = {
  reportId: string;
  status: string;
  signerName: string;
  at: string;
};

export type ReportingTabPack = {
  id: string;
  type: string;
  name: string;
  period: string;
  status: string;
  createdAt: string;
  updatedAt: string;
};

export type ReportingTabSchedule = {
  id: string;
  reportId: string | null;
  name: string;
  category: string;
  frequency: string;
  nextRun: string | null;
  lastRun: string | null;
  status: string;
  recipients: string;
  lastResult: string;
  createdAt: string;
};

export type ReportingTabVersion = { reportId: string; at: string };

export type ReportingTabFacts = {
  now: string;
  ledgerConnected: boolean;
  filters: ResolvedExecutiveFilters;
  reports: ReportingTabReport[];
  versions: ReportingTabVersion[];
  signOffs: ReportingTabSignOff[];
  packs: ReportingTabPack[];
  schedules: ReportingTabSchedule[];
  paymentOpex: number | null;
};

export type ReportingTabMetric = {
  label: string;
  value: string;
  change: string;
  trend: number[];
  tone: number;
};

export type ReportingTabPanel = {
  title: string;
  kind: 'bar' | 'line' | 'donut' | 'list' | 'note';
  series: Array<{ label: string; value: number | null }>;
  note?: string;
};

export type ReportingTabRow = {
  id: string;
  name: string;
  category: string;
  description: string;
  frequency: string;
  period: string;
  status: string;
  updated: string;
  version: string;
  approvedBy: string;
  recipients: string;
  nextRun: string;
  lastRun: string;
  lastResult: string;
  href: string;
};

export type ReportingTabSnapshot = {
  tab: ReportingTabId;
  title: string;
  description: string;
  primary: string;
  updated: string;
  source: string;
  ledgerConnected: boolean;
  filters: { company: string; year: string; period: string; currency: string };
  metrics: ReportingTabMetric[];
  panels: ReportingTabPanel[];
  rows: ReportingTabRow[];
  insights: string[];
  shortcuts: Array<{ label: string; href: string }>;
};

export type ReportingTabCommand =
  | { kind: 'generate'; reportCode: string; name: string; category: string; snapshot: Record<string, unknown> }
  | { kind: 'signoff'; reportCode: string; comment: string }
  | { kind: 'approve'; reportCode: string }
  | { kind: 'pack'; name: string; packType: string; period: string }
  | { kind: 'schedule'; name: string; reportCode: string | null; category: string; frequency: string; nextRun: string | null; recipients: string }
  | { kind: 'schedule-status'; id: string; status: 'Paused' | 'Scheduled' | 'Completed' }
  | { kind: 'schedule-edit'; id: string; name: string; category: string; frequency: string; nextRun: string | null; recipients: string };

const FREQUENCIES = ['Daily', 'Weekly', 'Monthly', 'Quarterly', 'Annual', 'Ad hoc'] as const;

const lagosParts = (value: string | Date) => {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit' })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return { year: Number(parts.year), month: Number(parts.month) };
};

const inMonth = (value: string | null, year: number, month: number) => {
  if (!value) return false;
  const parts = lagosParts(value);
  return Boolean(parts && parts.year === year && parts.month === month);
};

const monthWindow = (year: number, month: number) => {
  const items: Array<{ year: number; month: number; label: string }> = [];
  for (let index = 5; index >= 0; index -= 1) {
    const cursor = new Date(Date.UTC(year, month - 1 - index, 1));
    const itemMonth = cursor.getUTCMonth() + 1;
    items.push({
      year: cursor.getUTCFullYear(),
      month: itemMonth,
      label: `${(EXECUTIVE_MONTHS[itemMonth - 1] || 'Jan').slice(0, 3)} ${cursor.getUTCFullYear()}`,
    });
  }
  return items;
};

const stamp = (value: string | null) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });
};

const compact = (value: number) => new Intl.NumberFormat('en-NG', {
  style: 'currency',
  currency: 'NGN',
  notation: 'compact',
  maximumFractionDigits: 2,
}).format(value);

const changeText = (current: number, previous: number) => {
  if (!previous) return '—';
  const delta = ((current - previous) / previous) * 100;
  return `${delta >= 0 ? '▲' : '▼'} ${Math.abs(delta).toFixed(1)}% vs prior period`;
};

const frequencyFor = (id: string) => {
  if (id.includes('board')) return 'Quarterly';
  if (id.endsWith('-custom')) return 'Ad hoc';
  return 'Monthly';
};

export const reportingTabCatalogue = (tab: ReportingTabId): ReportingTabCatalogueItem[] => {
  const pages = new Map(FINANCE_PAGES.map((page) => [page.id, page]));
  return reportingCatalogue()
    .filter((item) => tab === 'schedules' || item.category === CATEGORY[tab])
    .map((item) => ({
      id: item.id,
      name: item.name,
      category: item.category,
      description: pages.get(item.id)?.description || '',
      href: item.href,
      frequency: frequencyFor(item.id),
    }));
};

export const reportingInitialTab = (pathname: string, queryTab?: string) => {
  if (pathname === '/finance/reporting/statements') return 'Financial Statements';
  if (pathname === '/finance/reporting/management') return 'Management Reporting';
  if (pathname === '/finance/reporting/exposure') return 'Exposure Reporting';
  if (pathname === '/finance/reporting/packs') return 'Reporting Packs';
  if (queryTab === 'schedules') return 'Report Schedules';
  return 'Overview';
};

export const reportingTabHref = (label: string) => {
  const routes: Record<string, string> = {
    Overview: '/finance/reporting',
    'Financial Statements': '/finance/reporting/statements',
    'Management Reporting': '/finance/reporting/management',
    'Exposure Reporting': '/finance/reporting/exposure',
    'Reporting Packs': '/finance/reporting/packs',
    'Report Schedules': '/finance/reporting?tab=schedules',
    'Scheduled Reports': '/finance/reporting?tab=schedules',
    'Audit & History': '/finance/audit',
    Reconciliation: '/finance/overview/data-integration',
    'Report Templates': '/finance/reporting/builder/templates',
    'Comparative Analysis': '/finance/analysis/performance',
    'Approval & Sign-off': '/finance/reporting/builder/sign-off',
    'Approval Workflow': '/finance/reporting/builder/sign-off',
    'EBITDA Analysis': '/finance/reporting/management/ebitda',
    'Budget Performance': '/finance/reporting/management/budget-vs-actual',
    'Project Profitability': '/finance/reporting/management/project-profitability',
    'Report Builder': '/finance/reporting/builder',
    'Receivable Ageing': '/finance/reporting/exposure/receivable-ageing',
    'Payable Ageing': '/finance/reporting/exposure/payable-ageing',
    'FX Exposure': '/finance/reporting/exposure/fx',
    'Risk Analysis': '/finance/analysis',
    'Pack Builder': '/finance/reporting/packs/custom',
    'Pack Templates': '/finance/reporting/builder/templates',
    Distribution: '/finance/distribution',
    'Distribution & Access': '/finance/distribution',
    Scheduling: '/finance/reporting?tab=schedules',
    'Schedule Builder': '/finance/reporting?tab=schedules',
    'Automation Rules': '/finance/distribution',
    'Execution History': '/finance/audit',
    'Schedule Calendar': '/finance/distribution/scheduled',
  };
  return routes[label] || null;
};

const SHORTCUTS: Record<ReportingTabId, string[]> = {
  statements: ['Reconciliation', 'Report Templates', 'Comparative Analysis', 'Approval & Sign-off'],
  management: ['EBITDA Analysis', 'Budget Performance', 'Project Profitability', 'Report Builder'],
  exposure: ['Receivable Ageing', 'Payable Ageing', 'FX Exposure', 'Risk Analysis'],
  packs: ['Pack Builder', 'Pack Templates', 'Distribution', 'Scheduling', 'Approval Workflow'],
  schedules: ['Schedule Builder', 'Automation Rules', 'Distribution & Access', 'Execution History', 'Schedule Calendar'],
};

const COPY: Record<ReportingTabId, { description: string; primary: string }> = {
  statements: { description: 'Generate, reconcile and manage statutory financial statements.', primary: 'Generate statement' },
  management: { description: 'Monitor profitability, budgets, operating costs and project performance.', primary: 'Generate report' },
  exposure: { description: 'Monitor receivables, payables, concentration and financial risks.', primary: 'Generate exposure report' },
  packs: { description: 'Assemble, review and distribute executive and management financial packs.', primary: 'Create pack' },
  schedules: { description: 'Create, automate and manage report generation, approval and distribution schedules.', primary: 'Create Schedule' },
};

const metric = (label: string, value: string, change: string, trend: number[], tone: number): ReportingTabMetric => ({
  label, value, change, trend, tone,
});

export const buildReportingTab = (tab: ReportingTabId, facts: ReportingTabFacts): ReportingTabSnapshot => {
  const { year, month } = { year: facts.filters.yearNumber, month: facts.filters.month };
  const prior = monthWindow(year, month).at(-2) || { year: year - 1, month };
  const window = monthWindow(year, month);
  const catalogue = reportingTabCatalogue(tab === 'schedules' ? 'statements' : tab);
  const category = tab === 'schedules' ? '' : CATEGORY[tab];
  const inCategory = (value: string) => !category || value === category;
  const versions = facts.versions.filter((row) => inCategory(facts.reports.find((report) => report.code === row.reportId)?.category || catalogue.find((item) => item.id === row.reportId)?.category || ''));
  const countMonths = window.map((item) => versions.filter((row) => inMonth(row.at, item.year, item.month)).length);
  const generated = versions.filter((row) => inMonth(row.at, year, month)).length;
  const generatedPrior = versions.filter((row) => inMonth(row.at, prior.year, prior.month)).length;
  const periodLabel = `${facts.filters.period} ${facts.filters.year}`;
  const ledgerNote = facts.ledgerConnected
    ? 'Sage X3 is connected. Ledger amounts are still omitted until a verified chart of accounts is available.'
    : 'Sage X3 balances are not connected, so statement amounts stay blank.';

  const reportRow = (item: ReportingTabCatalogueItem): ReportingTabRow => {
    const stored = facts.reports.find((report) => report.code === item.id);
    const approved = facts.signOffs.find((row) => row.reportId === item.id && /approved/i.test(row.status));
    return {
      id: item.id,
      name: item.name,
      category: item.category,
      description: item.description,
      frequency: item.frequency,
      period: periodLabel,
      status: stored?.status || 'Not generated',
      updated: stamp(stored?.lastGeneratedAt || null),
      version: stored?.version ? `v${stored.version}` : '—',
      approvedBy: approved?.signerName || '—',
      recipients: '—',
      nextRun: '—',
      lastRun: '—',
      lastResult: '—',
      href: item.href,
    };
  };

  let metrics: ReportingTabMetric[] = [];
  let panels: ReportingTabPanel[] = [];
  let rows: ReportingTabRow[] = [];
  const insights: string[] = [];

  if (tab === 'statements' || tab === 'management' || tab === 'exposure') {
    const items = reportingTabCatalogue(tab);
    rows = items.map(reportRow);
    const pending = rows.filter((row) => /review|pending|await/i.test(row.status)).length;
    const approved = rows.filter((row) => /approved/i.test(row.status)).length;
    const statusOfGenerated = rows.filter((row) => row.status !== 'Not generated');
    const statusCounts = ['Approved', 'Generated', 'In Review', 'Pending', 'Failed'].map((label) => ({
      label,
      value: statusOfGenerated.filter((row) => row.status.toLowerCase() === label.toLowerCase() || (label === 'Pending' && /pending|await/i.test(row.status))).length,
    })).filter((item) => item.value > 0);
    metrics = [
      metric(tab === 'statements' ? 'Available Statements' : 'Available Reports', String(items.length), 'Authorised catalogue', countMonths, 0),
      metric(tab === 'statements' ? 'Generated Statements' : 'Generated this period', String(generated), changeText(generated, generatedPrior), countMonths, 1),
      metric('Pending Sign-off', String(pending), pending ? `${pending} open` : '—', [pending], 2),
      metric(tab === 'statements' ? 'Approved Statements' : 'Approved', String(approved), approved ? `${approved} approved` : '—', [approved], 3),
    ];
    if (tab === 'management') {
      metrics.splice(2, 0, metric('Operating expenses recorded', facts.paymentOpex == null ? '—' : compact(facts.paymentOpex), 'Paid expenses, retired advances and posted payroll', countMonths, 4));
      metrics.push(metric('Revenue / EBITDA / profit', '—', ledgerNote, [], 5));
    }
    if (tab === 'exposure') {
      metrics.push(
        metric('Receivables', '—', ledgerNote, [], 4),
        metric('Payables', '—', ledgerNote, [], 5),
      );
    }
    panels = [
      { title: tab === 'statements' ? 'Statement generation trend' : 'Reports generated (last 6 periods)', kind: 'bar', series: window.map((item, index) => ({ label: item.label, value: countMonths[index] })) },
      { title: 'Status this period', kind: 'donut', series: statusCounts.length ? statusCounts : [{ label: 'Not generated', value: rows.length }] },
      tab === 'exposure'
        ? { title: 'Ageing and concentration', kind: 'note', series: [], note: ledgerNote }
        : { title: 'Ledger amounts', kind: 'note', series: [], note: ledgerNote },
    ];
    if (!generated) insights.push(`No ${REPORTING_TAB_LABEL[tab].toLowerCase()} were generated for ${periodLabel}.`);
    if (pending) insights.push(`${pending} ${pending === 1 ? 'report is' : 'reports are'} waiting for sign-off.`);
    insights.push(ledgerNote);
  }

  if (tab === 'packs') {
    const types = reportingTabCatalogue('packs');
    const periodPacks = facts.packs.filter((pack) => !pack.period || pack.period === periodLabel || inMonth(pack.createdAt, year, month));
    const priorPacks = facts.packs.filter((pack) => inMonth(pack.createdAt, prior.year, prior.month)).length;
    const pending = facts.packs.filter((pack) => /review|pending|approval|draft/i.test(pack.status)).length;
    const distributed = facts.schedules.filter((row) => row.lastRun && /completed|delivered/i.test(row.status)).length;
    const scheduled = facts.schedules.filter((row) => row.status === 'Scheduled' && row.reportId == null).length;
    const byType = types.map((type) => ({ label: type.name, value: facts.packs.filter((pack) => pack.type === type.name || pack.type === type.id).length }));
    metrics = [
      metric('Total Packs', String(facts.packs.length), changeText(periodPacks.length, priorPacks), window.map((item) => facts.packs.filter((pack) => inMonth(pack.createdAt, item.year, item.month)).length), 0),
      metric('Generated this period', String(periodPacks.length), changeText(periodPacks.length, priorPacks), window.map((item) => facts.packs.filter((pack) => inMonth(pack.createdAt, item.year, item.month)).length), 1),
      metric('Pending approval', String(pending), pending ? `${pending} open` : '—', [pending], 2),
      metric('Distributed', String(distributed), 'Completed deliveries', [distributed], 3),
      metric('Scheduled', String(scheduled), scheduled ? `${scheduled} waiting` : '—', [scheduled], 4),
    ];
    panels = [
      { title: 'Packs by type', kind: 'donut', series: byType },
      { title: 'Packs created (last 6 periods)', kind: 'bar', series: window.map((item) => ({ label: item.label, value: facts.packs.filter((pack) => inMonth(pack.createdAt, item.year, item.month)).length })) },
      { title: 'Catalogue types', kind: 'list', series: types.map((type) => ({ label: type.name, value: facts.packs.filter((pack) => pack.type === type.name).length })) },
    ];
    rows = facts.packs.map((pack) => ({
      id: pack.id,
      name: pack.name,
      category: pack.type,
      description: '',
      frequency: frequencyFor(pack.type),
      period: pack.period || periodLabel,
      status: pack.status,
      updated: stamp(pack.updatedAt || pack.createdAt),
      version: '—',
      approvedBy: '—',
      recipients: '—',
      nextRun: '—',
      lastRun: '—',
      lastResult: '—',
      href: types.find((type) => type.name === pack.type)?.href || '/finance/reporting/packs',
    }));
    if (!facts.packs.length) insights.push(`No reporting packs are stored for ${periodLabel}.`);
    insights.push(ledgerNote);
  }

  if (tab === 'schedules') {
    const active = facts.schedules.filter((row) => row.status === 'Scheduled').length;
    const paused = facts.schedules.filter((row) => row.status === 'Paused').length;
    const completed = facts.schedules.filter((row) => inMonth(row.lastRun, year, month)).length;
    const completedPrior = facts.schedules.filter((row) => inMonth(row.lastRun, prior.year, prior.month)).length;
    const failed = facts.schedules.filter((row) => /fail/i.test(row.status)).length;
    const categories = ['Financial Statements', 'Management Reporting', 'Exposure Reporting', 'Reporting Packs', 'Custom / Others'];
    metrics = [
      metric('Total Schedules', String(facts.schedules.length), 'Stored schedules', [facts.schedules.length], 0),
      metric('Active Schedules', String(active), active ? `${active} scheduled` : '—', [active], 1),
      metric('Paused Schedules', String(paused), paused ? `${paused} paused` : '—', [paused], 2),
      metric('Completed this period', String(completed), changeText(completed, completedPrior), window.map((item) => facts.schedules.filter((row) => inMonth(row.lastRun, item.year, item.month)).length), 3),
      metric('Failed runs', String(failed), failed ? `${failed} failed` : '—', [failed], 4),
    ];
    panels = [
      { title: 'Schedules by category', kind: 'donut', series: categories.map((label) => ({ label, value: facts.schedules.filter((row) => row.category === label).length })) },
      { title: 'Completed runs (last 6 periods)', kind: 'bar', series: window.map((item) => ({ label: item.label, value: facts.schedules.filter((row) => inMonth(row.lastRun, item.year, item.month)).length })) },
      { title: 'Next runs', kind: 'list', series: facts.schedules.filter((row) => row.status === 'Scheduled' && row.nextRun).slice(0, 5).map((row) => ({ label: row.name, value: 1 })) },
    ];
    rows = facts.schedules.map((row) => ({
      id: row.id,
      name: row.name,
      category: row.category,
      description: '',
      frequency: row.frequency,
      period: periodLabel,
      status: row.status,
      updated: stamp(row.createdAt),
      version: '—',
      approvedBy: '—',
      recipients: row.recipients || '—',
      nextRun: stamp(row.nextRun),
      lastRun: stamp(row.lastRun),
      lastResult: row.lastResult || '—',
      href: '/finance/distribution/scheduled',
    }));
    const next = facts.schedules.find((row) => row.status === 'Scheduled' && row.nextRun);
    if (next) insights.push(`Next run: ${next.name} (${stamp(next.nextRun)}).`);
    if (!facts.schedules.length) insights.push('No report schedules are stored.');
    if (failed) insights.push(`${failed} schedule ${failed === 1 ? 'run has' : 'runs have'} failed.`);
  }

  return {
    tab,
    title: REPORTING_TAB_LABEL[tab],
    description: COPY[tab].description,
    primary: COPY[tab].primary,
    updated: facts.now,
    source: facts.ledgerConnected
      ? 'Report register is live. Sage X3 amounts stay blank until the chart of accounts is verified.'
      : 'Report register is live. Sage X3 is offline, so ledger amounts stay blank.',
    ledgerConnected: facts.ledgerConnected,
    filters: {
      company: facts.filters.company,
      year: facts.filters.year,
      period: facts.filters.period,
      currency: facts.filters.currency,
    },
    metrics: metrics.slice(0, 6),
    panels,
    rows,
    insights,
    shortcuts: SHORTCUTS[tab].map((label) => ({ label, href: reportingTabHref(label) || '/finance/reporting' })),
  };
};

const clean = (value: string | undefined, limit: number) => String(value || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, limit);

const parseNextRun = (value: string) => {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!match) throw new Error('Enter the next run as a local date and time.');
  const parsed = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:00+01:00`);
  if (Number.isNaN(parsed.getTime())) throw new Error('Enter the next run as a local date and time.');
  return parsed.toISOString();
};

export const planReportingTabAction = (input: {
  tab: ReportingTabId;
  action: string;
  id?: string;
  values?: Record<string, string>;
  facts: ReportingTabFacts;
}): ReportingTabCommand => {
  const action = input.action.toLowerCase();
  const values = input.values || {};
  const catalogue = reportingTabCatalogue(input.tab === 'schedules' ? 'statements' : input.tab);
  const allCatalogue = reportingCatalogue();
  const reportCode = clean(values.reportId || input.id, 60);
  const known = allCatalogue.find((item) => item.id === reportCode);

  if (action.startsWith('generate')) {
    if (!known || (input.tab !== 'schedules' && known.category !== CATEGORY[input.tab as Exclude<ReportingTabId, 'schedules'>])) {
      throw new Error('Choose a report from the authorised catalogue.');
    }
    return {
      kind: 'generate',
      reportCode: known.id,
      name: known.name,
      category: known.category,
      snapshot: {
        company: input.facts.filters.company,
        year: input.facts.filters.year,
        period: input.facts.filters.period,
        currency: input.facts.filters.currency,
        ledgerFigures: null,
        note: 'Sage X3 balances were not available for this version. No ledger amounts were stored.',
      },
    };
  }
  if (action.includes('sign-off') || action.includes('sign off')) {
    if (!known) throw new Error('Choose a report from the authorised catalogue.');
    const stored = input.facts.reports.find((report) => report.code === known.id);
    if (!stored || stored.status === 'Not generated') throw new Error('Generate the report before submitting it for sign-off.');
    return { kind: 'signoff', reportCode: known.id, comment: clean(values.name, 500) };
  }
  if (action === 'approve') {
    if (!known) throw new Error('Choose a report from the authorised catalogue.');
    const pending = input.facts.signOffs.some((row) => row.reportId === known.id && /pending|await|review/i.test(row.status));
    if (!pending) throw new Error('There is no pending sign-off to approve.');
    return { kind: 'approve', reportCode: known.id };
  }
  if (action.includes('pack') || action === 'create pack') {
    const name = clean(values.name, 200);
    const packType = clean(values.reportId || values.frequency, 80);
    const type = reportingTabCatalogue('packs').find((item) => item.id === packType || item.name === packType);
    if (name.length < 2) throw new Error('Enter a pack name.');
    if (!type) throw new Error('Choose a pack type from the catalogue.');
    return { kind: 'pack', name, packType: type.name, period: `${input.facts.filters.period} ${input.facts.filters.year}` };
  }
  if (action.includes('schedule') && (action.includes('create') || action === 'create schedule')) {
    const name = clean(values.name, 200);
    const frequency = clean(values.frequency, 20) || 'Monthly';
    if (name.length < 2) throw new Error('Enter a schedule name.');
    if (!FREQUENCIES.includes(frequency as typeof FREQUENCIES[number])) throw new Error('Choose a valid frequency.');
    const linked = reportCode ? allCatalogue.find((item) => item.id === reportCode) : null;
    if (reportCode && !linked) throw new Error('Choose a report from the authorised catalogue.');
    return {
      kind: 'schedule',
      name,
      reportCode: linked?.id || null,
      category: linked?.category || 'Custom / Others',
      frequency,
      nextRun: parseNextRun(clean(values.date, 40)),
      recipients: clean(values.recipient, 200),
    };
  }
  if (action.includes('run') || action.includes('pause') || action.includes('resume') || action === 'edit') {
    const schedule = input.facts.schedules.find((row) => row.id === clean(input.id, 60));
    if (!schedule) throw new Error('That schedule is not in the register.');
    if (action.includes('run')) return { kind: 'schedule-status', id: schedule.id, status: 'Completed' };
    if (action.includes('pause') && action.includes('resume')) {
      if (schedule.status === 'Scheduled') return { kind: 'schedule-status', id: schedule.id, status: 'Paused' };
      if (schedule.status === 'Paused') return { kind: 'schedule-status', id: schedule.id, status: 'Scheduled' };
      throw new Error('That schedule cannot be paused or resumed.');
    }
    if (action.includes('pause')) {
      if (schedule.status !== 'Scheduled') throw new Error('Only an active schedule can be paused.');
      return { kind: 'schedule-status', id: schedule.id, status: 'Paused' };
    }
    if (action.includes('resume')) {
      if (schedule.status !== 'Paused') throw new Error('Only a paused schedule can be resumed.');
      return { kind: 'schedule-status', id: schedule.id, status: 'Scheduled' };
    }
    const frequency = clean(values.frequency, 20) || schedule.frequency;
    if (!FREQUENCIES.includes(frequency as typeof FREQUENCIES[number])) throw new Error('Choose a valid frequency.');
    return {
      kind: 'schedule-edit',
      id: schedule.id,
      name: clean(values.name, 200) || schedule.name,
      category: schedule.category,
      frequency,
      nextRun: values.date ? parseNextRun(clean(values.date, 40)) : schedule.nextRun,
      recipients: clean(values.recipient, 200) || schedule.recipients,
    };
  }
  throw new Error('That action is not available.');
};
