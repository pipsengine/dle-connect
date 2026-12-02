import type { TenderApproval, TenderAuditEvent, TenderAward, TenderOpportunity, TenderSubmission } from '@/lib/commercial/tender-types';
import { sectorOf } from '@/lib/commercial/tender-present';
import {
  awardedToDleOf,
  bidChoiceOf,
  commercialKindOf,
  externalDeadlineOf,
  internalDeadlineOf,
  isHistoricalRegister,
  registerStatusOf,
  type CommercialKind,
} from '@/lib/commercial/tender-workflow';

export const DASHBOARD_STAGES = [
  'Awaiting Proposal Review',
  'Awaiting GM Commercial Review',
  'Awaiting MD Decision',
  'Not Started',
  'In Progress',
  'Submitted',
  'Awarded to DLE',
  'Closed – No Bid',
  'Historical',
  'Expired',
  'Cancelled',
] as const;

export type DashboardStage = (typeof DASHBOARD_STAGES)[number];

export type DashboardTender = {
  id: string;
  opportunityId: string;
  title: string;
  client: string;
  sector: string;
  unit: string;
  type: CommercialKind;
  priority: string;
  received: string;
  internal: string;
  external: string;
  status: DashboardStage | string;
  ownerName: string;
  ownerEmployeeCode: string;
  createdBy: string;
  stageSince?: string;
  approvedAt?: string;
  submittedAt?: string;
  awardedAt?: string;
  outcome?: 'won' | 'lost';
  outcomeAt?: string;
  progress?: number;
  history: Array<{ at: string; status: string }>;
};

export type PeriodMode = 'Month' | 'Quarter' | 'YTD' | 'Custom';

const DAY = 86_400_000;

export const localDate = (value: Date) =>
  `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;

export const formatDashDate = (value?: string) => {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value).slice(0, 10) || '—';
  return parsed.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

export const parseInstant = (value?: string) => {
  if (!value) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T00:00:00`).getTime();
  return new Date(value).getTime();
};

export const periodBounds = (mode: PeriodMode, month: string, from: string, to: string, now = new Date()) => {
  const [year, monthNo] = month.split('-').map(Number);
  const start = mode === 'Custom'
    ? new Date(`${from}T00:00:00`)
    : new Date(year, mode === 'YTD' ? 0 : mode === 'Quarter' ? Math.floor((monthNo - 1) / 3) * 3 : monthNo - 1, 1);
  const end = mode === 'Custom'
    ? new Date(parseInstant(`${to}T00:00:00`) + DAY)
    : new Date(year, mode === 'YTD' ? 12 : mode === 'Quarter' ? Math.floor((monthNo - 1) / 3) * 3 + 3 : monthNo, 1);
  const cutoff = Math.min(end.getTime(), now.getTime());
  const label = mode === 'Month'
    ? start.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
    : `${formatDashDate(localDate(start))} – ${formatDashDate(localDate(new Date(end.getTime() - 1)))}`;
  return { start, end, cutoff, label, historical: end.getTime() <= now.getTime() };
};

/** Equivalent preceding period with identical length/mode. */
export const previousPeriodBounds = (mode: PeriodMode, month: string, from: string, to: string, now = new Date()) => {
  const current = periodBounds(mode, month, from, to, now);
  if (mode === 'Custom') {
    const span = current.end.getTime() - current.start.getTime();
    const end = new Date(current.start.getTime());
    const start = new Date(current.start.getTime() - span);
    return {
      start,
      end,
      cutoff: Math.min(end.getTime(), now.getTime()),
      label: `${formatDashDate(localDate(start))} – ${formatDashDate(localDate(new Date(end.getTime() - 1)))}`,
      historical: true,
      compareLabel: current.label,
    };
  }
  const [year, monthNo] = month.split('-').map(Number);
  if (mode === 'Month') {
    const prev = new Date(year, monthNo - 2, 1);
    const key = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
    const bounds = periodBounds('Month', key, from, to, now);
    return { ...bounds, compareLabel: bounds.label };
  }
  if (mode === 'Quarter') {
    const prev = new Date(year, monthNo - 4, 1);
    const key = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
    const bounds = periodBounds('Quarter', key, from, to, now);
    return { ...bounds, compareLabel: bounds.label };
  }
  const bounds = periodBounds('YTD', `${year - 1}-12`, from, to, now);
  return { ...bounds, compareLabel: bounds.label };
};

export const dashboardStatusOf = (
  row: TenderOpportunity,
  submittedIds: Set<string>,
): string => {
  if (awardedToDleOf(row) === 'Yes') return 'Awarded to DLE';
  if (bidChoiceOf(row) === 'No Bid') return 'Closed – No Bid';
  if (row.status === 'Cancelled' || row.clientStatus === 'Cancelled') return 'Cancelled';
  if (row.status === 'Withdrawn' || row.status === 'Expired') return 'Expired';
  const status = registerStatusOf(row);
  if (status === 'Awaiting GM Review') return 'Awaiting GM Commercial Review';
  if (status === 'Submitted' || submittedIds.has(row.id)) return 'Submitted';
  if (status === 'Closed') return 'Closed – No Bid';
  if (status === 'Historical') return 'Historical';
  return status;
};

/** Stage-position progress for the current period only (not a stored KPI). */
const progressForStatus = (status: string) => {
  const order = [
    'Awaiting Proposal Review',
    'Awaiting GM Commercial Review',
    'Awaiting MD Decision',
    'Not Started',
    'In Progress',
    'Submitted',
    'Awarded to DLE',
  ];
  const index = order.indexOf(status);
  if (index < 0) return undefined;
  return Math.round(((index + 1) / order.length) * 100);
};

const statusFromAction = (action: string, details = ''): string | null => {
  const text = `${action} ${details}`.toUpperCase();
  if (/OUTCOME|AWARD|AWARDED/.test(text) && /YES|WON|AWARD/.test(text)) return 'Awarded to DLE';
  if (/NO_BID|NO BID|GM_NO_BID/.test(text)) return 'Closed – No Bid';
  if (/SUBMITTED_TO_CLIENT|CLIENT_SUBMIT|SUBMISSION/.test(text) && !/SUBMITTED_FOR_REVIEW/.test(text)) return 'Submitted';
  if (/ACKNOWLEDG|PREPARATION|IN_PROGRESS/.test(text)) return 'In Progress';
  if (/MD_|FINAL_APPROVAL|BID_DECISION|BID\b/.test(text) && !/NO/.test(text)) return 'Not Started';
  if (/GM_BID|ASSIGNED|PROPOSAL_APPROVED|PROPOSAL_FORWARDED|GM COMMERCIAL/.test(text)) return 'Awaiting GM Commercial Review';
  if (/CREATED|SUBMITTED_FOR_REVIEW|PROPOSAL_RETURNED|ASSESSMENT_ROUTED/.test(text)) return 'Awaiting Proposal Review';
  if (/MD FINAL|AWAITING MD/.test(text)) return 'Awaiting MD Decision';
  return null;
};

export const buildDashboardHistory = (
  opportunityId: string,
  audit: TenderAuditEvent[],
  fallbackReceived: string,
  currentStatus: string,
) => {
  const events = audit
    .filter((item) => item.opportunityId === opportunityId)
    .slice()
    .sort((a, b) => parseInstant(a.createdAt) - parseInstant(b.createdAt));
  const history: Array<{ at: string; status: string }> = [];
  for (const event of events) {
    const status = statusFromAction(event.action, event.details);
    if (!status) continue;
    const last = history[history.length - 1];
    if (last?.status === status) continue;
    history.push({ at: event.createdAt, status });
  }
  if (!history.length && fallbackReceived) {
    history.push({ at: fallbackReceived, status: currentStatus });
  } else if (history.length && history[history.length - 1].status !== currentStatus) {
    history.push({ at: events[events.length - 1]?.createdAt || new Date().toISOString(), status: currentStatus });
  }
  return history;
};

export const mapDashboardTender = (
  row: TenderOpportunity,
  deps: {
    submittedIds: Set<string>;
    submissions: TenderSubmission[];
    awards: TenderAward[];
    approvals: TenderApproval[];
    audit: TenderAuditEvent[];
  },
): DashboardTender | null => {
  const received = (row.invitationDate || row.createdAt || '').slice(0, 10) || row.createdAt;
  if (!received && isHistoricalRegister(row)) return null;
  const status = dashboardStatusOf(row, deps.submittedIds);
  const submission = deps.submissions
    .filter((item) => item.opportunityId === row.id)
    .sort((a, b) => parseInstant(b.submittedAt) - parseInstant(a.submittedAt))[0];
  const award = deps.awards
    .filter((item) => item.opportunityId === row.id)
    .sort((a, b) => parseInstant(b.awardDate || b.createdAt) - parseInstant(a.awardDate || a.createdAt))[0];
  const mdApproval = deps.approvals
    .filter((item) => item.opportunityId === row.id && /MD/i.test(item.stage) && /BID|APPROVE/i.test(item.decision))
    .sort((a, b) => parseInstant(b.createdAt) - parseInstant(a.createdAt))[0];
  const gmApproval = deps.approvals
    .filter((item) => item.opportunityId === row.id && /GM/i.test(item.stage) && /BID|APPROVE/i.test(item.decision))
    .sort((a, b) => parseInstant(b.createdAt) - parseInstant(a.createdAt))[0];
  const history = buildDashboardHistory(row.id, deps.audit, received, status);
  const stageSince = history[history.length - 1]?.at || row.updatedAt || row.createdAt;
  const approvedAt = mdApproval?.createdAt || (bidChoiceOf(row) === 'Bid' ? (gmApproval?.createdAt || row.commercialReviewedAt) : '');
  const awardedYes = awardedToDleOf(row) === 'Yes';
  const awardedNo = awardedToDleOf(row) === 'No';
  return {
    id: row.referenceNo || row.id,
    opportunityId: row.id,
    title: row.title,
    client: row.clientName,
    sector: sectorOf(row) || row.category || '',
    unit: row.businessUnit || row.department || row.location || '',
    type: commercialKindOf(row),
    priority: row.priority || 'Medium',
    received,
    internal: internalDeadlineOf(row),
    external: externalDeadlineOf(row),
    status,
    ownerName: row.ownerName || '',
    ownerEmployeeCode: row.ownerEmployeeCode || '',
    createdBy: row.createdBy || '',
    stageSince,
    approvedAt: approvedAt || undefined,
    submittedAt: submission?.submittedAt || undefined,
    awardedAt: award?.awardDate || award?.createdAt || undefined,
    outcome: awardedYes ? 'won' : awardedNo ? 'lost' : undefined,
    outcomeAt: award?.awardDate || award?.createdAt || undefined,
    progress: progressForStatus(status),
    history,
  };
};

/** True when the timestamp falls inside [start, end). Does not cut off future calendar dates inside the period. */
export const inPeriodBounds = (value: string | undefined, start: Date, end: Date) => {
  const stamp = parseInstant(value);
  if (!Number.isFinite(stamp)) return false;
  return stamp >= start.getTime() && stamp < end.getTime();
};

/** Event-date helper: inside the period and not after the reporting "now" (for submissions/approvals/outcomes). */
export const withinPeriod = (value: string | undefined, start: Date, end: Date, now = new Date()) =>
  inPeriodBounds(value, start, end) && parseInstant(value) <= now.getTime();

export const statusAtCutoff = (row: DashboardTender, cutoff: number, historical: boolean) => {
  if (!historical) return row.status;
  const hit = row.history
    .filter((item) => parseInstant(item.at) <= cutoff)
    .sort((a, b) => parseInstant(b.at) - parseInstant(a.at))[0];
  return hit?.status || 'History unavailable';
};

export type PeriodSlice = {
  rows: Array<DashboardTender & { status: string; stageSince?: string }>;
  missingHistory: boolean;
  overdue: Array<DashboardTender & { status: string }>;
  deadlines: Array<{ r: DashboardTender; kind: string; due: string }>;
  submitted: DashboardTender[];
  decided: DashboardTender[];
  approved: Array<DashboardTender & { status: string }>;
  metrics: Array<[string, string]>;
  cards: Array<{ name: string; value: number; color: string }>;
};

export const buildPeriodSlice = (
  records: DashboardTender[],
  filters: Record<string, string>,
  bounds: { start: Date; end: Date; cutoff: number; historical: boolean },
  now = new Date(),
): PeriodSlice => {
  const base = records.filter((row) => Object.entries(filters).every(([key, value]) => {
    if (!value) return true;
    return String(row[key as keyof DashboardTender] || '') === value;
  }));
  const missingHistory = bounds.historical && base.some((row) => inPeriodBounds(row.received, bounds.start, bounds.end) && !row.history.length);
  const rows = base
    .filter((row) => inPeriodBounds(row.received, bounds.start, bounds.end))
    .map((row) => {
      const status = statusAtCutoff(row, bounds.cutoff, bounds.historical);
      const stageHit = row.history
        .filter((item) => parseInstant(item.at) <= bounds.cutoff)
        .sort((a, b) => parseInstant(b.at) - parseInstant(a.at))[0];
      return {
        ...row,
        status,
        stageSince: bounds.historical ? stageHit?.at : row.stageSince,
        progress: bounds.historical ? undefined : row.progress,
      };
    });
  const count = (status: string) => rows.filter((row) => row.status === status).length;
  const typeCount = (type: string) => rows.filter((row) => row.type === type).length;
  const closed = ['Submitted', 'Awarded to DLE', 'Closed – No Bid', 'Historical', 'Expired', 'Cancelled', 'History unavailable'];
  const active = rows.filter((row) => !closed.includes(row.status));
  const overdue = active.filter((row) => [row.internal, row.external].some((value) => value && parseInstant(value) < bounds.cutoff));
  const deadlines = active
    .flatMap((row) => [
      { r: row, kind: 'Internal', due: row.internal },
      { r: row, kind: 'External', due: row.external },
    ])
    .filter((item) => item.due && parseInstant(item.due) >= bounds.cutoff && parseInstant(item.due) < bounds.cutoff + 7 * DAY)
    .sort((a, b) => parseInstant(a.due) - parseInstant(b.due));
  const submitted = base.filter((row) => withinPeriod(row.submittedAt, bounds.start, bounds.end, now));
  const decided = base.filter((row) => withinPeriod(row.outcomeAt, bounds.start, bounds.end, now) && row.outcome);
  const approved = rows.filter((row) => row.approvedAt && parseInstant(row.approvedAt) <= bounds.cutoff);
  const turnaround = base.filter((row) => withinPeriod(row.approvedAt, bounds.start, bounds.end, now));
  const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : 'N/A');
  const metrics: Array<[string, string]> = [
    ['Bid Win Rate', pct(decided.filter((row) => row.outcome === 'won').length, decided.length)],
    ['On-Time Submission Rate', pct(submitted.filter((row) => row.external && parseInstant(row.submittedAt!) <= parseInstant(row.external)).length, submitted.length)],
    ['Average Approval Turnaround', turnaround.length
      ? `${(turnaround.reduce((sum, row) => sum + (parseInstant(row.approvedAt!) - parseInstant(row.received)) / DAY, 0) / turnaround.length).toFixed(1)} days`
      : 'N/A'],
    ['Opportunities Converted to Bid', pct(approved.length, rows.length)],
  ];
  const colors = ['#8955ef', '#f59e0b', '#ef4444', '#94a3b8', '#2563eb', '#06b6d4', '#16a34a', '#334155', '#64748b', '#a1a1aa'];
  const cards = [
    { name: 'Total Opportunities', value: rows.length, color: '#2563eb' },
    { name: 'Approved to Bid', value: approved.length, color: '#16a34a' },
    { name: 'ITT', value: typeCount('ITT'), color: '#2563eb' },
    { name: 'RFQ', value: typeCount('RFQ'), color: '#7c3aed' },
    { name: 'EOI', value: typeCount('EOI'), color: '#16a34a' },
    { name: 'Not Started', value: count('Not Started'), color: colors[3] },
    { name: 'In Progress', value: count('In Progress'), color: colors[4] },
    { name: 'Awaiting Proposal Review', value: count('Awaiting Proposal Review'), color: colors[0] },
    { name: 'Awaiting GM Commercial Review', value: count('Awaiting GM Commercial Review'), color: colors[1] },
    { name: 'Awaiting MD Decision', value: count('Awaiting MD Decision'), color: colors[2] },
    { name: 'Submitted', value: count('Submitted'), color: colors[5] },
    { name: 'Awarded to DLE', value: count('Awarded to DLE'), color: colors[6] },
    { name: 'Overdue Decision', value: overdue.length, color: '#ef4444' },
    { name: 'Due in Next 7 Days', value: new Set(deadlines.map((item) => item.r.opportunityId)).size, color: '#64748b' },
  ];
  return { rows, missingHistory, overdue, deadlines, submitted, decided, approved, metrics, cards };
};

export const compareDelta = (current: number, previous: number) => {
  const delta = current - previous;
  const pct = previous === 0 ? (current === 0 ? 0 : 100) : (delta / previous) * 100;
  return { delta, pct, tone: delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat' as const };
};

export const ageingBins = (rows: Array<{ status: string; stageSince?: string }>, status: string, cutoff: number) => {
  const group = rows.filter((row) => row.status === status);
  const bins = [0, 0, 0, 0];
  for (const row of group) {
    const age = row.stageSince ? (cutoff - parseInstant(row.stageSince)) / DAY : NaN;
    bins[!Number.isFinite(age) || age < 0 ? 3 : age <= 3 ? 0 : age <= 7 ? 1 : 2] += 1;
  }
  return { group, bins };
};
