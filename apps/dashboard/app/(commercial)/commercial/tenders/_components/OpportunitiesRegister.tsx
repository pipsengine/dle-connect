'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { canActAsGmCommercial } from '@/lib/access/commercial-access';
import {
  compareDelta,
  inPeriodBounds,
  mapDashboardTender,
  parseInstant,
  periodBounds,
  previousPeriodBounds,
  type DashboardTender,
  type PeriodMode,
} from '@/lib/commercial/tender-dashboard-analytics';
import type {
  TenderApproval,
  TenderAuditEvent,
  TenderAward,
  TenderDocument,
  TenderOpportunity,
  TenderSubmission,
} from '@/lib/commercial/tender-types';
import {
  awardedToDleOf,
  bidChoiceOf,
  clientStatusOf,
  commercialKindOf,
  commercialReviewOf,
  documentChecklistFor,
  externalDeadlineOf,
  internalDeadlineOf,
  isActiveResponse,
  mdDecisionOf,
  preparationOf,
  registerStatusOf,
} from '@/lib/commercial/tender-workflow';
import { formatWhen, tenderGet, tenderPost } from './tender-api';
import { CommercialOpportunityModal } from './CommercialOpportunityModal';
import { RowMenu } from './record-frame';
import './opportunities-dashboard.css';

/* ------------------------------------------------------------------ */
/* Types and constants                                                 */
/* ------------------------------------------------------------------ */

type Mode = PeriodMode | 'All Time';
type Rec = DashboardTender & { row: TenderOpportunity; reference: string; source: string };
type Filters = {
  q: string; client: string; sector: string; officer: string; status: string; priority: string; type: string; source: string;
  internalFrom: string; internalTo: string; externalFrom: string; externalTo: string;
};
type SortKey = 'received' | 'internal' | 'external';
type SelectKey = 'client' | 'sector' | 'officer' | 'status' | 'priority' | 'type' | 'source';

const DAY = 86_400_000;
const LAGOS = 'Africa/Lagos';
const MODES: Mode[] = ['Month', 'Quarter', 'YTD', 'Custom', 'All Time'];
const ALL = 'All Opportunities';

/** Display labels used identically by KPI cards, tabs, filters and table. */
const STAGES = [
  'Not Started',
  'In Progress',
  'Awaiting Proposal Review',
  'Awaiting GM Commercial Review',
  'Awaiting MD Decision',
  'Submitted',
  'Closed – No Bid',
  'Awarded',
  'Historical',
] as const;
const EXTRA_STATUSES = ['Closed', 'Cancelled', 'Expired'] as const;
const TERMINAL = new Set<string>(['Submitted', 'Closed – No Bid', 'Closed', 'Awarded', 'Historical', 'Cancelled', 'Expired']);

const EMPTY: Filters = {
  q: '', client: '', sector: '', officer: '', status: '', priority: '', type: '', source: '',
  internalFrom: '', internalTo: '', externalFrom: '', externalTo: '',
};

const SELECTS: Array<{ key: SelectKey; label: string; field: (r: Rec) => string }> = [
  { key: 'client', label: 'Clients', field: (r) => r.client },
  { key: 'sector', label: 'Sectors', field: (r) => r.sector },
  { key: 'officer', label: 'Officers', field: (r) => r.ownerName },
  { key: 'status', label: 'Statuses', field: (r) => r.status },
  { key: 'priority', label: 'Priorities', field: (r) => r.priority },
  { key: 'type', label: 'Types', field: (r) => r.type },
  { key: 'source', label: 'Sources', field: (r) => r.source },
];

const DATE_FILTERS: Array<{ key: 'internalFrom' | 'internalTo' | 'externalFrom' | 'externalTo'; label: string }> = [
  { key: 'internalFrom', label: 'Internal deadline from' },
  { key: 'internalTo', label: 'Internal deadline to' },
  { key: 'externalFrom', label: 'External deadline from' },
  { key: 'externalTo', label: 'External deadline to' },
];

/* ------------------------------------------------------------------ */
/* Lagos-aware date helpers                                            */
/* ------------------------------------------------------------------ */

const lagosParts = new Intl.DateTimeFormat('en-CA', { timeZone: LAGOS, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Calendar day (YYYY-MM-DD). Date-only values are kept as-is; instants are resolved in Lagos time. */
const ymd = (value?: string) => {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '' : lagosParts.format(parsed);
};
const dayNum = (day: string) => {
  if (!day) return NaN;
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const fmtDate = (value?: string) => {
  const day = ymd(value);
  if (!day) return '—';
  return new Date(dayNum(day)).toLocaleDateString('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
};

/** Received <= internal < external. Only evaluated when the dates exist; legacy values are flagged, never repaired. */
const chronologyOk = (r: Rec) => {
  const received = dayNum(ymd(r.received));
  const internal = dayNum(ymd(r.internal));
  const external = dayNum(ymd(r.external));
  if (Number.isFinite(internal) && Number.isFinite(external) && internal >= external) return false;
  if (Number.isFinite(received) && Number.isFinite(internal) && received > internal) return false;
  if (Number.isFinite(received) && Number.isFinite(external) && received > external) return false;
  return true;
};

/* ------------------------------------------------------------------ */
/* Status mapping                                                      */
/* ------------------------------------------------------------------ */

/**
 * Single source of truth for the status label shown in KPIs, tabs, filters and the table.
 * registerStatusOf 'Awaiting GM Review' is shown as 'Awaiting GM Commercial Review';
 * No Bid decisions show as 'Closed – No Bid'; awardedToDle = Yes shows as 'Awarded'.
 */
const statusLabelOf = (row: TenderOpportunity, submittedIds: Set<string>): string => {
  if (awardedToDleOf(row) === 'Yes') return 'Awarded';
  if (bidChoiceOf(row) === 'No Bid') return 'Closed – No Bid';
  if (row.status === 'Cancelled' || clientStatusOf(row) === 'Cancelled') return 'Cancelled';
  if (row.status === 'Withdrawn' || row.status === 'Expired') return 'Expired';
  const state = registerStatusOf(row);
  if (state === 'Awaiting GM Review') return 'Awaiting GM Commercial Review';
  if (state === 'Submitted' || submittedIds.has(row.id)) return 'Submitted';
  if (state === 'Closed') return 'Closed';
  return state;
};

/** Maps legacy ?tab= values onto the redesigned tab ids. */
const normaliseTab = (requested: string): { tab: string; type?: string } => {
  if (!requested) return { tab: ALL };
  if (requested === 'ITT' || requested === 'RFQ' || requested === 'EOI') return { tab: ALL, type: requested };
  if (requested === 'Awaiting GM Review') return { tab: 'Awaiting GM Commercial Review' };
  if (requested === 'Awarded to DLE') return { tab: 'Awarded' };
  if (requested === 'Closed') return { tab: 'Closed – No Bid' };
  if (requested === 'Approved to Bid') return { tab: 'Approved to Bid' };
  const known = [ALL, 'Overdue', 'Approved to Bid', ...STAGES, ...EXTRA_STATUSES] as string[];
  return { tab: known.includes(requested) ? requested : ALL };
};

const statusTone = (status: string) => {
  if (status.includes('GM')) return 'amber';
  if (status.includes('MD')) return 'red';
  if (status === 'Submitted') return 'cyan';
  if (status === 'Awarded') return 'green';
  if (status.startsWith('Closed') || status === 'Cancelled' || status === 'Expired') return 'slate';
  if (status === 'In Progress') return 'blue';
  if (status === 'Not Started') return 'slate';
  return 'purple';
};
const kindTone = (kind: string) => (kind === 'ITT' ? 'blue' : kind === 'RFQ' ? 'purple' : 'green');
const priorityTone = (value: string) => (value === 'High' ? 'red' : value === 'Low' ? 'green' : 'amber');

/* ------------------------------------------------------------------ */
/* Component                                                           */
/* ------------------------------------------------------------------ */

export function OpportunitiesRegister() {
  const searchParams = useSearchParams();
  const now = useMemo(() => new Date(), []);
  const nowMs = now.getTime();
  const today = lagosParts.format(now);

  const initialTab = normaliseTab(searchParams.get('tab') || '');
  const initialFilters: Filters = { ...EMPTY, q: searchParams.get('q') || '', type: initialTab.type || '' };

  const [rows, setRows] = useState<TenderOpportunity[]>([]);
  const [submissions, setSubmissions] = useState<TenderSubmission[]>([]);
  const [awards, setAwards] = useState<TenderAward[]>([]);
  const [approvals, setApprovals] = useState<TenderApproval[]>([]);
  const [audit, setAudit] = useState<TenderAuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [mode, setMode] = useState<Mode>('YTD');
  const [month, setMonth] = useState(today.slice(0, 7));
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [draft, setDraft] = useState<Filters>(initialFilters);
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [tab, setTab] = useState(initialTab.tab);
  const [expanded, setExpanded] = useState(true);
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: 'received', asc: false });
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const [selected, setSelected] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  const tableRef = useRef<HTMLElement | null>(null);

  const [authed, setAuthed] = useState(false);
  const [gm, setGm] = useState(false);
  const [menuId, setMenuId] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<TenderOpportunity | null>(null);
  const [detail, setDetail] = useState<TenderOpportunity | null>(null);
  const [documents, setDocuments] = useState<TenderDocument[]>([]);
  const [history, setHistory] = useState<TenderAuditEvent[]>([]);
  const [reviewNote, setReviewNote] = useState('');
  const [busy, setBusy] = useState(false);

  /* ----- data ----- */

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [opportunities, subs, awd, apr, aud] = await Promise.all([
        tenderGet<TenderOpportunity[]>('opportunities'),
        tenderGet<TenderSubmission[]>('submissions').catch(() => [] as TenderSubmission[]),
        tenderGet<TenderAward[]>('awards').catch(() => [] as TenderAward[]),
        tenderGet<TenderApproval[]>('approvals').catch(() => [] as TenderApproval[]),
        tenderGet<TenderAuditEvent[]>('audit').catch(() => [] as TenderAuditEvent[]),
      ]);
      setRows(opportunities);
      setSubmissions(subs);
      setAwards(awd);
      setApprovals(apr);
      setAudit(aud);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to read commercial opportunities.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' })
      .then((response) => (response.ok ? response.json() : null))
      .then((json) => {
        if (!active) return;
        setAuthed(Boolean(json?.data));
        setGm(canActAsGmCommercial({
          roles: Array.isArray(json?.data?.roles) ? json.data.roles : [],
          employeeCode: json?.data?.employeeCode,
          username: json?.data?.username,
          isGlobalAdmin: Boolean(json?.data?.isGlobalAdmin),
          sub: json?.data?.sub,
        }));
      })
      .catch(() => { if (active) { setAuthed(false); setGm(false); } });
    return () => { active = false; };
  }, []);

  /** Authenticated commercial users may view/export; the API enforces create/edit rights per action. */
  const canEdit = authed;
  const canCreate = gm || canEdit;
  const canExport = authed;

  useEffect(() => {
    const requested = normaliseTab(searchParams.get('tab') || '');
    setTab(requested.tab);
    if (requested.type) {
      setDraft((current) => ({ ...current, type: requested.type! }));
      setFilters((current) => ({ ...current, type: requested.type! }));
    }
    const query = searchParams.get('q') || '';
    if (query) {
      setDraft((current) => ({ ...current, q: query }));
      setFilters((current) => ({ ...current, q: query }));
    }
    if (searchParams.get('compose') === '1') {
      setEditing(null);
      setModalOpen(true);
    }
    const openId = searchParams.get('id') || '';
    if (openId) {
      tenderGet<{ opportunity: TenderOpportunity; documents: TenderDocument[]; audit: TenderAuditEvent[] }>('opportunity', { id: openId })
        .then((pack) => {
          setDetail(pack.opportunity);
          setDocuments(pack.documents || []);
          setHistory(pack.audit || []);
        })
        .catch(() => undefined);
    }
  }, [searchParams]);

  /* ----- records ----- */

  const records = useMemo<Rec[]>(() => {
    const view = searchParams.get('view');
    const scoped = view === 'active' ? rows.filter(isActiveResponse)
      : view === 'awarded' ? rows.filter((row) => awardedToDleOf(row) === 'Yes')
        : rows;
    const submittedIds = new Set(submissions.map((item) => item.opportunityId));
    const deps = { submittedIds, submissions, awards, approvals, audit };
    const out: Rec[] = [];
    for (const row of scoped) {
      const mapped = mapDashboardTender(row, deps);
      if (!mapped) continue;
      out.push({ ...mapped, status: statusLabelOf(row, submittedIds), row, reference: row.referenceNo || row.id, source: row.source || '' });
    }
    return out;
  }, [rows, submissions, awards, approvals, audit, searchParams]);

  /* ----- period ----- */

  const effective = useMemo(() => {
    const start = from || today;
    const end = to || start;
    return end < start ? { from: end, to: start } : { from: start, to: end };
  }, [from, to, today]);

  const bounds = useMemo(() => {
    if (mode === 'All Time') {
      return { start: new Date(1970, 0, 1), end: new Date(9999, 0, 1), cutoff: nowMs, label: 'All time', historical: false };
    }
    return periodBounds(mode, month, effective.from, effective.to, now);
  }, [mode, month, effective, now, nowMs]);

  const prior = useMemo(
    () => (mode === 'All Time' ? null : previousPeriodBounds(mode, month, effective.from, effective.to, now)),
    [mode, month, effective, now],
  );

  /* ----- filtering ----- */

  const matchesFilters = (r: Rec, f: Filters) => {
    if (f.q && ![r.reference, r.title, r.client, r.row.enquiryRef || '', r.ownerName].join(' ').toLowerCase().includes(f.q.toLowerCase())) return false;
    for (const { key, field } of SELECTS) {
      if (f[key] && field(r) !== f[key]) return false;
    }
    const internal = ymd(r.internal);
    const external = ymd(r.external);
    if (f.internalFrom && (!internal || internal < f.internalFrom)) return false;
    if (f.internalTo && (!internal || internal > f.internalTo)) return false;
    if (f.externalFrom && (!external || external < f.externalFrom)) return false;
    if (f.externalTo && (!external || external > f.externalTo)) return false;
    return true;
  };

  const cohortFor = (b: { start: Date; end: Date }) =>
    records.filter((r) => inPeriodBounds(r.received, b.start, b.end) && matchesFilters(r, filters));

  const filtered = useMemo(
    () => cohortFor(bounds),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [records, bounds, filters],
  );
  const priorFiltered = useMemo(
    () => (prior ? cohortFor(prior) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [records, prior, filters],
  );

  const isOverdue = (r: Rec) => {
    if (TERMINAL.has(r.status)) return false;
    return [r.internal, r.external].some((value) => {
      const day = ymd(value);
      return Boolean(day) && day < today;
    });
  };

  const cards = useMemo(() => {
    const count = (list: Rec[], status: string) => list.filter((r) => r.status === status).length;
    const defs: Array<{ key: string; label: string; color: string; invert?: boolean; value: (list: Rec[]) => number }> = [
      { key: 'total', label: 'Total Opportunities', color: 'blue', value: (l) => l.length },
      { key: 'approved', label: 'Approved to Bid', color: 'green', value: (l) => l.filter((r) => r.approvedAt && parseInstant(r.approvedAt) <= nowMs).length },
      { key: 'itt', label: 'ITT', color: 'blue', value: (l) => l.filter((r) => r.type === 'ITT').length },
      { key: 'rfq', label: 'RFQ', color: 'green', value: (l) => l.filter((r) => r.type === 'RFQ').length },
      { key: 'eoi', label: 'EOI', color: 'purple', value: (l) => l.filter((r) => r.type === 'EOI').length },
      { key: 'apr', label: 'Awaiting Proposal Review', color: 'purple', value: (l) => count(l, 'Awaiting Proposal Review') },
      { key: 'gm', label: 'Awaiting GM Commercial Review', color: 'amber', value: (l) => count(l, 'Awaiting GM Commercial Review') },
      { key: 'md', label: 'Awaiting MD Decision', color: 'red', value: (l) => count(l, 'Awaiting MD Decision') },
      { key: 'overdue', label: 'Overdue', color: 'red', invert: true, value: (l) => l.filter(isOverdue).length },
      { key: 'submitted', label: 'Submitted', color: 'cyan', value: (l) => count(l, 'Submitted') },
    ];
    return defs.map((def) => {
      const value = def.value(filtered);
      const delta = prior ? compareDelta(value, def.value(priorFiltered)) : null;
      return { ...def, current: value, delta };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, priorFiltered, prior, today, nowMs]);

  const countStatus = (status: string) => filtered.filter((r) => r.status === status).length;
  const overdueCount = useMemo(
    () => filtered.filter(isOverdue).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filtered, today],
  );

  const tabs = useMemo(() => {
    const extras = EXTRA_STATUSES.filter((status) => filtered.some((r) => r.status === status));
    return [ALL, ...STAGES, ...extras, 'Overdue'] as string[];
  }, [filtered]);

  const approvedCount = useMemo(
    () => filtered.filter((r) => r.approvedAt && parseInstant(r.approvedAt) <= nowMs).length,
    [filtered, nowMs],
  );
  const tabCount = (id: string) => (
    id === ALL ? filtered.length
      : id === 'Overdue' ? overdueCount
        : id === 'Approved to Bid' ? approvedCount
          : countStatus(id)
  );

  const sorted = useMemo(() => {
    const list = filtered.filter((r) => {
      if (tab === ALL) return true;
      if (tab === 'Overdue') return isOverdue(r);
      if (tab === 'Approved to Bid') return Boolean(r.approvedAt && parseInstant(r.approvedAt) <= nowMs);
      return r.status === tab;
    });
    const valueOf = (r: Rec) => {
      const stamp = dayNum(ymd(sort.key === 'received' ? r.received : sort.key === 'internal' ? r.internal : r.external));
      return Number.isFinite(stamp) ? stamp : 0;
    };
    return list.slice().sort((a, b) => (valueOf(a) - valueOf(b)) * (sort.asc ? 1 : -1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, tab, sort, today, nowMs]);

  const pages = Math.max(1, Math.ceil(sorted.length / size));
  const safePage = Math.min(page, pages);
  const visible = sorted.slice((safePage - 1) * size, safePage * size);

  const options = useMemo(() => {
    const bag = {} as Record<SelectKey, string[]>;
    for (const { key, field } of SELECTS) {
      const values = new Set(records.map(field).filter(Boolean));
      if (key === 'status') STAGES.forEach((stage) => values.add(stage));
      bag[key] = Array.from(values).sort();
    }
    return bag;
  }, [records]);

  const clients = useMemo(
    () => Array.from(new Set(rows.map((row) => row.clientName).filter(Boolean))).sort(),
    [rows],
  );

  useEffect(() => { setPage(1); }, [mode, month, from, to, filters, tab, size, sort]);

  /* ----- actions ----- */

  const applyFilters = () => { setFilters({ ...draft }); setSelected([]); };
  const clearFilters = () => { setDraft(EMPTY); setFilters(EMPTY); setSelected([]); };
  const setField = (key: keyof Filters, value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const toggle = (id: string) => setSelected((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));
  const allOnPage = visible.length > 0 && visible.every((r) => selected.includes(r.opportunityId));

  const openCard = (key: string, label: string) => {
    if (key === 'total') {
      setTab(ALL);
      setDraft((current) => ({ ...current, type: '', status: '' }));
      setFilters((current) => ({ ...current, type: '', status: '' }));
    } else if (key === 'itt' || key === 'rfq' || key === 'eoi') {
      const type = label as 'ITT' | 'RFQ' | 'EOI';
      setTab(ALL);
      setDraft((current) => ({ ...current, type, status: '' }));
      setFilters((current) => ({ ...current, type, status: '' }));
    } else if (key === 'overdue') {
      setTab('Overdue');
    } else if (key === 'approved') {
      setTab(ALL);
      setDraft((current) => ({ ...current, status: '' }));
      setFilters((current) => ({ ...current, status: '' }));
      // Approved-to-bid is not a workflow tab; filter the table to approved rows via temporary status search is awkward —
      // use a dedicated tab-like filter by setting search empty and status empty, then rely on approvedAt in sorted override below.
      setTab('Approved to Bid');
    } else {
      setTab(label);
      setDraft((current) => ({ ...current, type: '' }));
      setFilters((current) => ({ ...current, type: '' }));
    }
    setSelected([]);
    setPage(1);
    requestAnimationFrame(() => tableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const openDetail = async (row: TenderOpportunity) => {
    setDetail(row);
    setReviewNote('');
    setMenuId('');
    try {
      const pack = await tenderGet<{ documents: TenderDocument[]; audit: TenderAuditEvent[] }>('opportunity', { id: row.id });
      setDocuments(pack.documents || []);
      setHistory(pack.audit || []);
    } catch {
      setDocuments([]);
      setHistory([]);
    }
  };

  const review = async (row: TenderOpportunity, decision: 'forward' | 'return') => {
    if (decision === 'return' && !reviewNote.trim()) {
      setError('A comment is required to return this opportunity for correction.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await tenderPost({ action: 'gm-review', id: row.id, decision, comments: reviewNote });
      setNotice(decision === 'forward' ? `${row.referenceNo} forwarded to the MD.` : `${row.referenceNo} returned for correction.`);
      setDetail(null);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The review was not saved.');
    } finally {
      setBusy(false);
    }
  };

  const daysToExternal = (r: Rec) => {
    const due = dayNum(ymd(r.external));
    return Number.isFinite(due) ? Math.round((due - dayNum(today)) / DAY) : null;
  };
  const ageDays = (r: Rec) => {
    const since = parseInstant(r.stageSince);
    if (!Number.isFinite(since)) return null;
    const days = Math.floor((nowMs - since) / DAY);
    return days >= 0 ? days : null;
  };
  const countdownLabel = (r: Rec) => {
    if (TERMINAL.has(r.status)) return 'Closed';
    const days = daysToExternal(r);
    if (days == null) return '—';
    if (days < 0) return `Overdue (${Math.abs(days)}d)`;
    return days === 0 ? 'Due today' : `${days} days`;
  };

  const exportExcel = async (onlySelected: boolean) => {
    if (!canExport) return;
    setExporting(true);
    setError('');
    try {
      const data = onlySelected ? sorted.filter((r) => selected.includes(r.opportunityId)) : sorted;
      const opportunities = data.map((r) => ({
        'Reference No.': r.reference,
        Client: r.client,
        'Project Title': r.title,
        Type: r.type,
        Sector: r.sector,
        'Date Received': ymd(r.received),
        'Internal Deadline': ymd(r.internal),
        'External Deadline': ymd(r.external),
        Priority: r.priority,
        'Assigned Officer': r.ownerName || 'Unassigned',
        Status: r.status,
        'Approved At': r.approvedAt ? ymd(r.approvedAt) : '',
        'Ageing (days)': ageDays(r) ?? '',
        'Time to External Deadline': countdownLabel(r),
        'Date Validation': chronologyOk(r) ? 'Valid' : 'Invalid date chronology',
      }));
      const sheets: Array<{ name: string; rows: Array<Record<string, string | number>> }> = [
        { name: 'Opportunities', rows: opportunities },
        {
          name: 'Report scope',
          rows: [
            { Item: 'Period', Value: bounds.label },
            { Item: 'Scope', Value: onlySelected ? 'Selected rows' : 'Current filters and tab' },
            { Item: 'Tab', Value: tab },
            { Item: 'Basis', Value: 'Received-date cohort, current workflow status' },
            { Item: 'Records', Value: data.length },
          ],
        },
      ];
      if (!onlySelected) {
        sheets.push({
          name: 'KPI Summary',
          rows: cards.map((card) => ({
            Period: bounds.label,
            Metric: card.label,
            Value: card.current,
            'Previous Period': prior ? prior.label : '',
            'Previous Value': card.delta ? card.current - card.delta.delta : '',
            Delta: card.delta ? card.delta.delta : '',
            'Delta %': card.delta ? Number(card.delta.pct.toFixed(1)) : '',
          })),
        });
      }
      const payload = await tenderPost<{ fileName: string; contentBase64: string; contentType: string }>({
        action: 'dashboard-export',
        fileName: `DLE-Opportunities-${mode === 'All Time' ? 'all-time' : month}-${onlySelected ? 'selected' : 'register'}.xlsx`,
        sheets,
      });
      const bytes = Uint8Array.from(atob(payload.contentBase64), (char) => char.charCodeAt(0));
      const blob = new Blob([bytes], { type: payload.contentType });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.download = payload.fileName;
      anchor.click();
      URL.revokeObjectURL(href);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to export the opportunities.');
    } finally {
      setExporting(false);
    }
  };

  /* ----- render ----- */

  const period = bounds.label;

  return (
    <>
      <main className="co">
        <section className="co-panel co-head">
          <div>
            <h1>▣ Commercial Opportunities</h1>
            <p>Manage Invitations to Tender (ITT), Requests for Quotation (RFQ) and Expressions of Interest (EOI).</p>
          </div>
          <div className="co-actions">
            <Link href="/commercial/tenders/reports" className="co-btn">View Reports</Link>
            {canCreate ? (
              <button type="button" className="primary" onClick={() => { setEditing(null); setModalOpen(true); }}>＋ New Opportunity</button>
            ) : null}
          </div>
          <div className="co-period">
            <strong>Period:</strong>
            <input
              aria-label="Reporting month"
              type="month"
              value={month}
              disabled={mode === 'Custom' || mode === 'All Time'}
              onChange={(event) => { if (event.target.value) setMonth(event.target.value); }}
            />
            {MODES.map((item) => (
              <button key={item} type="button" className={mode === item ? 'primary' : ''} onClick={() => { setMode(item); setSelected([]); }}>{item}</button>
            ))}
            {mode === 'Custom' ? (
              <>
                <input aria-label="Period start" type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
                <input aria-label="Period end" type="date" value={to} onChange={(event) => setTo(event.target.value)} />
              </>
            ) : null}
            {canExport ? (
              <button type="button" className="export" disabled={exporting || loading} onClick={() => void exportExcel(false)}>▤ Export to Excel</button>
            ) : null}
          </div>
          <small>
            {period} · Received-date cohort (includes Proposal Register) · Current workflow status
            {prior ? <> · Compared with {prior.label}</> : null}
            {' '}· {records.length} authorized records loaded
          </small>
        </section>

        {error ? <p role="alert" className="co-alert error">{error}</p> : null}
        {notice ? <p role="status" className="co-alert ok">{notice}</p> : null}

        <div className="co-kpis">
          {cards.map((card) => {
            const delta = card.delta;
            const sign = delta && delta.delta > 0 ? '+' : '';
            const tone = !delta || delta.tone === 'flat' ? 'flat' : (delta.tone === 'up') !== Boolean(card.invert) ? 'up' : 'down';
            const selected = tab === card.label
              || (card.key === 'total' && tab === ALL)
              || (card.key === 'overdue' && tab === 'Overdue')
              || (card.key === 'approved' && tab === 'Approved to Bid')
              || ((card.key === 'itt' || card.key === 'rfq' || card.key === 'eoi') && filters.type === card.label && tab === ALL);
            return (
              <button
                key={card.key}
                type="button"
                className={`co-kpi ${card.color}${selected ? ' co-kpi-active' : ''}`}
                onClick={() => openCard(card.key, card.label)}
                aria-pressed={selected}
                title={`Show ${card.label} details`}
              >
                <strong>{loading ? '—' : card.current}</strong>
                <b>{card.label}</b>
                <small>{period}</small>
                {delta && !loading ? (
                  <small className={`co-delta ${tone}`}>{`${sign}${delta.delta} (${sign}${delta.pct.toFixed(1)}%) vs ${prior?.label}`}</small>
                ) : null}
              </button>
            );
          })}
        </div>

        <nav className="co-panel co-tabs" aria-label="Workflow filters">
          {[...tabs, ...(tab === 'Approved to Bid' ? ['Approved to Bid'] : [])].filter((id, index, all) => all.indexOf(id) === index).map((id) => (
            <button key={id} type="button" className={tab === id ? 'primary' : ''} onClick={() => { setTab(id); setSelected([]); }}>
              {id} ({tabCount(id)})
            </button>
          ))}
        </nav>

        <section className="co-panel">
          <button type="button" className="co-filter-title" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
            ⚲ Filters <span>{expanded ? '⌃' : '⌄'}</span>
          </button>
          {expanded ? (
            <div className="co-filters">
              <label>
                Search
                <input
                  placeholder="Search by title, client, reference no..."
                  value={draft.q}
                  onChange={(event) => setField('q', event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter') applyFilters(); }}
                />
              </label>
              {SELECTS.map(({ key, label }) => (
                <label key={key}>
                  {label}
                  <select value={draft[key]} onChange={(event) => setField(key, event.target.value)}>
                    <option value="">All {label}</option>
                    {options[key].map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
              ))}
              {DATE_FILTERS.map(({ key, label }) => (
                <label key={key}>
                  {label}
                  <input type="date" value={draft[key]} onChange={(event) => setField(key, event.target.value)} />
                </label>
              ))}
              <div className="co-actions">
                <button type="button" onClick={clearFilters}>Clear Filters</button>
                <button type="button" className="primary" onClick={applyFilters}>Apply Filters</button>
              </div>
            </div>
          ) : null}
        </section>

        <section className="co-panel" ref={tableRef}>
          <div className="co-toolbar">
            <span>{selected.length} selected</span>
            {canExport ? (
              <button type="button" disabled={!selected.length || exporting} onClick={() => void exportExcel(true)}>Export selected</button>
            ) : null}
            <label className="co-size">
              Show
              <select value={size} onChange={(event) => setSize(Number(event.target.value))}>
                {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n} per page</option>)}
              </select>
            </label>
          </div>
          <div className="co-scroll">
            <table>
              <thead>
                <tr>
                  <th>
                    <input
                      aria-label="Select page"
                      type="checkbox"
                      checked={allOnPage}
                      onChange={(event) => setSelected((current) => (event.target.checked
                        ? Array.from(new Set([...current, ...visible.map((r) => r.opportunityId)]))
                        : current.filter((id) => !visible.some((r) => r.opportunityId === id))))}
                    />
                  </th>
                  {['#', 'Reference No.', 'Client', 'Project Title', 'Type', 'Sector'].map((title) => <th key={title}>{title}</th>)}
                  {(['received', 'internal', 'external'] as const).map((key) => (
                    <th key={key}>
                      <button type="button" onClick={() => setSort({ key, asc: sort.key === key ? !sort.asc : true })}>
                        {key === 'received' ? 'Date Received' : key === 'internal' ? 'Internal Deadline' : 'External Deadline'} {sort.key === key ? (sort.asc ? '↑' : '↓') : '↕'}
                      </button>
                    </th>
                  ))}
                  {['Priority', 'Assigned Officer', 'Status', 'Ageing', 'Time to External Deadline', 'Actions'].map((title) => <th key={title}>{title}</th>)}
                </tr>
              </thead>
              <tbody>
                {visible.map((r, index) => {
                  const days = daysToExternal(r);
                  const age = ageDays(r);
                  const ext = countdownLabel(r);
                  const extTone = TERMINAL.has(r.status) ? 'slate' : days != null && days < 0 ? 'red' : days != null && days <= 1 ? 'amber' : 'green';
                  const internalLate = !TERMINAL.has(r.status) && ymd(r.internal) !== '' && ymd(r.internal) < today && !(days != null && days < 0);
                  return (
                    <tr key={r.opportunityId}>
                      <td>
                        <input aria-label={`Select ${r.reference}`} type="checkbox" checked={selected.includes(r.opportunityId)} onChange={() => toggle(r.opportunityId)} />
                      </td>
                      <td>{(safePage - 1) * size + index + 1}</td>
                      <td><button type="button" className="co-link" onClick={() => void openDetail(r.row)}>{r.reference}</button></td>
                      <td><b>{r.client || '—'}</b></td>
                      <td>{r.title}</td>
                      <td><span className={`co-badge ${kindTone(r.type)}`}>{r.type}</span></td>
                      <td>{r.sector || '—'}</td>
                      <td>{fmtDate(r.received)}</td>
                      <td>{fmtDate(r.internal)}</td>
                      <td>{fmtDate(r.external)}</td>
                      <td><span className={`co-badge ${priorityTone(r.priority)}`}>{r.priority || '—'}</span></td>
                      <td>{r.ownerName || 'Unassigned'}</td>
                      <td><span className={`co-badge ${statusTone(r.status)}`}>{r.status}</span></td>
                      <td>{age != null ? `${age} days` : '—'}</td>
                      <td>
                        <span className={`co-badge ${extTone}`}>{ext}</span>
                        {internalLate ? <div><small>Internal deadline passed</small></div> : null}
                        {!chronologyOk(r) ? <div><span className="co-badge red" title="Dates must satisfy received ≤ internal < external">Invalid dates</span></div> : null}
                      </td>
                      <td>
                        <div className="co-row-actions">
                          <button type="button" aria-label={`View ${r.reference}`} onClick={() => void openDetail(r.row)}>View</button>
                          <RowMenu open={menuId === r.opportunityId} disabled={busy} label={`Actions for ${r.reference}`} onToggle={() => setMenuId(menuId === r.opportunityId ? '' : r.opportunityId)}>
                            <MenuButton label="View Details" onClick={() => void openDetail(r.row)} />
                            <MenuButton label="Edit" onClick={() => { setEditing(r.row); setModalOpen(true); setMenuId(''); }} />
                            <Link href={`/commercial/tenders/approvals?id=${r.opportunityId}`} className="block px-3 py-2 hover:bg-slate-50" onClick={() => setMenuId('')}>Open Approval</Link>
                            <MenuButton label="View Documents" onClick={() => void openDetail(r.row)} />
                            <MenuButton label="View History" onClick={() => void openDetail(r.row)} />
                            {r.row.ownerName && !r.row.acknowledgedAt ? (
                              <MenuButton
                                label="Acknowledge assignment"
                                onClick={() => {
                                  setMenuId('');
                                  void tenderPost({ action: 'acknowledge', id: r.opportunityId })
                                    .then(() => load())
                                    .catch((reason) => setError(reason instanceof Error ? reason.message : 'The acknowledgement was not saved.'));
                                }}
                              />
                            ) : null}
                          </RowMenu>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {!visible.length ? (
                  <tr>
                    <td colSpan={16} className="co-empty">
                      {loading ? 'Loading opportunities…' : 'No opportunities match the selected period and filters.'}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <footer className="co-toolbar">
            <span>
              Showing {sorted.length ? (safePage - 1) * size + 1 : 0}–{Math.min(safePage * size, sorted.length)} of {sorted.length} opportunities ({records.length} total)
            </span>
            <div className="co-size">
              <button type="button" aria-label="Previous page" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>‹</button>
              Page {safePage} of {pages}
              <button type="button" aria-label="Next page" disabled={safePage >= pages} onClick={() => setPage(safePage + 1)}>›</button>
            </div>
          </footer>
        </section>
      </main>

      <CommercialOpportunityModal
        open={modalOpen}
        initial={editing}
        clients={clients}
        onClose={() => setModalOpen(false)}
        onSaved={(message) => { setModalOpen(false); setNotice(message); void load(); }}
      />

      {detail ? (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40">
          <button type="button" className="h-full flex-1" aria-label="Close details" onClick={() => setDetail(null)} />
          <aside className="h-full w-full max-w-xl overflow-y-auto bg-white p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[12px] font-semibold text-blue-700">{detail.referenceNo}</p>
                <h2 className="text-[18px] font-black text-slate-950">{detail.title}</h2>
                <p className="text-[12px] text-slate-500">{detail.clientName}</p>
              </div>
              <button type="button" onClick={() => setDetail(null)} className="rounded-lg border border-slate-200 p-2" aria-label="Close"><X className="h-4 w-4" /></button>
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-3 text-[12px]">
              <Fact label="Opportunity type" value={commercialKindOf(detail)} />
              <Fact label="Status" value={statusLabelOf(detail, new Set(submissions.map((item) => item.opportunityId)))} />
              <Fact label="Commercial review" value={commercialReviewOf(detail)} />
              <Fact label="MD decision" value={mdDecisionOf(detail)} />
              <Fact label="Preparation" value={preparationOf(detail)} />
              <Fact label="Client status" value={clientStatusOf(detail)} />
              <Fact label="Awarded to DLE" value={awardedToDleOf(detail)} />
              <Fact label="Internal deadline" value={formatWhen(internalDeadlineOf(detail))} />
              <Fact label="External deadline" value={formatWhen(externalDeadlineOf(detail))} />
            </dl>
            <p className="mt-4 text-[13px] leading-6 text-slate-700">{detail.description || 'No description recorded.'}</p>
            {commercialReviewOf(detail) === 'Returned for Correction' && detail.commercialReviewNote ? (
              <p className="mt-3 rounded-lg bg-orange-50 px-3 py-2 text-[12px] text-orange-800">{detail.commercialReviewNote}</p>
            ) : null}
            <h3 className="mt-5 text-[13px] font-black text-slate-900">Required documents</h3>
            <ul className="mt-2 space-y-1 text-[12px] text-slate-600">
              {documentChecklistFor(commercialKindOf(detail)).map((item) => <li key={item}>• {item}</li>)}
            </ul>
            <h3 className="mt-5 text-[13px] font-black text-slate-900">Documents</h3>
            {documents.length === 0 ? <p className="mt-2 text-[12px] text-slate-500">No documents attached.</p> : (
              <ul className="mt-2 space-y-1 text-[12px]">
                {documents.map((document) => (
                  <li key={document.id}>
                    <a className="font-semibold text-blue-700" href={`/api/commercial/tenders?resource=document&documentId=${document.id}`}>{document.fileName}</a>
                  </li>
                ))}
              </ul>
            )}
            <h3 className="mt-5 text-[13px] font-black text-slate-900">History</h3>
            {history.length === 0 ? <p className="mt-2 text-[12px] text-slate-500">No history yet.</p> : (
              <ul className="mt-2 space-y-2 text-[12px]">
                {history.map((event) => (
                  <li key={event.id} className="rounded-lg bg-slate-50 px-3 py-2">
                    <span className="font-bold text-slate-800">{event.action}</span> · {event.actor}
                    <div className="text-slate-500">{event.details}</div>
                  </li>
                ))}
              </ul>
            )}
            {gm && !detail.bidDecision ? (
              <div className="mt-5 space-y-2 border-t border-slate-100 pt-4">
                <textarea value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} rows={3} placeholder="Comment required to return this for correction" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-[12px]" />
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => void review(detail, 'return')} className="h-9 rounded-lg border border-orange-200 px-3 text-[12px] font-bold text-orange-700">Return for correction</button>
                  <Link href={`/commercial/tenders/approvals?id=${detail.id}`} className="inline-flex h-9 items-center rounded-lg bg-[#2563eb] px-3 text-[12px] font-bold text-white">Open approval</Link>
                </div>
              </div>
            ) : null}
          </aside>
        </div>
      ) : null}
    </>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2">
      <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{label}</dt>
      <dd className="font-semibold text-slate-800">{value || '—'}</dd>
    </div>
  );
}

function MenuButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <button type="button" onClick={onClick} className="block w-full px-3 py-2 text-left hover:bg-slate-50">{label}</button>;
}
