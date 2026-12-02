/**
 * Timesheet daily-report engine.
 * Approved actual is HR Approved, Payroll Ready, and Payroll Posted.
 * Booked includes every other stage except Returned. Night hours are a subset of REG + OVT.
 * Personnel is a distinct headcount. A missing budget or cost stays unavailable.
 */
export const stages = [
  'Draft',
  'Submitted',
  'Supervisor Approved',
  'Cost Control Approved',
  'PM Partially Approved',
  'PM Approved',
  'Consolidation',
  'HR Approved',
  'Payroll Ready',
  'Payroll Posted',
  'Returned',
] as const;

export type ReportStage = (typeof stages)[number];

const approved = new Set<string>(['HR Approved', 'Payroll Ready', 'Payroll Posted']);

export function isApprovedStage(status: string) {
  return approved.has(status);
}

export type Allocation = {
  id: string;
  person: string;
  employee?: string;
  project: string;
  trade: string;
  date: string;
  period: string;
  supervisor: string;
  location: string;
  workCenter?: string;
  wbs: string;
  status: string;
  reg: number;
  ovt: number;
  night: number;
  costKobo?: number | null;
  reference?: string;
  timesheetId?: string;
  source?: string;
  projectName?: string;
  manager?: string;
};

export type Plan = {
  project: string;
  name?: string;
  manager?: string;
  hours?: number | null;
  progress?: number | null;
  costKobo?: number | null;
  etcKobo?: number | null;
};

export type Totals = {
  pers: number;
  reg: number;
  ovt: number;
  mh: number;
  night: number;
  cost: number | null;
  missing: number;
};

export type Filters = {
  from?: string;
  to?: string;
  project?: string;
  trade?: string;
  supervisor?: string;
  location?: string;
  workCenter?: string;
  period?: string;
  status?: string;
  basis?: string;
  q?: string;
  includeReturned?: boolean;
};

export function selectRows(rows: Allocation[], f: Filters = {}, scope: string[] | null = null) {
  return rows.filter((row) =>
    (scope === null || scope.includes(row.project))
    && (!f.from || row.date >= f.from)
    && (!f.to || row.date <= f.to)
    && (!f.project || row.project === f.project)
    && (!f.trade || row.trade === f.trade)
    && (!f.supervisor || row.supervisor === f.supervisor)
    && (!f.location || row.location === f.location)
    && (!f.workCenter || (row.workCenter || 'Unclassified') === f.workCenter)
    && (!f.period || row.period === f.period)
    && (!f.status || row.status === f.status)
    && (f.basis !== 'approved' || approved.has(row.status))
    && (f.includeReturned || row.status !== 'Returned'),
  );
}

export function searchRows(rows: Allocation[], query?: string) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) =>
    [row.employee, row.person, row.project, row.projectName, row.manager, row.trade, row.supervisor, row.location, row.workCenter, row.wbs, row.status, row.reference, row.date, row.period]
      .some((value) => String(value || '').toLowerCase().includes(needle)),
  );
}

export function totals(rows: Allocation[]): Totals {
  const seen = new Set<string>();
  let reg = 0;
  let ovt = 0;
  let night = 0;
  let cost = 0;
  let missing = 0;
  for (const row of rows) {
    if (seen.has(row.id)) throw new Error(`Duplicate allocation ${row.id}`);
    seen.add(row.id);
    for (const key of ['reg', 'ovt', 'night'] as const) {
      if (!Number.isFinite(row[key]) || row[key] < 0) throw new Error('Invalid hours');
    }
    if (row.night > row.reg + row.ovt) throw new Error('Night hours must be classified within REG/OVT');
    reg += row.reg;
    ovt += row.ovt;
    night += row.night;
    if (Number.isSafeInteger(row.costKobo)) cost += row.costKobo as number;
    else missing += 1;
  }
  return {
    pers: new Set(rows.filter((row) => row.reg + row.ovt > 0).map((row) => row.person)).size,
    reg,
    ovt,
    mh: reg + ovt,
    night,
    cost: rows.length > 0 && missing === rows.length ? null : cost,
    missing,
  };
}

type GroupedRow = Allocation & { month?: string };

export function group(rows: GroupedRow[], key: keyof GroupedRow) {
  return [...new Set(rows.map((row) => row[key] ?? 'Unclassified'))].sort().map((name) => ({
    name: String(name),
    ...totals(rows.filter((row) => (row[key] ?? 'Unclassified') === name)),
  }));
}

export type MatrixCell = Totals;

export function matrix(rows: GroupedRow[], rowKey: keyof GroupedRow = 'trade', colKey: keyof GroupedRow = 'project') {
  const cols = group(rows, colKey).map((item) => item.name);
  return {
    cols,
    rows: group(rows, rowKey).map((trade) => ({
      name: trade.name,
      cells: cols.map((project) => totals(rows.filter((row) => (row[rowKey] ?? 'Unclassified') === trade.name && (row[colKey] ?? 'Unclassified') === project))),
      total: trade,
    })),
    total: cols.map((project) => totals(rows.filter((row) => (row[colKey] ?? 'Unclassified') === project))),
    grand: totals(rows),
  };
}

export function performance(rows: Allocation[], plans: Plan[] = []) {
  return group(rows, 'project').map((row) => {
    const plan = plans.find((item) => item.project === row.name);
    const budget = plan?.hours ?? null;
    const earned = budget != null && plan?.progress != null ? budget * plan.progress : null;
    return {
      ...row,
      budget,
      remaining: budget == null ? null : budget - row.mh,
      consumption: budget != null && budget > 0 ? row.mh / budget : null,
      earned,
      efficiency: earned != null && row.mh > 0 ? earned / row.mh : null,
      costBudget: plan?.costKobo ?? null,
      variance: plan?.costKobo != null && row.cost != null ? plan.costKobo - row.cost : null,
      forecast: plan?.etcKobo != null && row.cost != null ? row.cost + plan.etcKobo : null,
    };
  });
}

/** Available hours for people already in the scoped rows: personnel × working days × 8. */
export function availableHours(rows: Allocation[], from?: string, to?: string, holidays: string[] = []) {
  if (!from || !to || from > to) return null;
  const people = new Set(rows.filter((row) => row.reg + row.ovt > 0).map((row) => row.person)).size;
  if (!people) return null;
  const holidaySet = new Set(holidays.map((date) => date.slice(0, 10)));
  let days = 0;
  const cursor = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  while (cursor.getTime() <= end.getTime() && days < 400) {
    const iso = cursor.toISOString().slice(0, 10);
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6 && !holidaySet.has(iso)) days += 1;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  if (!days) return null;
  return people * days * 8;
}

export function distinctOptions(rows: Allocation[]) {
  const values = (key: keyof Allocation) =>
    [...new Set(rows.map((row) => String(row[key] ?? '')).filter(Boolean))].sort((left, right) => left.localeCompare(right));
  return {
    project: values('project'),
    trade: values('trade'),
    supervisor: values('supervisor'),
    location: values('location'),
    status: [...new Set([...stages.filter((stage) => stage !== 'Returned'), ...values('status')])],
    wbs: values('wbs'),
  };
}
