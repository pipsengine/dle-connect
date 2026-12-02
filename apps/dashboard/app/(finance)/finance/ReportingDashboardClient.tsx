'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  BarChart3,
  CalendarClock,
  Download,
  FileBarChart,
  FileSpreadsheet,
  RefreshCw,
  Send,
  ShieldCheck,
} from 'lucide-react';
import {
  reportingTargetHref,
  type ReportingDashboardSnapshot,
  type ReportingReport,
} from '@/lib/finance-intelligence/reporting-dashboard';
import { REPORTING_TAB_LABEL, reportingTabHref, type ReportingTabId } from '@/lib/finance-intelligence/reporting-tabs';
import { useFinancePeriod, type FinancePeriodFilters } from './finance-period-context';
import ReportingTabPanel from './ReportingTabPanel';
const COLORS = ['#0088e9', '#9874e9', '#54c477', '#ffa32c', '#14b8a6', '#ef426f'];
const CATEGORIES = ['Financial Statements', 'Management Reporting', 'Exposure Reporting', 'Reporting Packs'];
const TABS = ['Overview', ...CATEGORIES, 'Report Schedules', 'Audit & History'];
const TAB_ID: Record<string, ReportingTabId | undefined> = {
  'Financial Statements': 'statements',
  'Management Reporting': 'management',
  'Exposure Reporting': 'exposure',
  'Reporting Packs': 'packs',
  'Report Schedules': 'schedules',
};
const KPI_ICONS = [FileSpreadsheet, CalendarClock, ShieldCheck, AlertTriangle, BarChart3, Download];

type Props = { initial: ReportingDashboardSnapshot | null; initialTab?: string };

const stamp = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not updated';
  return date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });
};

export default function ReportingDashboardClient({ initial, initialTab = 'Overview' }: Props) {
  const router = useRouter();
  const period = useFinancePeriod();
  const filtersRef = useRef(period.filters);
  filtersRef.current = period.filters;
  const [data, setData] = useState(initial);
  const [error, setError] = useState(initial ? '' : 'No reporting data available.');
  const [loading, setLoading] = useState(false);
  const [tab] = useState(TABS.includes(initialTab) ? initialTab : 'Overview');
  const [selected, setSelected] = useState<ReportingReport | null>(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (next: FinancePeriodFilters, signal: AbortSignal) => {
    const params = new URLSearchParams({ view: 'reporting', ...next });
    const response = await fetch(`/api/finance/workspace?${params.toString()}`, { cache: 'no-store', signal });
    const json = await response.json().catch(() => null);
    if (!response.ok || json?.status !== 'success') throw new Error(json?.error || 'Unable to load reports');
    return json.data as ReportingDashboardSnapshot;
  }, []);

  const refresh = useCallback((next: FinancePeriodFilters = filtersRef.current) => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    load(next, controller.signal)
      .then((snapshot) => { if (!controller.signal.aborted) setData(snapshot); })
      .catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Unable to load reports'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    return refresh(period.filters);
  }, [period.filters.company, period.filters.year, period.filters.period, period.filters.currency, period.refreshToken, refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh(filtersRef.current);
    }, 15_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh(filtersRef.current);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const go = (target: string) => {
    const href = reportingTabHref(target) || reportingTargetHref(target, data?.reports || []);
    if (href) router.push(href);
  };
  const download = async (report: ReportingReport, format: 'pdf' | 'xlsx' | 'pptx') => {
    setBusy(true);
    setError('');
    try {
      const params = new URLSearchParams({ view: 'reporting-export', id: report.id, format, ...filtersRef.current });
      const response = await fetch(`/api/finance/workspace?${params.toString()}`, { cache: 'no-store' });
      if (!response.ok) {
        const json = await response.json().catch(() => null);
        throw new Error(json?.error || 'Export failed');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const disposition = response.headers.get('Content-Disposition') || '';
      const match = /filename="([^"]+)"/.exec(disposition);
      link.href = url;
      link.download = match?.[1] || `${report.name}.${format}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Export failed');
    } finally {
      setBusy(false);
    }
  };

  const reports = (data?.reports || []).filter((report) => report.name.toLowerCase().includes(query.toLowerCase()));
  const activeTab = TAB_ID[tab];
  const total = data?.statuses.reduce((sum, status) => sum + status.count, 0) || 0;
  const max = Math.max(1, ...(data?.months.map((month) => month.counts.reduce((sum, count) => sum + count, 0)) || []));
  let offset = 0;

  return (
    <main className="dle-rd" data-testid="reporting-dashboard">
      <header className="rd-card rd-header">
        <div className="rd-heading">
          <span className="rd-icon"><BarChart3 size={22} /></span>
          <div>
            <h1>{activeTab ? REPORTING_TAB_LABEL[activeTab] : 'Reporting Dashboard'}</h1>
            <p>{activeTab ? 'Authorised catalogue, versions, sign-off and schedules from the finance register.' : 'A consolidated view of financial, management, statutory and analytical reporting.'}</p>
            <p className="rd-source">{data?.source}</p>
          </div>
          <div className="rd-actions">
            <small>{data ? `● Last updated: ${stamp(data.updated)}` : 'Data not loaded'}</small>
            <button type="button" aria-label="Refresh" disabled={loading} onClick={() => refresh()}><RefreshCw size={16} /></button>
            {activeTab ? null : <button type="button" className="rd-primary" onClick={() => go('Report Builder')}>Report Builder</button>}
          </div>
        </div>
        <nav aria-label="Reporting views">
          {TABS.map((item) => (
            <button key={item} type="button" className={tab === item ? 'rd-active' : ''} onClick={() => go(item)}>{item}</button>
          ))}
        </nav>
      </header>
      {!activeTab && error ? <p role="alert" className="rd-card rd-error">{error} <button type="button" onClick={() => refresh()}>Retry</button></p> : null}
      {!activeTab && !data ? <p role="status" className="rd-card">{loading ? 'Loading authorised reporting data…' : 'No reporting data available.'}</p> : null}
      {activeTab ? <ReportingTabPanel tab={activeTab} filters={period.filters} /> : null}
      {data && !activeTab ? (
        <>
          {tab === 'Overview' ? (
            <>
              <section className="rd-kpis">
                {data.metrics.map((metric, index) => {
                  const delta = metric.previous ? ((metric.value - metric.previous) / metric.previous) * 100 : null;
                  const lowerBetter = index === 2 || index === 3;
                  const good = delta != null && (lowerBetter ? delta <= 0 : delta >= 0);
                  const Icon = KPI_ICONS[index] || FileBarChart;
                  const low = Math.min(...metric.trend);
                  const high = Math.max(...metric.trend);
                  const points = metric.trend.length > 1
                    ? metric.trend.map((value, point) => `${(point * 100) / Math.max(1, metric.trend.length - 1)},${36 - ((value - low) / Math.max(1, high - low)) * 30}`).join(' ')
                    : '';
                  return (
                    <article className="rd-card rd-kpi" key={metric.label} style={{ ['--accent' as string]: COLORS[index % COLORS.length] }}>
                      <div className="rd-kpi-top"><span className="rd-icon"><Icon size={18} /></span><div><strong>{metric.label}</strong><h2>{metric.value.toLocaleString('en-NG')}</h2></div></div>
                      <div className="rd-kpi-bottom">
                        <div>
                          <b style={{ color: delta == null ? '#64748b' : good ? '#059669' : '#dc2626' }}>{delta == null ? '—' : `${delta >= 0 ? '▲' : '▼'} ${Math.abs(delta).toFixed(1)}%`}</b>
                          <p>vs {metric.previous.toLocaleString('en-NG')} (PY)</p>
                        </div>
                        {points ? <svg viewBox="0 0 100 40" aria-hidden="true"><polygon points={`0,40 ${points} 100,40`} fill="currentColor" opacity=".12" /><polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" /></svg> : null}
                      </div>
                    </article>
                  );
                })}
              </section>
              <section className="rd-charts">
                <article className="rd-card">
                  <h3>Reports by Category (Last 6 Months)</h3>
                  <div className="rd-chart-flex">
                    <svg viewBox="0 0 460 160" role="img" aria-label="Stacked report counts by month">
                      {[0, 1, 2, 3, 4].map((index) => (
                        <g key={index}>
                          <line x1="36" x2="450" y1={125 - index * 28} y2={125 - index * 28} stroke="#e5edf5" />
                          <text x="32" y={129 - index * 28} textAnchor="end">{Math.round((max * index) / 4)}</text>
                        </g>
                      ))}
                      {data.months.map((month, index) => {
                        let y = 125;
                        const x = 48 + (index * 390) / Math.max(1, data.months.length);
                        return (
                          <g key={month.label}>
                            {month.counts.map((value, color) => {
                              const height = (value / max) * 112;
                              y -= height;
                              return <rect key={CATEGORIES[color]} x={x} y={y} width="28" height={height} fill={COLORS[color]}><title>{`${CATEGORIES[color]}: ${value}`}</title></rect>;
                            })}
                            <text x={x + 14} y="145" textAnchor="middle">{month.label.split(' ')[0]}</text>
                          </g>
                        );
                      })}
                    </svg>
                    <div className="rd-legend">{CATEGORIES.map((category, index) => <span key={category}><i style={{ background: COLORS[index] }} />{category}</span>)}</div>
                  </div>
                </article>
                <article className="rd-card">
                  <h3>Reports by Status (Current Period)</h3>
                  <div className="rd-chart-flex">
                    <svg viewBox="0 0 150 150" role="img" aria-label={`${total} reports`}>
                      <circle cx="75" cy="75" r="57" fill="none" stroke="#e8eef5" strokeWidth="19" />
                      {data.statuses.map((status, index) => {
                        const length = total ? (status.count / total) * 358.14 : 0;
                        const start = offset;
                        offset += length;
                        return <circle key={status.label} cx="75" cy="75" r="57" fill="none" stroke={['#0088e9', '#72c4fa', '#ffb52e', '#ef426f'][index % 4]} strokeWidth="19" strokeDasharray={`${length} ${358.14 - length}`} strokeDashoffset={-start} transform="rotate(-90 75 75)"><title>{`${status.label}: ${status.count}`}</title></circle>;
                      })}
                      <text x="75" y="74" textAnchor="middle" className="rd-total">{total}</text>
                      <text x="75" y="91" textAnchor="middle">Reports</text>
                    </svg>
                    <div className="rd-legend rd-status">
                      {data.statuses.map((status, index) => (
                        <span key={status.label}><i style={{ background: ['#0088e9', '#72c4fa', '#ffb52e', '#ef426f'][index % 4] }} />{status.label}<b>{status.count}</b><small>{total ? `${((status.count / total) * 100).toFixed(1)}%` : '0%'}</small></span>
                      ))}
                    </div>
                  </div>
                </article>
                <article className="rd-card">
                  <h3>Key Insights</h3>
                  {data.insights.map((insight) => (
                    <button key={insight.text} type="button" className="rd-insight" onClick={() => go(insight.target)}><span style={{ color: '#0088e9' }}>●</span>{insight.text}<b>›</b></button>
                  ))}
                  {!data.insights.length ? <p>No reporting exceptions available.</p> : null}
                </article>
              </section>
            </>
          ) : null}
          <section className="rd-lower">
            {tab === 'Overview' ? (
              <article className="rd-card">
                <h3>Report Categories</h3>
                <div className="rd-categories">
                  {data.categories.map((category, index) => (
                    <button key={category.name} type="button" onClick={() => go(category.name)} style={{ ['--accent' as string]: COLORS[index % COLORS.length] }}>
                      <span><FileBarChart size={22} /></span><strong>{category.name}</strong><small>{category.count} reports</small>
                    </button>
                  ))}
                </div>
              </article>
            ) : null}
            <article className="rd-card rd-reports">
              <div className="rd-row"><h3>{tab === 'Overview' ? 'Recent Reports' : tab}</h3><button type="button" onClick={() => go(tab === 'Overview' ? 'All Reports' : tab)}>View All →</button></div>
              <input aria-label="Search reports" placeholder="Search reports…" value={query} onChange={(event) => setQuery(event.target.value)} />
              <div className="rd-table">
                <table>
                  <thead><tr>{['Report Name', 'Category', 'Period', 'Status', 'Generated', ''].map((heading) => <th key={heading || 'actions'}>{heading}</th>)}</tr></thead>
                  <tbody>
                    {reports.slice(0, tab === 'Overview' ? 4 : 100).map((report) => (
                      <tr key={report.id}>
                        <td><button type="button" onClick={() => setSelected(report)}>{report.name}</button></td>
                        <td>{report.category}</td>
                        <td>{report.period}</td>
                        <td><span className={`rd-pill${report.status === 'Completed' ? ' rd-ok' : report.status === 'Failed' ? ' rd-bad' : ''}`}>{report.status}</span></td>
                        <td>{report.generated}</td>
                        <td><button type="button" aria-label={`Actions for ${report.name}`} onClick={() => setSelected(report)}>•••</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!reports.length ? <p>No matching reports.</p> : null}
              </div>
            </article>
          </section>
          <section className="rd-shortcuts">
            {[
              ['Scheduled Reports', 'Manage reporting schedules', CalendarClock],
              ['Report Distribution', 'Email, portal and secure sharing', Send],
              ['Report Templates', 'Manage reusable definitions', FileSpreadsheet],
              ['Data & Extracts', 'Ad-hoc queries and data exports', BarChart3],
            ].map(([title, detail, Icon]) => (
              <button key={String(title)} type="button" className="rd-card" onClick={() => go(String(title))}>
                <span className="rd-icon"><Icon size={18} /></span>
                <div><strong>{String(title)}</strong><p>{String(detail)}</p></div>
                <b>›</b>
              </button>
            ))}
          </section>
        </>
      ) : null}
      {selected ? (
        <div className="rd-overlay" onClick={() => setSelected(null)}>
          <section className="rd-card rd-dialog" role="dialog" aria-modal="true" aria-label="Report actions" onClick={(event) => event.stopPropagation()}>
            <button type="button" autoFocus onClick={() => setSelected(null)}>Close ×</button>
            <h2>{selected.name}</h2>
            <p>{selected.period} · {selected.status}</p>
            <button type="button" onClick={() => go(`report:${selected.id}`)}>Open report and approval history</button>
            {(['pdf', 'xlsx', 'pptx'] as const).map((format) => (
              <button key={format} type="button" disabled={busy} onClick={() => download(selected, format)}>Download {format.toUpperCase()}</button>
            ))}
          </section>
        </div>
      ) : null}
    </main>
  );
}
