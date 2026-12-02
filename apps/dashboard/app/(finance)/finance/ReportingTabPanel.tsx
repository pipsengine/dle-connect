'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { reportingTabCatalogue, type ReportingTabId, type ReportingTabSnapshot } from '@/lib/finance-intelligence/reporting-tabs';
import type { FinancePeriodFilters } from './finance-period-context';

const COLORS = ['#0878f9', '#10b981', '#f5a900', '#f97316', '#9333ea', '#ef426f'];

const stamp = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not updated';
  return date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });
};

const Spark = ({ values, color }: { values: number[]; color: string }) => {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const points = values.map((value, index) => `${(index * 100) / Math.max(1, values.length - 1)},${38 - ((value - min) / (max - min || 1)) * 34}`).join(' ');
  return <svg viewBox="0 0 100 40" className="fr-spark" aria-hidden="true"><polyline fill="none" stroke={color} strokeWidth="2.4" points={points} /></svg>;
};

const Graph = ({ panel }: { panel: ReportingTabSnapshot['panels'][number] }) => {
  const series = panel.series.map((item) => ({ ...item, value: item.value || 0 }));
  const total = series.reduce((sum, item) => sum + Math.max(0, item.value), 0);
  const max = Math.max(1, ...series.map((item) => Math.abs(item.value)));
  let offset = 0;
  return (
    <section className="fr-card">
      <h3>{panel.title}</h3>
      {panel.kind === 'note' ? <p className="fr-note">{panel.note}</p> : null}
      {panel.kind === 'donut' ? (
        <div className="fr-donut">
          <svg viewBox="0 0 120 120" role="img" aria-label={panel.title}>
            <circle cx="60" cy="60" r="45" fill="none" stroke="#e5edf6" strokeWidth="18" />
            {series.map((item, index) => {
              const length = Math.max(0, item.value) / (total || 1) * 282.74;
              const start = offset;
              offset += length;
              return <circle key={item.label} cx="60" cy="60" r="45" fill="none" stroke={COLORS[index % COLORS.length]} strokeWidth="18" strokeDasharray={`${length} ${282.74 - length}`} strokeDashoffset={-start} transform="rotate(-90 60 60)"><title>{`${item.label}: ${item.value}`}</title></circle>;
            })}
            <text x="60" y="65" textAnchor="middle" fontSize="20" fontWeight="700">{total.toLocaleString('en-NG')}</text>
          </svg>
          <div>{series.map((item, index) => <div className="fr-legend" key={item.label}><i style={{ background: COLORS[index % COLORS.length] }} />{item.label}<b>{item.value.toLocaleString('en-NG')}</b></div>)}</div>
        </div>
      ) : null}
      {panel.kind === 'list' ? series.map((item) => <div className="fr-legend" key={item.label}>{item.label}<b>{item.value.toLocaleString('en-NG')}</b></div>) : null}
      {panel.kind === 'bar' || panel.kind === 'line' ? (
        <svg className="fr-chart" viewBox="0 0 440 170" role="img" aria-label={panel.title}>
          {[0, 1, 2, 3].map((index) => <line key={index} x1="30" x2="430" y1={15 + index * 40} y2={15 + index * 40} stroke="#e5eaf2" />)}
          {series.map((item, index) => {
            const width = 390 / Math.max(1, series.length);
            const height = Math.abs(item.value) / max * 110;
            return (
              <g key={item.label}>
                {panel.kind === 'bar' ? <rect x={35 + index * width} y={135 - height} width={width * 0.65} height={height} rx="4" fill={COLORS[0]}><title>{`${item.label}: ${item.value}`}</title></rect> : null}
                <text x={35 + index * width + width * 0.32} y="158" textAnchor="middle" fontSize="9">{item.label.split(' ')[0]}</text>
              </g>
            );
          })}
          {panel.kind === 'line' ? <polyline fill="none" stroke={COLORS[0]} strokeWidth="3" points={series.map((item, index) => `${35 + index * 390 / Math.max(1, series.length)},${135 - item.value / max * 110}`).join(' ')} /> : null}
        </svg>
      ) : null}
    </section>
  );
};

export default function ReportingTabPanel({ tab, filters }: { tab: ReportingTabId; filters: FinancePeriodFilters }) {
  const router = useRouter();
  const [data, setData] = useState<ReportingTabSnapshot | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [modal, setModal] = useState<{ action: string; id?: string } | null>(null);
  const [name, setName] = useState('');
  const [frequency, setFrequency] = useState('Monthly');
  const [date, setDate] = useState('');
  const [recipient, setRecipient] = useState('');
  const [reportId, setReportId] = useState('');
  const [busy, setBusy] = useState(false);
  const catalogue = reportingTabCatalogue(tab === 'schedules' ? 'statements' : tab);
  const packTypes = reportingTabCatalogue('packs');

  const load = useCallback(async (signal: AbortSignal) => {
    const params = new URLSearchParams({ view: 'reporting-tab', tab, ...filters });
    const response = await fetch(`/api/finance/workspace?${params.toString()}`, { cache: 'no-store', signal });
    const json = await response.json().catch(() => null);
    if (!response.ok || json?.status !== 'success') throw new Error(json?.error || 'Unable to load this reporting tab.');
    return json.data as ReportingTabSnapshot;
  }, [filters, tab]);

  const refresh = useCallback(() => {
    const controller = new AbortController();
    setLoading(true);
    load(controller.signal)
      .then((snapshot) => { if (!controller.signal.aborted) setData(snapshot); })
      .catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Unable to load this reporting tab.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [load]);

  useEffect(() => refresh(), [refresh]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const rows = (data?.rows || []).filter((row) => (`${row.name} ${row.category} ${row.description}`).toLowerCase().includes(query.toLowerCase()) && (!status || row.status === status));
  const needsReport = Boolean(modal && /generate|sign-off|approve/i.test(modal.action) && !modal.id);
  const needsPack = Boolean(modal && /pack/i.test(modal.action));
  const needsSchedule = Boolean(modal && /schedule|edit/i.test(modal.action));
  const readOnly = Boolean(modal && /preview|history|compare|drill/i.test(modal.action));

  const confirm = async () => {
    if (!modal || readOnly) {
      setModal(null);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/finance/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          view: 'reporting-tab',
          tab,
          action: modal.action,
          id: modal.id,
          values: { name, frequency, date, recipient, reportId: reportId || modal.id || '' },
          ...filters,
        }),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok || json?.status !== 'success') throw new Error(json?.error || 'The finance register rejected that change.');
      setData(json.data as ReportingTabSnapshot);
      setModal(null);
      setName('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The finance register rejected that change.');
    } finally {
      setBusy(false);
    }
  };

  const download = async (id?: string, format = 'xlsx') => {
    setError('');
    try {
      const params = new URLSearchParams({ view: 'reporting-tab-export', id: id || 'register', format, tab, ...filters });
      const response = await fetch(`/api/finance/workspace?${params.toString()}`, { cache: 'no-store' });
      if (!response.ok) {
        const json = await response.json().catch(() => null);
        throw new Error(json?.error || 'Export failed');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const match = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '');
      link.href = url;
      link.download = match?.[1] || `${tab}.${format}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Export failed');
    }
  };

  const open = (action: string, id?: string) => {
    if (action.startsWith('export:')) {
      download(id, action.split(':')[1]);
      return;
    }
    setReportId(id || '');
    setModal({ action, id });
  };

  return (
    <section className="fr-root" data-testid={`reporting-tab-${tab}`}>
      <div className="fr-head">
        <div>
          <h2>{data?.title || 'Reporting'}</h2>
          <p>{data?.description}</p>
          <small>{data?.source}</small>
        </div>
        <div className="fr-tools">
          <small>{data ? `Last updated ${stamp(data.updated)}` : loading ? 'Loading…' : 'Not loaded'}</small>
          <button type="button" onClick={() => refresh()}>Refresh</button>
          <button type="button" className="fr-primary" onClick={() => open(data?.primary || 'Generate')}>{data?.primary || 'Generate'}</button>
        </div>
      </div>
      {error ? <p role="alert" className="fr-error">{error}</p> : null}
      {!data && !error ? <p role="status">Loading authorised reporting data…</p> : null}
      {data ? (
        <>
          <div className="fr-kpis">
            {data.metrics.map((item, index) => (
              <section className="fr-card fr-metric" key={item.label}>
                <span className="fr-symbol" style={{ color: COLORS[item.tone % COLORS.length] }}>▣</span>
                <div><small>{item.label}</small><strong>{item.value}</strong><small style={{ color: COLORS[item.tone % COLORS.length] }}>{item.change}</small></div>
                <Spark values={item.trend} color={COLORS[index % COLORS.length]} />
              </section>
            ))}
          </div>
          <div className="fr-panels">
            {data.panels.map((panel) => <Graph key={panel.title} panel={panel} />)}
            <section className="fr-card">
              <h3>Key insights</h3>
              {data.insights.map((insight) => <p className="fr-insight" key={insight}>{insight}</p>)}
            </section>
          </div>
          <section className="fr-card">
            <div className="fr-tablehead">
              <h3>{tab === 'schedules' ? 'Report schedule list' : tab === 'packs' ? 'Recent reporting packs' : `${data.title} catalogue`}</h3>
              <div className="fr-tools">
                <input aria-label="Search reports" placeholder="Search reports…" value={query} onChange={(event) => setQuery(event.target.value)} />
                <select aria-label="Filter status" value={status} onChange={(event) => setStatus(event.target.value)}>
                  <option value="">All statuses</option>
                  {[...new Set(data.rows.map((row) => row.status))].map((item) => <option key={item}>{item}</option>)}
                </select>
                <button type="button" disabled={!rows[0]} onClick={() => { if (rows[0]) download(rows[0].id); }}>Export</button>
              </div>
            </div>
            <div className="fr-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>{tab === 'packs' ? 'Type' : 'Category'}</th>
                    {tab === 'schedules' ? <th>Frequency</th> : <th>Period</th>}
                    <th>{tab === 'schedules' ? 'Next run' : 'Last generated'}</th>
                    {tab === 'schedules' ? <th>Last run</th> : null}
                    <th>Status</th>
                    {tab === 'statements' ? <th>Version</th> : null}
                    {tab === 'statements' ? <th>Approved by</th> : null}
                    {tab === 'schedules' ? <th>Recipients</th> : null}
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td><button type="button" className="fr-link" onClick={() => open('Preview', row.id)}>{row.name}</button><small>{row.description}</small></td>
                      <td>{row.category}</td>
                      <td>{tab === 'schedules' ? row.frequency : row.period}</td>
                      <td>{tab === 'schedules' ? row.nextRun : row.updated}</td>
                      {tab === 'schedules' ? <td>{row.lastRun}</td> : null}
                      <td><span className={`fr-badge ${/approved|active|completed|generated/i.test(row.status) ? 'good' : /failed|rejected/i.test(row.status) ? 'bad' : 'wait'}`}>{row.status}</span></td>
                      {tab === 'statements' ? <td>{row.version}</td> : null}
                      {tab === 'statements' ? <td>{row.approvedBy}</td> : null}
                      {tab === 'schedules' ? <td>{row.recipients}</td> : null}
                      <td>
                        <select aria-label={`Actions for ${row.name}`} value="" onChange={(event) => open(event.target.value, row.id)}>
                          <option value="" disabled>Actions</option>
                          {tab === 'schedules'
                            ? ['Run now', 'Edit', 'Pause / Resume', 'History'].map((action) => <option key={action}>{action}</option>)
                            : ['Preview', 'Generate', 'Compare', 'Submit for sign-off', ...(row.status === 'In Review' ? ['Approve'] : []), 'History'].map((action) => <option key={action}>{action}</option>)}
                          {['pdf', 'xlsx', 'pptx'].map((format) => <option key={format} value={`export:${format}`}>Export {format.toUpperCase()}</option>)}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!rows.length ? <p className="fr-empty">No matching records in the finance register.</p> : null}
            </div>
          </section>
          <div className="fr-shortcuts">
            {data.shortcuts.map((shortcut) => (
              <button key={shortcut.label} type="button" onClick={() => router.push(shortcut.href)}>
                <span className="fr-symbol">▤</span><b>{shortcut.label}</b><span>›</span>
              </button>
            ))}
          </div>
        </>
      ) : null}
      {modal ? (
        <div className="fr-overlay">
          <section className="fr-dialog" role="dialog" aria-modal="true" aria-label={modal.action}>
            <h2>{modal.action}</h2>
            {readOnly ? <p>{data?.rows.find((row) => row.id === modal.id)?.description || 'Opens the stored register row. Ledger amounts are not invented.'}</p> : null}
            <form onSubmit={(event) => { event.preventDefault(); confirm(); }}>
              {needsReport ? (
                <label>Report
                  <select aria-label="Report" value={reportId} onChange={(event) => setReportId(event.target.value)}>
                    <option value="">Choose a report</option>
                    {catalogue.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>
              ) : null}
              {needsPack ? (
                <label>Pack type
                  <select aria-label="Pack type" value={reportId} onChange={(event) => setReportId(event.target.value)}>
                    <option value="">Choose a pack type</option>
                    {packTypes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>
              ) : null}
              {!readOnly ? <label>Name or comment<input value={name} onChange={(event) => setName(event.target.value)} /></label> : null}
              {needsSchedule ? (
                <>
                  <label>Frequency
                    <select aria-label="Frequency" value={frequency} onChange={(event) => setFrequency(event.target.value)}>
                      {['Daily', 'Weekly', 'Monthly', 'Quarterly', 'Annual'].map((item) => <option key={item}>{item}</option>)}
                    </select>
                  </label>
                  <label>Next run (Lagos time)<input type="datetime-local" value={date} onChange={(event) => setDate(event.target.value)} /></label>
                  <label>Recipient group<input value={recipient} onChange={(event) => setRecipient(event.target.value)} /></label>
                  <label>Linked report
                    <select aria-label="Linked report" value={reportId} onChange={(event) => setReportId(event.target.value)}>
                      <option value="">No linked report</option>
                      {reportingTabCatalogue('schedules').map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select>
                  </label>
                </>
              ) : null}
              <div className="fr-tools">
                <button type="button" onClick={() => setModal(null)}>Cancel</button>
                <button className="fr-primary" disabled={busy}>{busy ? 'Saving…' : readOnly ? 'Close' : 'Save to finance register'}</button>
              </div>
            </form>
          </section>
        </div>
      ) : null}
    </section>
  );
}
