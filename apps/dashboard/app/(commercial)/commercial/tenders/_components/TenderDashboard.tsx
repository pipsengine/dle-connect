'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { canActAsGmCommercial, canActAsManagingDirector } from '@/lib/access/commercial-access';
import {
  ageingBins,
  buildPeriodSlice,
  compareDelta,
  DASHBOARD_STAGES,
  formatDashDate,
  localDate,
  mapDashboardTender,
  parseInstant,
  periodBounds,
  previousPeriodBounds,
  type DashboardTender,
  type PeriodMode,
} from '@/lib/commercial/tender-dashboard-analytics';
import type { TenderApproval, TenderAuditEvent, TenderAward, TenderOpportunity, TenderSubmission } from '@/lib/commercial/tender-types';
import { CommercialOpportunityModal } from './CommercialOpportunityModal';
import { tenderGet, tenderPost } from './tender-api';
import './tender-dashboard.css';

type DashMode = PeriodMode | 'All Time';
type FocusKind = 'all' | 'status' | 'type' | 'overdue' | 'dueSoon' | 'approved';

const cardFocus = (name: string): { kind: FocusKind; value?: string } => {
  if (name === 'Total Opportunities') return { kind: 'all' };
  if (name === 'ITT' || name === 'RFQ' || name === 'EOI') return { kind: 'type', value: name };
  if (name === 'Approved to Bid') return { kind: 'approved' };
  if (name === 'Overdue Decision') return { kind: 'overdue' };
  if (name === 'Due in Next 7 Days') return { kind: 'dueSoon' };
  return { kind: 'status', value: name };
};

const FILTER_KEYS = ['unit', 'client', 'sector', 'type', 'priority', 'status'] as const;
const TYPE_COLORS = ['#2563eb', '#7c3aed', '#16a34a'];
const STATUS_COLORS = ['#8955ef', '#f59e0b', '#ef4444', '#94a3b8', '#2563eb', '#06b6d4', '#16a34a', '#334155', '#64748b', '#a1a1aa', '#0ea5e9', '#db2777'];
const AGE_COLORS = ['#22c55e', '#f59e0b', '#ef4444', '#94a3b8'];
const DAY = 86_400_000;

const filterLabel = (key: (typeof FILTER_KEYS)[number]) => {
  if (key === 'unit') return 'Business Unit';
  if (key === 'type') return 'Tender Type';
  return key[0].toUpperCase() + key.slice(1);
};

const deadlineTag = (due: string, cutoff: number) => {
  const days = Math.round((parseInstant(due) - cutoff) / DAY);
  if (days < 0) return { label: 'Overdue', tone: '#dc2626' };
  if (days === 0) return { label: 'Due Today', tone: '#ea580c' };
  if (days === 1) return { label: '1 day left', tone: '#2563eb' };
  return { label: `${days} days left`, tone: '#16a34a' };
};

function Donut({ items, total }: { items: Array<{ label: string; value: number; color: string }>; total: number }) {
  let cursor = 0;
  const circumference = 289.026;
  return (
    <div className="td-donutrow">
      <svg viewBox="0 0 120 120" className="td-donut" aria-hidden="true">
        <circle cx="60" cy="60" r="46" fill="none" stroke="#e8edf4" strokeWidth="16" />
        {items.map((item) => {
          const length = total ? (item.value / total) * circumference : 0;
          const offset = cursor;
          cursor += length;
          return (
            <circle
              key={item.label}
              cx="60"
              cy="60"
              r="46"
              fill="none"
              stroke={item.color}
              strokeWidth="16"
              strokeDasharray={`${length} ${circumference - length}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 60 60)"
            />
          );
        })}
        <text x="60" y="59" textAnchor="middle" fontSize="22" fontWeight="800">{total}</text>
        <text x="60" y="75" textAnchor="middle" fontSize="10" fill="#64748b">Total</text>
      </svg>
      <div className="td-legend">
        {items.map((item) => (
          <div key={item.label}>
            <span><b style={{ background: item.color }} />{item.label}</span>
            <strong>{item.value}</strong>
            <small>{total ? ((item.value / total) * 100).toFixed(1) : '0.0'}%</small>
          </div>
        ))}
      </div>
    </div>
  );
}

export function TenderDashboard() {
  const now = useMemo(() => new Date(), []);
  const [records, setRecords] = useState<DashboardTender[]>([]);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [viewer, setViewer] = useState<{ name: string; code: string; roles: string[]; admin: boolean } | null>(null);
  const [month, setMonth] = useState(localDate(now).slice(0, 7));
  const [mode, setMode] = useState<DashMode>('YTD');
  const [from, setFrom] = useState(localDate(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [to, setTo] = useState(localDate(now));
  const [draftFilters, setDraftFilters] = useState<Record<string, string>>({});
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [tab, setTab] = useState('All');
  const [focus, setFocus] = useState<{ kind: FocusKind; value?: string }>({ kind: 'all' });
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [modalOpen, setModalOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const tableRef = useRef<HTMLElement | null>(null);

  const load = async () => {
    const [opportunities, submissionRows, awardRows, approvalRows, auditRows] = await Promise.all([
      tenderGet<TenderOpportunity[]>('opportunities'),
      tenderGet<TenderSubmission[]>('submissions'),
      tenderGet<TenderAward[]>('awards'),
      tenderGet<TenderApproval[]>('approvals'),
      tenderGet<TenderAuditEvent[]>('audit'),
    ]);
    const submittedIds = new Set(submissionRows.map((item) => item.opportunityId));
    const mapped = opportunities
      .map((row) => mapDashboardTender(row, {
        submittedIds,
        submissions: submissionRows,
        awards: awardRows,
        approvals: approvalRows,
        audit: auditRows,
      }))
      .filter((row): row is DashboardTender => Boolean(row));
    setRecords(mapped);
  };

  useEffect(() => {
    let active = true;
    load()
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : 'Unable to read the tender register.'); })
      .finally(() => { if (active) setReady(true); });
    fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' })
      .then((response) => (response.ok ? response.json() : null))
      .then((json) => {
        const data = json?.data || {};
        if (!active) return;
        setViewer({
          name: String(data.fullName || ''),
          code: String(data.employeeCode || ''),
          roles: Array.isArray(data.roles) ? data.roles : [],
          admin: Boolean(data.isGlobalAdmin) || (Array.isArray(data.roles) && data.roles.includes('Super Administrator')),
        });
      })
      .catch(() => { if (active) setViewer({ name: '', code: '', roles: [], admin: false }); });
    return () => { active = false; };
  }, []);

  const scoped = useMemo(() => {
    if (!viewer) return records;
    if (
      viewer.admin
      || canActAsManagingDirector({ roles: viewer.roles, employeeCode: viewer.code, isGlobalAdmin: viewer.admin })
      || canActAsGmCommercial({ roles: viewer.roles, employeeCode: viewer.code, isGlobalAdmin: viewer.admin })
    ) return records;
    const broad = viewer.roles.some((role) => /engineer|finance|legal|hse|commercial|proposal|sales|cfo|operations/i.test(role));
    if (broad) return records;
    const mine = (value: string) => {
      const text = value.toLowerCase();
      return [viewer.name, viewer.code].filter(Boolean).some((part) => text.includes(part.toLowerCase()));
    };
    return records.filter((row) => mine(row.ownerName) || mine(row.ownerEmployeeCode) || mine(row.createdBy));
  }, [records, viewer]);

  const bounds = useMemo(() => {
    if (mode === 'All Time') {
      return { start: new Date(1970, 0, 1), end: new Date(9999, 0, 1), cutoff: now.getTime(), label: 'All time', historical: false };
    }
    return periodBounds(mode, month, from, to, now);
  }, [mode, month, from, to, now]);
  const priorBounds = useMemo(
    () => (mode === 'All Time' ? null : previousPeriodBounds(mode, month, from, to, now)),
    [mode, month, from, to, now],
  );
  const slice = useMemo(() => buildPeriodSlice(scoped, filters, bounds, now), [scoped, filters, bounds, now]);
  const priorSlice = useMemo(
    () => (priorBounds ? buildPeriodSlice(scoped, filters, priorBounds, now) : null),
    [scoped, filters, priorBounds, now],
  );

  const overdueIds = useMemo(() => new Set(slice.overdue.map((row) => row.opportunityId)), [slice.overdue]);
  const dueSoonIds = useMemo(() => new Set(slice.deadlines.map((item) => item.r.opportunityId)), [slice.deadlines]);
  const approvedIds = useMemo(
    () => new Set(slice.approved.map((row) => row.opportunityId)),
    [slice.approved],
  );

  const statusItems = useMemo(() => {
    const known = [...DASHBOARD_STAGES, ...(slice.missingHistory ? ['History unavailable'] : [])];
    const extras = Array.from(new Set(slice.rows.map((row) => row.status))).filter((status) => !known.includes(status as typeof DASHBOARD_STAGES[number]) && status !== 'History unavailable');
    return [...known, ...extras].map((label, index) => ({
      label,
      value: slice.rows.filter((row) => row.status === label).length,
      color: STATUS_COLORS[index % STATUS_COLORS.length],
    }));
  }, [slice]);

  const focusedRows = useMemo(() => {
    if (focus.kind === 'type' && focus.value) return slice.rows.filter((row) => row.type === focus.value);
    if (focus.kind === 'status' && focus.value) return slice.rows.filter((row) => row.status === focus.value);
    if (focus.kind === 'overdue') return slice.rows.filter((row) => overdueIds.has(row.opportunityId));
    if (focus.kind === 'dueSoon') return slice.rows.filter((row) => dueSoonIds.has(row.opportunityId));
    if (focus.kind === 'approved') return slice.rows.filter((row) => approvedIds.has(row.opportunityId));
    return slice.rows;
  }, [slice.rows, focus, overdueIds, dueSoonIds, approvedIds]);

  const detail = useMemo(() => focusedRows.filter((row) => {
    if (tab !== 'All' && row.status !== tab) return false;
    const haystack = `${row.id} ${row.title} ${row.client}`.toLowerCase();
    return haystack.includes(search.trim().toLowerCase());
  }), [focusedRows, tab, search]);

  const openCard = (name: string) => {
    const next = cardFocus(name);
    setFocus(next);
    if (next.kind === 'type' && next.value) {
      const nextFilters = { ...filters, type: next.value };
      setDraftFilters(nextFilters);
      setFilters(nextFilters);
      setTab('All');
    } else if (next.kind === 'status' && next.value) {
      setTab(next.value);
    } else {
      setTab('All');
      if (next.kind === 'all') {
        const cleared = { ...filters, type: '', status: '' };
        setDraftFilters(cleared);
        setFilters(cleared);
      }
    }
    setPage(1);
    requestAnimationFrame(() => tableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const optionValues = useMemo(() => {
    const bag: Record<string, string[]> = {};
    for (const key of FILTER_KEYS) {
      bag[key] = Array.from(new Set(scoped.map((row) => String(row[key] || '')).filter(Boolean))).sort();
    }
    return bag;
  }, [scoped]);

  const clients = useMemo(() => Array.from(new Set(scoped.map((row) => row.client).filter(Boolean))).sort(), [scoped]);

  useEffect(() => { setPage(1); }, [filters, mode, month, from, to, tab, search, focus]);

  const openOpportunity = (opportunityId: string) => `/commercial/tenders/opportunities?id=${encodeURIComponent(opportunityId)}`;

  const exportExcel = async (all: boolean) => {
    setExporting(true);
    setError('');
    try {
      const opportunities = (all ? slice.rows : detail).map((row) => ({
        Reference: row.id,
        Title: row.title,
        Client: row.client,
        Sector: row.sector,
        'Business Unit': row.unit,
        Type: row.type,
        Priority: row.priority,
        Received: row.received,
        'Internal Deadline': row.internal,
        'External Deadline': row.external,
        Status: row.status,
        Progress: row.progress ?? '',
        'Approved At': row.approvedAt || '',
        'Submitted At': row.submittedAt || '',
        Outcome: row.outcome || '',
      }));
      const sheets: Array<{ name: string; rows: Array<Record<string, string | number>> }> = [
        { name: 'Opportunities', rows: opportunities },
      ];
      if (all) {
        sheets.push({
          name: 'KPI Summary',
          rows: slice.cards.map((card) => {
            const prior = priorSlice?.cards.find((item) => item.name === card.name)?.value ?? 0;
            const delta = compareDelta(card.value, prior);
            return {
              Period: bounds.label,
              Metric: card.name,
              Value: card.value,
              'Previous Period': priorBounds?.label || '',
              'Previous Value': prior,
              Delta: delta.delta,
              'Delta %': Number(delta.pct.toFixed(1)),
            };
          }),
        });
        sheets.push({
          name: 'Performance',
          rows: slice.metrics.map(([Metric, Value]) => ({ Period: bounds.label, Metric, Value })),
        });
        sheets.push({
          name: 'Deadlines',
          rows: slice.deadlines.map((item) => ({
            Reference: item.r.id,
            Title: item.r.title,
            Type: item.kind,
            Deadline: item.due,
            Status: deadlineTag(item.due, bounds.cutoff).label,
          })),
        });
      }
      const payload = await tenderPost<{ fileName: string; contentBase64: string; contentType: string }>({
        action: 'dashboard-export',
        fileName: `DLE-Tenders-${month}-${all ? 'dashboard' : 'details'}.xlsx`,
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
      setError(reason instanceof Error ? reason.message : 'Unable to export the dashboard.');
    } finally {
      setExporting(false);
    }
  };

  const pageRows = detail.slice((page - 1) * 10, page * 10);

  return (
    <main className="td">
      <header className="td-panel td-header">
        <div>
          <h1>Tender Management Dashboard</h1>
          <p>Overview of tender opportunities, bid preparation, approvals, submissions and outcomes</p>
        </div>
        <div className="td-controls">
          <label>
            Period
            <input
              type="month"
              value={month}
              onChange={(event) => {
                if (!event.target.value) return;
                setMonth(event.target.value);
                setPage(1);
              }}
            />
          </label>
          <div className="td-segments" role="group" aria-label="Reporting mode">
            {(['Month', 'Quarter', 'YTD', 'Custom', 'All Time'] as DashMode[]).map((item) => (
              <button
                key={item}
                type="button"
                className={mode === item ? 'selected' : ''}
                onClick={() => { setMode(item); setFocus({ kind: 'all' }); setPage(1); }}
              >
                {item}
              </button>
            ))}
          </div>
          {mode === 'Custom' ? (
            <>
              <input aria-label="Start date" type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
              <input aria-label="End date" type="date" value={to} onChange={(event) => setTo(event.target.value)} />
            </>
          ) : null}
          <button type="button" className="td-export" disabled={exporting || !ready} onClick={() => void exportExcel(true)}>
            ▤ Export to Excel
          </button>
        </div>
      </header>

      {error ? <p role="alert" className="td-warning">{error}</p> : null}

      <div className="td-panel td-filters">
        {FILTER_KEYS.map((key) => (
          <label key={key}>
            {filterLabel(key)}
            <select
              value={draftFilters[key] || ''}
              onChange={(event) => setDraftFilters((current) => ({ ...current, [key]: event.target.value }))}
            >
              <option value="">All {key === 'unit' ? 'Projects' : ''}</option>
              {optionValues[key].map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
        ))}
        <button
          type="button"
          className="td-primary"
          onClick={() => { setFilters({ ...draftFilters }); setPage(1); }}
        >
          Apply Filters
        </button>
        <button
          type="button"
          onClick={() => {
            setDraftFilters({});
            setFilters({});
            setTab('All');
            setSearch('');
            setPage(1);
          }}
        >
          Reset
        </button>
      </div>

      <p className="td-period">
        Period under review: <strong>{bounds.label}</strong>
        {' '}· Opportunities received in period (includes Proposal Register) · Status as of {formatDashDate(new Date(bounds.cutoff).toISOString())}
        {priorBounds ? <> · Compared with <strong>{priorBounds.label}</strong></> : null}
        {focus.kind !== 'all' ? <> · Showing: <strong>{focus.value || (focus.kind === 'overdue' ? 'Overdue Decision' : focus.kind === 'dueSoon' ? 'Due in Next 7 Days' : focus.kind === 'approved' ? 'Approved to Bid' : 'Selection')}</strong></> : null}
      </p>
      {slice.missingHistory ? (
        <p role="alert" className="td-warning">Historical status records are incomplete. Some historical KPIs cannot be verified against workflow history.</p>
      ) : null}

      <section className="td-kpis">
        {slice.cards.map((card) => {
          const prior = priorSlice?.cards.find((item) => item.name === card.name)?.value ?? 0;
          const delta = priorBounds ? compareDelta(card.value, prior) : null;
          const sign = delta && delta.delta > 0 ? '+' : '';
          const active = cardFocus(card.name);
          const selected = focus.kind === active.kind && (active.value || '') === (focus.value || '');
          return (
            <button
              key={card.name}
              type="button"
              className={`td-kpi${selected ? ' td-kpi-active' : ''}`}
              style={{ '--accent': card.color } as CSSProperties}
              onClick={() => openCard(card.name)}
              aria-pressed={selected}
              title={`Show ${card.name} details`}
            >
              <span className="td-icon">▤</span>
              <div>
                <strong>{ready ? card.value : '—'}</strong>
                <h3>{card.name}</h3>
                <small className={`td-delta ${delta?.tone || 'flat'}`}>
                  {ready
                    ? (delta && priorBounds
                      ? `${sign}${delta.delta} (${sign}${delta.pct.toFixed(1)}%) vs ${priorBounds.label}`
                      : bounds.label)
                    : 'Loading…'}
                </small>
              </div>
            </button>
          );
        })}
      </section>

      <section className="td-charts">
        <article className="td-panel">
          <h2>Opportunities by Type — {bounds.label}</h2>
          <Donut
            total={slice.rows.length}
            items={(['ITT', 'RFQ', 'EOI'] as const).map((type, index) => ({
              label: type,
              value: slice.rows.filter((row) => row.type === type).length,
              color: TYPE_COLORS[index],
            }))}
          />
        </article>
        <article className="td-panel">
          <h2>Opportunities by Status — {bounds.label}</h2>
          <Donut total={slice.rows.length} items={statusItems.filter((item) => item.value > 0 || DASHBOARD_STAGES.slice(0, 7).includes(item.label as typeof DASHBOARD_STAGES[number]))} />
        </article>
        <article className="td-panel">
          <h2>Key Deadlines (Next 7 Days)</h2>
          <small>From reporting cutoff</small>
          <table>
            <thead>
              <tr>
                <th>Due date</th>
                <th>Tender Reference</th>
                <th>Deadline Type</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {slice.deadlines.slice(0, 5).map((item) => {
                const tag = deadlineTag(item.due, bounds.cutoff);
                return (
                  <tr key={`${item.r.opportunityId}-${item.kind}`}>
                    <td>{formatDashDate(item.due)}</td>
                    <td>
                      <Link className="td-link" href={openOpportunity(item.r.opportunityId)}>{item.r.id}</Link>
                    </td>
                    <td>{item.kind}</td>
                    <td><span className="td-status" style={{ background: `${tag.tone}18`, color: tag.tone }}>{tag.label}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!slice.deadlines.length ? <p>{ready ? 'No upcoming deadlines' : 'Loading deadlines…'}</p> : null}
        </article>
      </section>

      <section className="td-secondary">
        <article className="td-panel">
          <h2>Tender Workflow – Ageing by Approval Stage</h2>
          {DASHBOARD_STAGES.slice(0, 3).map((stage) => {
            const { group, bins } = ageingBins(slice.rows, stage, bounds.cutoff);
            return (
              <div className="td-age" key={stage}>
                <span>{stage}</span>
                <div className="td-bar">
                  {bins.map((count, index) => (
                    <div
                      key={AGE_COLORS[index]}
                      style={{ width: `${group.length ? (count / group.length) * 100 : 0}%`, background: AGE_COLORS[index] }}
                    >
                      {count || ''}
                    </div>
                  ))}
                </div>
                <b>{group.length}</b>
              </div>
            );
          })}
          <small>Green: ≤3 days · Amber: 4–7 days · Red: &gt;7 days · Grey: unknown</small>
        </article>
        <article className="td-panel">
          <h2>Key Performance Indicators — {bounds.label}</h2>
          <div className="td-metrics">
            {slice.metrics.map(([name, value]) => (
              <div key={name}>
                <small>{name}</small>
                <strong>{ready ? value : '—'}</strong>
              </div>
            ))}
          </div>
        </article>
      </section>

      <section className="td-panel" ref={tableRef}>
        <div className="td-tablehead">
          <h2>Recent Opportunities — {bounds.label}{focus.kind !== 'all' ? ` · ${detail.length} matching` : ''}</h2>
          {focus.kind !== 'all' ? (
            <button type="button" onClick={() => { setFocus({ kind: 'all' }); setTab('All'); }}>Clear card filter</button>
          ) : null}
          <button type="button" className="td-primary" onClick={() => setModalOpen(true)}>+ New Opportunity</button>
          <button type="button" className="td-export" disabled={exporting || !ready} onClick={() => void exportExcel(false)}>Export to Excel</button>
        </div>
        <div className="td-tabs">
          {['All', ...statusItems.map((item) => item.label)].map((item) => (
            <button
              key={item}
              type="button"
              className={tab === item ? 'active' : ''}
              onClick={() => { setTab(item); setFocus({ kind: 'all' }); setPage(1); }}
            >
              {item} ({item === 'All' ? focusedRows.length : focusedRows.filter((row) => row.status === item).length})
            </button>
          ))}
        </div>
        <input
          placeholder="Search reference, project or client"
          value={search}
          onChange={(event) => { setSearch(event.target.value); setPage(1); }}
          aria-label="Search opportunities"
        />
        <div className="td-scroll">
          <table>
            <thead>
              <tr>
                {['Tender Reference', 'Project Title', 'Type', 'Client', 'Internal Deadline', 'External Deadline', 'Status', 'Progress', 'Actions'].map((heading) => (
                  <th key={heading}>{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!ready ? (
                <tr><td colSpan={9}>Loading opportunities…</td></tr>
              ) : pageRows.map((row) => (
                <tr key={row.opportunityId}>
                  <td>{row.id}</td>
                  <td>{row.title}</td>
                  <td>{row.type}</td>
                  <td>{row.client}</td>
                  <td>{formatDashDate(row.internal)}</td>
                  <td>{formatDashDate(row.external)}</td>
                  <td><span className="td-status">{row.status}</span></td>
                  <td>
                    {bounds.historical || row.progress == null
                      ? '—'
                      : (
                        <>
                          <progress max={100} value={row.progress} /> {row.progress}%
                        </>
                      )}
                  </td>
                  <td>
                    <Link className="td-link" href={openOpportunity(row.opportunityId)}>View</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {ready && !detail.length ? <p>No matching opportunities.</p> : null}
        <footer className="td-pagination">
          <span>{detail.length} records</span>
          <button type="button" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>Previous</button>
          <span>Page {page}</span>
          <button type="button" disabled={page * 10 >= detail.length} onClick={() => setPage((current) => current + 1)}>Next</button>
        </footer>
      </section>

      <CommercialOpportunityModal
        open={modalOpen}
        clients={clients}
        onClose={() => setModalOpen(false)}
        onSaved={(_message) => {
          setModalOpen(false);
          void load().catch((reason) => setError(reason instanceof Error ? reason.message : 'Unable to refresh the dashboard.'));
        }}
      />
    </main>
  );
}
