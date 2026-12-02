export const EXECUTIVE_COMPANY = 'Dorman Long Engineering';
export const EXECUTIVE_COMPANY_ALIASES = [EXECUTIVE_COMPANY, 'Dorman Long Nigeria Ltd'] as const;
export const EXECUTIVE_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;
export const AGEING_LABELS = ['Current (0–30 days)', '31–60 days', '61–90 days', '> 90 days'] as const;

const MONTH_INDEX = new Map<string, number>(
  EXECUTIVE_MONTHS.flatMap((name, index) => {
    const month = index + 1;
    return [
      [name.toLowerCase(), month],
      [name.slice(0, 3).toLowerCase(), month],
    ];
  }),
);

export type ExecutiveFilters = {
  company: string;
  year: string;
  period: string;
  currency: string;
};

export type ResolvedExecutiveFilters = {
  company: typeof EXECUTIVE_COMPANY;
  year: string;
  period: (typeof EXECUTIVE_MONTHS)[number];
  currency: 'NGN';
  yearNumber: number;
  month: number;
};

export type ExecutiveMetric = {
  label: string;
  value: number | null;
  prior: number | null;
  series: number[];
  tone: 'green' | 'red' | 'blue' | 'purple' | 'orange';
  percent?: boolean;
  lowerBetter?: boolean;
  source: string;
};

export type ExecutiveOverviewSnapshot = {
  updated: string;
  currency: 'NGN';
  filters: ExecutiveFilters;
  connected: boolean;
  ledgerConnected: boolean;
  source: string;
  metrics: ExecutiveMetric[];
  trend: Array<{ label: string; revenue: number | null; expense: number | null }>;
  bridge: Array<{ label: string; value: number | null; total?: boolean }>;
  bridgeReady: boolean;
  budget: { actual: number | null; plan: number | null; forecast: number | null };
  cash: {
    inflow: number | null;
    outflow: number | null;
    history: Array<{ label: string; inflow: number | null; outflow: number | null }>;
  };
  ageing: {
    receivables: Array<{ label: string; value: number | null }>;
    payables: Array<{ label: string; value: number | null }>;
  };
  projects: Array<{ code: string; name: string; margin: number | null }>;
  insights: Array<{ text: string; tone: string; detail: string; href: string }>;
  pendingApprovals: number;
};

export type ExecutiveMonthFact = {
  month: number;
  expense: number;
  outflow: number;
};

export type ExecutiveProjectFact = {
  code: string;
  name: string;
  contractValue: number;
  currency: string;
  actualCost: number;
  commitments: number;
};

export type ExecutiveFacts = {
  now: string;
  connected: boolean;
  ledgerConnected: boolean;
  year: number;
  month: number;
  opexYtd: number;
  opexLy: number;
  paidYtd: number;
  months: ExecutiveMonthFact[];
  projects: ExecutiveProjectFact[];
  pendingApprovals: number;
  overdueApprovals: number;
  readyForTreasury: number;
  exceptions: number;
};

export class ExecutiveFilterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExecutiveFilterError';
  }
}

const lagosParts = (now: Date) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Lagos',
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(now).map((part) => [part.type, part.value]),
  );
  return { year: Number(parts.year), month: Number(parts.month) };
};

const roundMoney = (value: number) => Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;

const round1 = (value: number) => Math.round(value * 10) / 10;

export const deltaPct = (current: number | null, previous: number | null): number | null => {
  if (current == null || previous == null || !(previous > 0) || !Number.isFinite(current)) return null;
  return round1(((current - previous) / previous) * 100);
};

const isCorporateProject = (value: string) =>
  /^(n\/?a|none|nil|null|—|-|no project|unassigned|\[?corporate\]?)$/i.test(value.trim());

const monthName = (month: number) => EXECUTIVE_MONTHS[month - 1] || 'January';

const shortMonth = (month: number) => monthName(month).slice(0, 3);

export const defaultExecutiveFilters = (now = new Date()): ResolvedExecutiveFilters => {
  const clock = lagosParts(now);
  return {
    company: EXECUTIVE_COMPANY,
    year: String(clock.year),
    period: monthName(clock.month),
    currency: 'NGN',
    yearNumber: clock.year,
    month: clock.month,
  };
};

export const parseExecutiveFilters = (input: Partial<ExecutiveFilters> = {}, now = new Date()): ResolvedExecutiveFilters => {
  const defaults = defaultExecutiveFilters(now);
  const company = String(input.company || defaults.company).trim();
  if (!EXECUTIVE_COMPANY_ALIASES.some((alias) => alias.toLowerCase() === company.toLowerCase())) {
    throw new ExecutiveFilterError('That company is not available for this report.');
  }
  const currency = String(input.currency || 'NGN').trim().toUpperCase();
  if (currency !== 'NGN') {
    throw new ExecutiveFilterError('Only NGN is available until Sage X3 currency balances are connected.');
  }
  const yearNumber = Number(String(input.year || defaults.year).trim());
  const clock = lagosParts(now);
  if (!Number.isInteger(yearNumber) || yearNumber < 2000 || yearNumber > clock.year) {
    throw new ExecutiveFilterError('Choose a financial year that is not in the future.');
  }
  const periodText = String(input.period || defaults.period).trim();
  const fromCode = /^(\d{4})-(\d{2})$/.exec(periodText);
  const month = fromCode && Number(fromCode[1]) === yearNumber
    ? Number(fromCode[2])
    : MONTH_INDEX.get(periodText.toLowerCase()) || 0;
  if (month < 1 || month > 12) {
    throw new ExecutiveFilterError('Choose a calendar month.');
  }
  if (yearNumber === clock.year && month > clock.month) {
    throw new ExecutiveFilterError('That period has not closed yet.');
  }
  return {
    company: EXECUTIVE_COMPANY,
    year: String(yearNumber),
    period: monthName(month),
    currency: 'NGN',
    yearNumber,
    month,
  };
};

const seriesThrough = (rows: ExecutiveMonthFact[], month: number, key: 'expense' | 'outflow') =>
  Array.from({ length: month }, (_, index) => {
    const found = rows.find((row) => row.month === index + 1);
    return roundMoney(found?.[key] || 0);
  });

const blankAgeing = () => AGEING_LABELS.map((label) => ({ label, value: null as number | null }));

const compactNaira = (value: number) =>
  new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', notation: 'compact', maximumFractionDigits: 1 }).format(value);

const SAGE_SOURCE = 'Sage X3 ledger pending';

export const executiveDrillHref = (key: string): string | null => {
  if (key.startsWith('project:')) {
    const code = key.slice('project:'.length).trim();
    if (!code) return null;
    return `/finance/data-explorer/project-cost?project=${encodeURIComponent(code)}`;
  }
  const routes: Record<string, string> = {
    'Total Revenue': '/finance/reporting/management/revenue',
    'Operating Expenses': '/finance/reporting/management/expense',
    'Gross Profit': '/finance/reporting/management/gross-margin',
    'Net Profit': '/finance/reporting/statements/profit-or-loss',
    'Budget Utilisation': '/finance/reporting/management/budget-vs-actual',
    'Cash & Bank Balance': '/finance/reporting/statements/cash-flows',
    trend: '/finance/analysis/performance/trend',
    bridge: '/finance/reporting/statements/profit-or-loss',
    budget: '/finance/reporting/management/budget-vs-actual',
    cash: '/finance/reporting/statements/cash-flows',
    receivables: '/finance/reporting/exposure/receivable-ageing',
    payables: '/finance/reporting/exposure/payable-ageing',
    risks: '/finance/ai-copilot/performance-summary',
    projects: '/finance/analysis/profitability/project',
  };
  return routes[key] || null;
};

export const executiveDestinationHref = (key: string): string | null => {
  const routes: Record<string, string> = {
    work: '/finance/approvals',
    modelling: '/finance/analysis/modelling',
    analysis: '/finance/analysis',
    reporting: '/finance/reporting',
    ai: '/finance/ai-copilot',
  };
  return routes[key] || null;
};

export const buildExecutiveOverview = (facts: ExecutiveFacts): ExecutiveOverviewSnapshot => {
  const known = facts.connected;
  const opex = known ? roundMoney(facts.opexYtd) : null;
  const opexPrior = known ? roundMoney(facts.opexLy) : null;
  const outflow = known ? roundMoney(facts.paidYtd) : null;
  const expenseSeries = known ? seriesThrough(facts.months, facts.month, 'expense') : [];
  const outflowSeries = known ? seriesThrough(facts.months, facts.month, 'outflow') : [];

  const projects = facts.projects
    .filter((row) => row.code.trim() && !isCorporateProject(row.code))
    .map((row) => {
      const currency = (row.currency || 'NGN').toUpperCase();
      const contract = roundMoney(row.contractValue);
      const spent = roundMoney(row.actualCost + row.commitments);
      const margin = currency === 'NGN' && contract > 0 ? round1(((contract - spent) / contract) * 100) : null;
      return {
        code: row.code.trim(),
        name: row.name.trim() || row.code.trim(),
        currency,
        contract,
        actual: roundMoney(row.actualCost),
        spent,
        margin,
      };
    });
  const budgeted = projects.filter((row) => row.currency === 'NGN' && row.contract > 0);
  const planValue = known ? roundMoney(budgeted.reduce((sum, row) => sum + row.contract, 0)) : null;
  const projectActual = known ? roundMoney(budgeted.reduce((sum, row) => sum + row.actual, 0)) : null;
  const projectForecast = known ? roundMoney(budgeted.reduce((sum, row) => sum + row.spent, 0)) : null;
  const utilisation = planValue != null && projectActual != null && planValue > 0
    ? round1((projectActual / planValue) * 100)
    : null;
  const overBudget = projects.filter((row) => row.contract > 0 && row.spent > row.contract).length;
  const ranked = projects
    .filter((row) => row.margin != null)
    .sort((a, b) => (b.margin || 0) - (a.margin || 0) || a.name.localeCompare(b.name))
    .slice(0, 5)
    .map((row) => ({ code: row.code, name: row.name, margin: row.margin }));

  const labels = Array.from({ length: facts.month }, (_, index) => shortMonth(index + 1));
  const trend = labels.map((label, index) => ({
    label,
    revenue: null,
    expense: known ? expenseSeries[index] ?? 0 : null,
  }));
  const history = labels.map((label, index) => ({
    label,
    inflow: null,
    outflow: known ? outflowSeries[index] ?? 0 : null,
  }));

  const bridge = [
    { label: 'Revenue', value: null, total: true },
    { label: 'Cost of Sales', value: null },
    { label: 'Operating Expenses', value: opex == null ? null : roundMoney(-opex) },
    { label: 'Other Income', value: null },
    { label: 'Tax', value: null },
    { label: 'Net Profit', value: null, total: true },
  ];

  const insights: ExecutiveOverviewSnapshot['insights'] = [];
  const opexDelta = deltaPct(opex, opexPrior);
  if (opex != null && opexDelta != null) {
    const up = opexDelta > 0;
    insights.push({
      tone: up ? 'red' : 'green',
      text: `Operating expenses ${up ? 'up' : 'down'} ${Math.abs(opexDelta).toFixed(1)}% to ${compactNaira(opex)} versus the same period last year.`,
      detail: `Paid expenses, retired cash advances and posted payroll for ${monthName(facts.month)} ${facts.year} year to date are ${compactNaira(opex)}, against ${compactNaira(opexPrior || 0)} last year. This excludes unretired cash advances.`,
      href: '/finance/reporting/management/expense',
    });
  } else if (opex != null) {
    insights.push({
      tone: 'blue',
      text: `Operating expenses year to date are ${compactNaira(opex)}.`,
      detail: 'There is no prior-year base for a percentage comparison. The amount is paid expenses, retired cash advances and posted payroll.',
      href: '/finance/reporting/management/expense',
    });
  }
  if (utilisation != null && planValue != null && projectActual != null) {
    insights.push({
      tone: utilisation > 100 ? 'red' : 'orange',
      text: `Project budget utilisation is ${utilisation.toFixed(1)}% (${compactNaira(projectActual)} of ${compactNaira(planValue)}).`,
      detail: 'Utilisation is NGN project payments disbursed against current NGN contract values. Open commitments are excluded from the percentage and shown as forecast.',
      href: '/finance/reporting/management/budget-vs-actual',
    });
  }
  if (overBudget > 0) {
    insights.push({
      tone: 'red',
      text: `${overBudget} project${overBudget === 1 ? '' : 's'} ${overBudget === 1 ? 'is' : 'are'} above the NGN contract value.`,
      detail: 'A project is above contract when disbursed cost plus open commitments exceeds a positive NGN contract value. Projects with no contract value are not treated as over budget.',
      href: '/finance/analysis/profitability/project',
    });
  }
  if (known && facts.overdueApprovals > 0) {
    insights.push({
      tone: 'orange',
      text: `${facts.overdueApprovals} approval${facts.overdueApprovals === 1 ? '' : 's'} ${facts.overdueApprovals === 1 ? 'is' : 'are'} overdue.`,
      detail: 'These payment approvals are past due and still awaiting action.',
      href: '/finance/approvals/monitoring/overdue',
    });
  }
  if (known && facts.exceptions > 0) {
    insights.push({
      tone: 'orange',
      text: `${facts.exceptions} finance exception${facts.exceptions === 1 ? '' : 's'} still open.`,
      detail: 'Open items on the finance exception register. They are not statement balances.',
      href: '/finance/audit/exceptions',
    });
  }
  if (known && facts.readyForTreasury > 0) {
    insights.push({
      tone: 'blue',
      text: `${facts.readyForTreasury} payment${facts.readyForTreasury === 1 ? '' : 's'} ready for treasury.`,
      detail: 'Approved payments that have not been marked paid.',
      href: '/finance/approvals/treasury',
    });
  }
  if (!facts.ledgerConnected) {
    insights.push({
      tone: 'blue',
      text: 'Revenue, profit, bank balance and ageing stay blank until Sage X3 balances are available.',
      detail: 'DLE Enterprise does not hold the general ledger. Those statement lines are left blank instead of using illustrative figures. Requires human review before they are used in a pack.',
      href: '/finance/overview/data-integration',
    });
  }

  const source = !known
    ? 'DLE Enterprise is offline. Figures will appear when the database is reachable.'
    : facts.ledgerConnected
      ? 'Sage X3 is reachable, but revenue, profit and bank balances stay blank until a verified chart of accounts is configured. Expenses and cash outflows are live from DLE Enterprise.'
      : 'Operating expenses, project budget and cash outflows are live from DLE Enterprise payments, contracts and posted payroll. Statement lines stay blank until Sage X3 is connected.';

  return {
    updated: facts.now,
    currency: 'NGN',
    filters: {
      company: EXECUTIVE_COMPANY,
      year: String(facts.year),
      period: monthName(facts.month),
      currency: 'NGN',
    },
    connected: known,
    ledgerConnected: facts.ledgerConnected,
    source,
    metrics: [
      { label: 'Total Revenue', value: null, prior: null, series: [], tone: 'green', source: SAGE_SOURCE },
      {
        label: 'Operating Expenses',
        value: opex,
        prior: opexPrior,
        series: expenseSeries,
        tone: 'red',
        lowerBetter: true,
        source: 'Paid expenses, retired advances and posted payroll',
      },
      { label: 'Gross Profit', value: null, prior: null, series: [], tone: 'blue', source: SAGE_SOURCE },
      { label: 'Net Profit', value: null, prior: null, series: [], tone: 'purple', source: SAGE_SOURCE },
      {
        label: 'Budget Utilisation',
        value: utilisation,
        prior: null,
        series: [],
        tone: 'orange',
        percent: true,
        lowerBetter: true,
        source: planValue && planValue > 0 ? 'Disbursed NGN project cost against contract value' : 'No NGN project contract values',
      },
      { label: 'Cash & Bank Balance', value: null, prior: null, series: [], tone: 'blue', source: SAGE_SOURCE },
    ],
    trend,
    bridge,
    bridgeReady: bridge.every((row) => row.value != null),
    budget: {
      actual: planValue && planValue > 0 ? projectActual : null,
      plan: planValue && planValue > 0 ? planValue : null,
      forecast: planValue && planValue > 0 ? projectForecast : null,
    },
    cash: { inflow: null, outflow, history },
    ageing: { receivables: blankAgeing(), payables: blankAgeing() },
    projects: ranked,
    insights,
    pendingApprovals: known ? facts.pendingApprovals : 0,
  };
};

export const emptyExecutiveOverview = (now = new Date().toISOString(), filters = defaultExecutiveFilters()): ExecutiveOverviewSnapshot =>
  buildExecutiveOverview({
    now,
    connected: false,
    ledgerConnected: false,
    year: filters.yearNumber,
    month: filters.month,
    opexYtd: 0,
    opexLy: 0,
    paidYtd: 0,
    months: [],
    projects: [],
    pendingApprovals: 0,
    overdueApprovals: 0,
    readyForTreasury: 0,
    exceptions: 0,
  });
