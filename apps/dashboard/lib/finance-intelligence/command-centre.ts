import type { FinanceBadgeSnapshot } from '@/lib/finance-intelligence/store';

export type CommandCentreHealth = 'On Track' | 'At Risk' | 'Over Budget';
export type CommandCentreActivityType = 'success' | 'warning' | 'info' | 'danger' | 'purple';
export type CommandCentreAlertTone = 'red' | 'orange' | 'amber' | 'blue';

export type FinanceCommandCentreKpi = {
  id: string;
  label: string;
  value: number;
  unit: 'currency' | 'count';
  deltaPct: number | null;
  increaseIsFavourable: boolean;
  subtitle: string | null;
  progress: number | null;
  /** False when the figure is not in DLE Enterprise yet (Sage X3 ledger). */
  valueKnown: boolean;
};

export type FinanceCommandCentreSnapshot = {
  generatedAt: string;
  source: string;
  lastRefreshAt: string | null;
  integrationStatus: string;
  filters: {
    company: string;
    businessUnit: string;
    fiscalYear: string;
    period: string;
    currency: string;
    basis: 'Actual';
  };
  kpis: FinanceCommandCentreKpi[];
  budget: {
    utilisedPct: number;
    spent: number;
    available: number;
    total: number;
    note: string;
    rows: Array<{
      name: string;
      budget: number | null;
      actual: number | null;
      variance: number | null;
      percent: number | null;
    }>;
  };
  expenses: Array<{
    category: string;
    actual: number;
    share: number;
    change: number | null;
  }>;
  cashFlow: Array<{
    label: string;
    amount: number | null;
    tone: 'positive' | 'negative' | 'neutral';
  }>;
  projects: Array<{
    project: string;
    name: string;
    contractValue: number;
    budget: number;
    actualCost: number;
    commitments: number;
    forecastCost: number;
    variance: number;
    revenue: number;
    grossMargin: number;
    margin: number;
    health: CommandCentreHealth;
  }>;
  activities: Array<{
    title: string;
    reference: string;
    at: string;
    type: CommandCentreActivityType;
  }>;
  alerts: Array<{
    id: string;
    title: string;
    description: string;
    action: string;
    href: string;
    tone: CommandCentreAlertTone;
  }>;
  pendingApprovals: number;
  overdueApprovals: number;
  exceptions: number;
  badges: FinanceBadgeSnapshot;
};

export type ExpenseInput = { category: string; ytd: number; ly: number };

export type ProjectInput = {
  code: string;
  name: string;
  contractValue: number;
  currency: string;
  health: string;
  actualCost: number;
  commitments: number;
};

export type ActivityInput = {
  actionType: string;
  beneficiary: string;
  reference: string;
  at: string;
};

export type CommandCentreFacts = {
  now: string;
  connected: boolean;
  company: string;
  fiscalYear: number;
  periodLabel: string;
  paidYtd: number;
  opexYtd: number;
  opexLy: number;
  commitments: number;
  readyForTreasury: number;
  readyForTreasuryValue: number;
  payroll: ExpenseInput | null;
  expenses: ExpenseInput[];
  projects: ProjectInput[];
  activities: ActivityInput[];
  overdueApprovals: number;
  pendingApprovals: number;
  exceptions: number;
  badges: FinanceBadgeSnapshot;
};

const SAGE_PENDING = 'Sage X3 ledger pending';

const emptyBadges = (): FinanceBadgeSnapshot => ({
  paymentApprovals: 0,
  approvalInbox: 0,
  approvalMonitoring: 0,
  overdueApprovals: 0,
  scheduledReports: 0,
  failedDeliveries: 0,
  dataIntegration: 0,
  exceptions: 0,
});

export const roundMoney = (value: number) => {
  const amount = Number.isFinite(value) ? value : 0;
  return Math.round(amount * 100) / 100;
};

export const deltaPct = (current: number, previous: number): number | null => {
  if (!(previous > 0) || !Number.isFinite(current)) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
};

const compact = (value: unknown) => String(value ?? '').trim();

const isCorporateProject = (value: string) =>
  /^(n\/?a|none|nil|null|—|-|no project|unassigned|\[?corporate\]?)$/i.test(value);

export const rankExpenses = (rows: ExpenseInput[], limit = 7) => {
  const merged = new Map<string, { ytd: number; ly: number }>();
  for (const row of rows) {
    const category = compact(row.category) || 'Other Expenses';
    const current = merged.get(category) || { ytd: 0, ly: 0 };
    current.ytd += Number(row.ytd) || 0;
    current.ly += Number(row.ly) || 0;
    merged.set(category, current);
  }
  const all = [...merged.entries()]
    .map(([category, value]) => ({ category, ytd: value.ytd, ly: value.ly }))
    .filter((row) => row.ytd > 0 || row.ly > 0)
    .sort((a, b) => b.ytd - a.ytd || a.category.localeCompare(b.category));
  const head = all.slice(0, limit);
  const rest = all.slice(limit);
  if (rest.length) {
    const rolled = rest.reduce((sum, row) => ({ ytd: sum.ytd + row.ytd, ly: sum.ly + row.ly }), { ytd: 0, ly: 0 });
    const existing = head.find((row) => row.category === 'Other Expenses');
    if (existing) {
      existing.ytd += rolled.ytd;
      existing.ly += rolled.ly;
    } else {
      head.push({ category: 'Other Expenses', ...rolled });
    }
  }
  const total = head.reduce((sum, row) => sum + Math.max(0, row.ytd), 0);
  return head.map((row) => ({
    category: row.category,
    actual: roundMoney(row.ytd),
    share: total > 0 ? Math.round((Math.max(0, row.ytd) / total) * 1000) / 10 : 0,
    change: deltaPct(row.ytd, row.ly),
  }));
};

export const projectHealthLabel = (stored: string, budget: number, forecast: number): CommandCentreHealth => {
  if (budget > 0 && forecast > budget) return 'Over Budget';
  if (budget > 0 && forecast >= budget * 0.9) return 'At Risk';
  if (/critical/i.test(stored)) return 'Over Budget';
  if (/watch|risk/i.test(stored)) return 'At Risk';
  return 'On Track';
};

export const classifyActivity = (actionType: string): CommandCentreActivityType => {
  const action = actionType.toLowerCase();
  if (/reject|cancel|do not pay|do-not-pay/.test(action)) return 'danger';
  if (/return|pending|overdue/.test(action)) return 'warning';
  if (/paid|treasury|bank/.test(action)) return 'purple';
  if (/approv|posted|retir|complete|closed/.test(action)) return 'success';
  return 'info';
};

export const activityTitle = (actionType: string, beneficiary: string) => {
  const who = compact(beneficiary) || 'a payee';
  const action = compact(actionType) || 'Updated';
  const lower = action.toLowerCase();
  if (lower.includes('paid')) return `Payment to ${who} marked paid`;
  if (lower.includes('approv')) return `Payment to ${who} approved`;
  if (/reject|do not pay/.test(lower)) return `Payment to ${who} was rejected`;
  if (lower.includes('cancel')) return `Payment to ${who} was cancelled`;
  if (lower.includes('return')) return `Payment to ${who} returned for review`;
  if (lower.includes('submit')) return `Request from ${who} submitted`;
  if (lower.includes('treasury')) return `Payment to ${who} released to treasury`;
  if (lower.includes('post')) return `Payment to ${who} posted`;
  return `${action} · ${who}`;
};

const money = (value: number) =>
  new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 0 }).format(value);

export const buildCommandCentreView = (facts: CommandCentreFacts): FinanceCommandCentreSnapshot => {
  const expenseRows = facts.payroll && (facts.payroll.ytd > 0 || facts.payroll.ly > 0)
    ? [...facts.expenses, facts.payroll]
    : facts.expenses;
  const expenses = rankExpenses(expenseRows);
  const opexYtd = roundMoney(facts.opexYtd + (facts.payroll?.ytd || 0));
  const opexLy = roundMoney(facts.opexLy + (facts.payroll?.ly || 0));

  const projects = facts.projects
    .filter((row) => compact(row.code) && !isCorporateProject(compact(row.code)))
    .map((row) => {
      const budget = roundMoney(row.contractValue);
      const actualCost = roundMoney(row.actualCost);
      const commitments = roundMoney(row.commitments);
      const forecastCost = roundMoney(actualCost + commitments);
      const variance = roundMoney(budget - forecastCost);
      return {
        project: compact(row.code),
        name: compact(row.name) || compact(row.code),
        contractValue: budget,
        budget,
        actualCost,
        commitments,
        forecastCost,
        variance,
        revenue: 0,
        grossMargin: 0,
        margin: 0,
        health: projectHealthLabel(row.health, budget, forecastCost),
        currency: (compact(row.currency) || 'NGN').toUpperCase(),
      };
    })
    .sort((a, b) => {
      const rank = { 'Over Budget': 0, 'At Risk': 1, 'On Track': 2 };
      return rank[a.health] - rank[b.health] || b.forecastCost - a.forecastCost || a.project.localeCompare(b.project);
    });

  const portfolio = projects.filter((row) => row.currency === 'NGN');
  const budgetTotal = roundMoney(portfolio.reduce((sum, row) => sum + row.budget, 0));
  const budgetSpent = roundMoney(portfolio.reduce((sum, row) => sum + row.actualCost + row.commitments, 0));
  const budgetAvailable = roundMoney(Math.max(0, budgetTotal - budgetSpent));
  const utilisedPct = budgetTotal > 0 ? Math.round((budgetSpent / budgetTotal) * 1000) / 10 : 0;
  const overBudgetProjects = portfolio.filter((row) => row.health === 'Over Budget').length;

  const alerts: FinanceCommandCentreSnapshot['alerts'] = [];
  if (facts.overdueApprovals > 0) {
    alerts.push({
      id: 'overdue',
      title: `${facts.overdueApprovals} Overdue Approval${facts.overdueApprovals === 1 ? '' : 's'}`,
      description: 'Payments past their due date and still awaiting action',
      action: 'Review now',
      href: '/finance/approvals/inbox',
      tone: 'red',
    });
  }
  if (overBudgetProjects > 0) {
    alerts.push({
      id: 'budget',
      title: `${overBudgetProjects} Project${overBudgetProjects === 1 ? '' : 's'} Over Budget`,
      description: 'Forecast cost is above the NGN contract value',
      action: 'View details',
      href: '/finance/reporting/management',
      tone: 'orange',
    });
  }
  if (facts.readyForTreasury > 0) {
    alerts.push({
      id: 'treasury',
      title: `${facts.readyForTreasury} Payment${facts.readyForTreasury === 1 ? '' : 's'} Ready for Treasury`,
      description: `${money(facts.readyForTreasuryValue)} approved and not yet paid`,
      action: 'Open treasury',
      href: '/finance/approvals/treasury',
      tone: 'amber',
    });
  }
  if (facts.exceptions > 0) {
    alerts.push({
      id: 'exceptions',
      title: `${facts.exceptions} Open Exception${facts.exceptions === 1 ? '' : 's'}`,
      description: 'Items still open on the finance exception register',
      action: 'View report',
      href: '/finance/audit/exceptions',
      tone: 'blue',
    });
  }

  const kpis: FinanceCommandCentreKpi[] = [
    { id: 'revenue', label: 'Total Revenue (YTD)', value: 0, unit: 'currency', deltaPct: null, increaseIsFavourable: true, subtitle: SAGE_PENDING, progress: null, valueKnown: false },
    { id: 'gross-profit', label: 'Gross Profit (YTD)', value: 0, unit: 'currency', deltaPct: null, increaseIsFavourable: true, subtitle: SAGE_PENDING, progress: null, valueKnown: false },
    { id: 'net-profit', label: 'Net Profit (YTD)', value: 0, unit: 'currency', deltaPct: null, increaseIsFavourable: true, subtitle: SAGE_PENDING, progress: null, valueKnown: false },
    {
      id: 'opex',
      label: 'Operating Expenses (YTD)',
      value: opexYtd,
      unit: 'currency',
      deltaPct: deltaPct(opexYtd, opexLy),
      increaseIsFavourable: false,
      subtitle: 'Paid expenses, retired advances and posted payroll',
      progress: null,
      valueKnown: true,
    },
    { id: 'cash', label: 'Cash & Bank Balance', value: 0, unit: 'currency', deltaPct: null, increaseIsFavourable: true, subtitle: SAGE_PENDING, progress: null, valueKnown: false },
    {
      id: 'budget',
      label: 'Total Budget (FY)',
      value: budgetTotal,
      unit: 'currency',
      deltaPct: null,
      increaseIsFavourable: true,
      subtitle: budgetTotal > 0 ? null : 'No NGN project contract values',
      progress: budgetTotal > 0 ? utilisedPct : null,
      valueKnown: true,
    },
    {
      id: 'commitments',
      label: 'Outstanding Commitments',
      value: roundMoney(facts.commitments),
      unit: 'currency',
      deltaPct: null,
      increaseIsFavourable: false,
      subtitle: 'Approved or in approval, not yet paid',
      progress: null,
      valueKnown: true,
    },
  ];

  return {
    generatedAt: facts.now,
    source: facts.connected
      ? 'Live from DLE Enterprise payments, project costs and posted payroll. Refreshes every 20 seconds.'
      : 'DLE Enterprise is offline. Figures will update when the database is reachable.',
    lastRefreshAt: facts.now,
    integrationStatus: facts.connected ? 'Connected' : 'Database offline',
    filters: {
      company: facts.company,
      businessUnit: 'All',
      fiscalYear: String(facts.fiscalYear),
      period: facts.periodLabel,
      currency: 'NGN',
      basis: 'Actual',
    },
    kpis,
    budget: {
      utilisedPct,
      spent: budgetSpent,
      available: budgetAvailable,
      total: budgetTotal,
      note: 'Utilisation is disbursed and open project payments against NGN contract values. Statement lines stay blank until Sage X3 balances are connected.',
      rows: [
        { name: 'Revenue', budget: null, actual: null, variance: null, percent: null },
        { name: 'COGS', budget: null, actual: null, variance: null, percent: null },
        { name: 'Gross Profit', budget: null, actual: null, variance: null, percent: null },
        { name: 'Operating Exp.', budget: null, actual: opexYtd, variance: null, percent: null },
        { name: 'Net Profit', budget: null, actual: null, variance: null, percent: null },
      ],
    },
    expenses,
    cashFlow: [
      { label: 'Cash Inflows', amount: null, tone: 'positive' },
      { label: 'Cash Outflows', amount: roundMoney(facts.paidYtd), tone: 'negative' },
      { label: 'Net Cash Flow', amount: null, tone: 'neutral' },
      { label: 'Opening Balance', amount: null, tone: 'neutral' },
      { label: 'Closing Balance', amount: null, tone: 'neutral' },
    ],
    projects: projects.slice(0, 12).map((row) => ({
      project: row.project,
      name: row.name,
      contractValue: row.contractValue,
      budget: row.budget,
      actualCost: row.actualCost,
      commitments: row.commitments,
      forecastCost: row.forecastCost,
      variance: row.variance,
      revenue: row.revenue,
      grossMargin: row.grossMargin,
      margin: row.margin,
      health: row.health,
    })),
    activities: facts.activities.slice(0, 8).map((row) => ({
      title: activityTitle(row.actionType, row.beneficiary),
      reference: compact(row.reference),
      at: row.at,
      type: classifyActivity(row.actionType),
    })),
    alerts,
    pendingApprovals: facts.pendingApprovals,
    overdueApprovals: facts.overdueApprovals,
    exceptions: facts.exceptions,
    badges: facts.badges,
  };
};

export const emptyCommandCentre = (now = new Date().toISOString()): FinanceCommandCentreSnapshot =>
  buildCommandCentreView({
    now,
    connected: false,
    company: 'Dorman Long Engineering',
    fiscalYear: new Date(now).getFullYear(),
    periodLabel: new Date(now).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' }),
    paidYtd: 0,
    opexYtd: 0,
    opexLy: 0,
    commitments: 0,
    readyForTreasury: 0,
    readyForTreasuryValue: 0,
    payroll: null,
    expenses: [],
    projects: [],
    activities: [],
    overdueApprovals: 0,
    pendingApprovals: 0,
    exceptions: 0,
    badges: emptyBadges(),
  });
