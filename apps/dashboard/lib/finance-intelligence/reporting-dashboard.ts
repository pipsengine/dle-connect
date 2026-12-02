import { FINANCE_PAGES } from '@/lib/finance-intelligence/nav';
import {
  EXECUTIVE_MONTHS,
  parseExecutiveFilters,
  type ExecutiveFilters,
  type ResolvedExecutiveFilters,
} from '@/lib/finance-intelligence/executive-overview';

export const REPORTING_CATEGORIES = [
  'Financial Statements',
  'Management Reporting',
  'Exposure Reporting',
  'Reporting Packs',
] as const;

export const REPORTING_STATUSES = ['Completed', 'Pending', 'In Review', 'Failed'] as const;

export type ReportingFilters = ExecutiveFilters;
export type ResolvedReportingFilters = ResolvedExecutiveFilters;

export type ReportingReport = {
  id: string;
  name: string;
  category: string;
  period: string;
  status: string;
  generated: string;
  href: string;
};

export type ReportingDashboardSnapshot = {
  updated: string;
  filters: { company: string; year: string; period: string; currency: string };
  source: string;
  metrics: Array<{ label: string; value: number; previous: number; trend: number[] }>;
  months: Array<{ label: string; counts: number[] }>;
  statuses: Array<{ label: string; count: number }>;
  categories: Array<{ name: string; count: number }>;
  insights: Array<{ text: string; target: string }>;
  reports: ReportingReport[];
};

export type ReportingVersionFact = {
  reportId: string;
  category: string;
  name: string;
  at: string;
};

export type ReportingRegisterFact = {
  id: string;
  code: string;
  name: string;
  category: string;
  status: string;
  pendingSignOff: number;
  lastGeneratedAt: string | null;
};

export type ReportingDashboardFacts = {
  now: string;
  connected: boolean;
  ledgerConnected: boolean;
  filters: ResolvedReportingFilters;
  versions: ReportingVersionFact[];
  register: ReportingRegisterFact[];
  scheduled: number;
  scheduledPrevious: number;
  pendingSignOff: number;
  pendingSignOffPrevious: number;
  exceptionsOpen: number;
  exceptionsPrevious: number;
  failedDeliveries: number;
  downloads: Array<{ at: string }>;
};

const categoryForHref = (href: string) => {
  if (href.startsWith('/finance/reporting/statements/')) return 'Financial Statements';
  if (href.startsWith('/finance/reporting/management/')) return 'Management Reporting';
  if (href.startsWith('/finance/reporting/exposure/')) return 'Exposure Reporting';
  if (href.startsWith('/finance/reporting/packs/')) return 'Reporting Packs';
  return null;
};

export const reportingCatalogue = (): Array<{ id: string; name: string; category: string; href: string }> =>
  FINANCE_PAGES.flatMap((page) => {
    const category = categoryForHref(page.href);
    if (!category || !page.parentHref) return [];
    return [{ id: page.id, name: page.title, category, href: page.href }];
  });

export const reportingTargetHref = (target: string, reports: ReportingReport[] = []): string | null => {
  if (target.startsWith('report:')) {
    const id = target.slice('report:'.length);
    return reports.find((report) => report.id === id)?.href || null;
  }
  const routes: Record<string, string> = {
    'Report Builder': '/finance/reporting/builder',
    'Financial Statements': '/finance/reporting/statements',
    'Management Reporting': '/finance/reporting/management',
    'Exposure Reporting': '/finance/reporting/exposure',
    'Reporting Packs': '/finance/reporting/packs',
    'Report Schedules': '/finance/distribution/scheduled',
    'Audit & History': '/finance/audit',
    'All Reports': '/finance/reporting/builder/saved',
    'Scheduled Reports': '/finance/distribution/scheduled',
    'Report Distribution': '/finance/distribution',
    'Report Templates': '/finance/reporting/builder/templates',
    'Data & Extracts': '/finance/data-explorer',
    'Report Sign-Off': '/finance/reporting/builder/sign-off',
    Exceptions: '/finance/audit/exceptions',
  };
  return routes[target] || null;
};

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

const inMonth = (value: string | Date, year: number, month: number) => {
  const parts = lagosParts(value);
  return Boolean(parts && parts.year === year && parts.month === month);
};

const monthWindow = (year: number, month: number, size = 6) => {
  const items: Array<{ year: number; month: number }> = [];
  for (let index = size - 1; index >= 0; index -= 1) {
    const cursor = new Date(Date.UTC(year, month - 1 - index, 1));
    items.push({ year: cursor.getUTCFullYear(), month: cursor.getUTCMonth() + 1 });
  }
  return items;
};

const shortLabel = (month: number) => `${(EXECUTIVE_MONTHS[month - 1] || 'January').slice(0, 3)}`;

const statusBucket = (status: string): (typeof REPORTING_STATUSES)[number] | null => {
  const value = status.toLowerCase();
  if (/fail|reject/.test(value)) return 'Failed';
  if (/review/.test(value)) return 'In Review';
  if (/pending|await|draft|submit/.test(value)) return 'Pending';
  if (/complete|signed|approved|posted|generated/.test(value)) return 'Completed';
  return null;
};

const isCompliance = (name: string, category: string) =>
  category === 'Exposure Reporting' && /tax|statutory|compliance/i.test(name);

const countDownloads = (rows: Array<{ at: string }>, year: number, month: number) =>
  rows.filter((row) => inMonth(row.at, year, month)).length;

export const buildReportingDashboard = (facts: ReportingDashboardFacts): ReportingDashboardSnapshot => {
  const { yearNumber: year, month, period } = facts.filters;
  const window = monthWindow(year, month);
  const catalogue = reportingCatalogue();
  const registerByCode = new Map(facts.register.map((row) => [row.code, row]));
  const known = facts.connected;

  const versionsIn = (slot: { year: number; month: number }, category?: string, complianceOnly = false) =>
    facts.versions.filter((row) => inMonth(row.at, slot.year, slot.month)
      && (!category || row.category === category)
      && (!complianceOnly || isCompliance(row.name, row.category))).length;

  const generated = known ? versionsIn({ year, month }) : 0;
  const generatedPrevious = known ? versionsIn({ year: year - 1, month }) : 0;
  const generatedTrend = window.map((slot) => (known ? versionsIn(slot) : 0));
  const compliance = known ? versionsIn({ year, month }, undefined, true) : 0;
  const compliancePrevious = known ? versionsIn({ year: year - 1, month }, undefined, true) : 0;
  const complianceTrend = window.map((slot) => (known ? versionsIn(slot, undefined, true) : 0));
  const downloadTrend = window.map((slot) => (known ? countDownloads(facts.downloads, slot.year, slot.month) : 0));
  const downloads = downloadTrend[downloadTrend.length - 1] || 0;
  const downloadsPrevious = known ? countDownloads(facts.downloads, year - 1, month) : 0;

  const statuses = REPORTING_STATUSES.map((label) => ({ label, count: 0 }));
  if (known) {
    for (const row of facts.register) {
      if (!row.lastGeneratedAt || !inMonth(row.lastGeneratedAt, year, month)) continue;
      const bucket = statusBucket(row.status);
      const status = statuses.find((item) => item.label === bucket);
      if (status) status.count += 1;
    }
  }

  const months = window.map((slot) => ({
    label: `${shortLabel(slot.month)} ${slot.year}`,
    counts: REPORTING_CATEGORIES.map((category) => (known ? versionsIn(slot, category) : 0)),
  }));

  const reports: ReportingReport[] = catalogue.map((item) => {
    const saved = registerByCode.get(item.id);
    const generatedAt = saved?.lastGeneratedAt && inMonth(saved.lastGeneratedAt, year, month) ? saved.lastGeneratedAt : null;
    const stamp = generatedAt
      ? new Date(generatedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' })
      : '—';
    return {
      id: item.id,
      name: saved?.name || item.name,
      category: item.category,
      period: `${period} ${year}`,
      status: generatedAt ? (statusBucket(saved?.status || '') || 'Completed') : 'Not generated',
      generated: stamp,
      href: item.href,
    };
  }).sort((a, b) => {
    const aTime = a.generated === '—' ? 0 : 1;
    const bTime = b.generated === '—' ? 0 : 1;
    return bTime - aTime || a.category.localeCompare(b.category) || a.name.localeCompare(b.name);
  });

  const insights: ReportingDashboardSnapshot['insights'] = [];
  if (known && generated > 0 && generatedPrevious > 0) {
    const delta = ((generated - generatedPrevious) / generatedPrevious) * 100;
    insights.push({
      text: `Report generation is ${delta >= 0 ? 'up' : 'down'} ${Math.abs(delta).toFixed(1)}% versus ${period} ${year - 1}.`,
      target: 'All Reports',
    });
  } else if (known) {
    insights.push({
      text: generated === 0
        ? `No reports were generated for ${period} ${year}.`
        : `${generated} report${generated === 1 ? '' : 's'} generated for ${period} ${year}.`,
      target: 'All Reports',
    });
  }
  if (known && facts.failedDeliveries > 0) {
    insights.push({
      text: `${facts.failedDeliveries} report deliver${facts.failedDeliveries === 1 ? 'y has' : 'ies have'} failed.`,
      target: 'Report Distribution',
    });
  }
  if (known && facts.exceptionsOpen > 0) {
    insights.push({
      text: `${facts.exceptionsOpen} finance exception${facts.exceptionsOpen === 1 ? '' : 's'} remain open.`,
      target: 'Exceptions',
    });
  }
  if (known && facts.pendingSignOff > 0) {
    insights.push({
      text: `${facts.pendingSignOff} report${facts.pendingSignOff === 1 ? '' : 's'} pending sign-off.`,
      target: 'Report Sign-Off',
    });
  }
  if (!facts.ledgerConnected) {
    insights.push({
      text: 'Statement balances stay on their report pages until Sage X3 is connected. This register does not invent them.',
      target: 'Financial Statements',
    });
  }

  const flat = (value: number) => window.map(() => value);
  return {
    updated: facts.now,
    filters: {
      company: facts.filters.company,
      year: facts.filters.year,
      period: facts.filters.period,
      currency: facts.filters.currency,
    },
    source: known
      ? 'Counts come from the finance report register, versions, schedules, sign-off, exceptions and export audit. Catalogue rows are the live report routes.'
      : 'DLE Enterprise is offline. Report counts will appear when the database is reachable.',
    metrics: [
      { label: 'Reports Generated', value: generated, previous: generatedPrevious, trend: generatedTrend },
      { label: 'Scheduled Reports', value: known ? facts.scheduled : 0, previous: known ? facts.scheduledPrevious : 0, trend: flat(known ? facts.scheduled : 0) },
      { label: 'Pending Sign-off', value: known ? facts.pendingSignOff : 0, previous: known ? facts.pendingSignOffPrevious : 0, trend: flat(known ? facts.pendingSignOff : 0) },
      { label: 'Exceptions', value: known ? facts.exceptionsOpen : 0, previous: known ? facts.exceptionsPrevious : 0, trend: flat(known ? facts.exceptionsOpen : 0) },
      { label: 'Compliance Reports', value: compliance, previous: compliancePrevious, trend: complianceTrend },
      { label: 'Report Downloads', value: downloads, previous: downloadsPrevious, trend: downloadTrend },
    ],
    months,
    statuses,
    categories: REPORTING_CATEGORIES.map((name) => ({
      name,
      count: catalogue.filter((item) => item.category === name).length,
    })),
    insights,
    reports,
  };
};

export const resolveReportingFilters = (input?: Partial<ReportingFilters>, now = new Date()) =>
  parseExecutiveFilters(input, now);
