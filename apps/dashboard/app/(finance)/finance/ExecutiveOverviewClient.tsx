'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BadgeCheck,
  BarChart3,
  FileBarChart,
  Landmark,
  LineChart,
  PieChart,
  Receipt,
  RefreshCw,
  Sparkles,
  TrendingUp,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import {
  executiveDestinationHref,
  executiveDrillHref,
  type ExecutiveOverviewSnapshot,
} from '@/lib/finance-intelligence/executive-overview';
import { useFinancePeriod, type FinancePeriodFilters } from './finance-period-context';
import styles from './executive-overview.module.css';

const TABS = ['Executive', 'Financial Performance', 'Budget & Forecast', 'Cash & Treasury', 'Projects', 'Risk & Compliance'] as const;
const TONES: Record<string, string> = { green: '#16a34a', red: '#ef4444', blue: '#087cff', purple: '#7c3aed', orange: '#f59e0b' };
const ICONS = {
  'Total Revenue': Wallet,
  'Operating Expenses': Receipt,
  'Gross Profit': TrendingUp,
  'Net Profit': BarChart3,
  'Budget Utilisation': PieChart,
  'Cash & Bank Balance': Landmark,
} as const;

type Props = { initial: ExecutiveOverviewSnapshot | null };

const moneyOf = (value: number | null, currency: string) => {
  if (value == null || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('en-NG', { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 2 }).format(value);
};

const stamp = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not updated';
  return date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });
};

const line = (values: number[], width: number, height: number) => {
  if (values.length < 2) return '';
  const min = Math.min(...values);
  const max = Math.max(...values);
  return values.map((value, index) => {
    const x = (index * width) / Math.max(1, values.length - 1);
    const y = height - 4 - ((value - min) / (max - min || 1)) * (height - 8);
    return `${x},${y}`;
  }).join(' ');
};

function Spark({ values, tone }: { values: number[]; tone: string }) {
  const points = line(values, 100, 36);
  if (!points) return null;
  const color = TONES[tone] || TONES.blue;
  return (
    <svg viewBox="0 0 100 36" className={styles.spark} aria-hidden="true">
      <polygon points={`0,36 ${points} 100,36`} fill={color} opacity="0.12" />
      <polyline points={points} fill="none" stroke={color} strokeWidth="1.8" />
    </svg>
  );
}

export default function ExecutiveOverviewClient({ initial }: Props) {
  const router = useRouter();
  const period = useFinancePeriod();
  const filtersRef = useRef(period.filters);
  filtersRef.current = period.filters;
  const [data, setData] = useState(initial);
  const [error, setError] = useState(initial ? '' : 'No financial data available.');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<(typeof TABS)[number]>('Executive');
  const [age, setAge] = useState<'receivables' | 'payables'>('receivables');
  const [detail, setDetail] = useState<ExecutiveOverviewSnapshot['insights'][number] | null>(null);

  const load = useCallback(async (next: FinancePeriodFilters, signal: AbortSignal) => {
    const params = new URLSearchParams({ view: 'executive', ...next });
    const response = await fetch(`/api/finance/workspace?${params.toString()}`, { cache: 'no-store', signal });
    const json = await response.json().catch(() => null);
    if (!response.ok || json?.status !== 'success') {
      throw new Error(json?.error || 'Unable to load authorised financial data.');
    }
    return json.data as ExecutiveOverviewSnapshot;
  }, []);

  const refresh = useCallback((next: FinancePeriodFilters = filtersRef.current) => {
    const controller = new AbortController();
    setBusy(true);
    setError('');
    load(next, controller.signal)
      .then((snapshot) => {
        if (!controller.signal.aborted) setData(snapshot);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Unable to load authorised financial data.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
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

  const currency = data?.currency || 'NGN';
  const money = (value: number | null) => moneyOf(value, currency);
  const go = (key: string) => {
    const href = executiveDrillHref(key);
    if (href) router.push(href);
  };
  const show = (...names: string[]) => tab === 'Executive' || names.includes(tab);

  return (
    <section className={styles.root} data-testid="executive-overview">
      <div className={styles.crumb}>
        <Link href="/finance/overview">Finance</Link>
        {' › Overview › Executive Overview'}
      </div>
      <div className={styles.heading}>
        <div className={styles.title}>
          <span className={styles.logo}><BarChart3 size={24} /></span>
          <div>
            <h1>Executive Overview</h1>
            <p>Consolidated financial performance, budget position, cash, projects and key risks.</p>
            <p className={styles.source}>{data?.source || 'Authorised finance data is loading.'}</p>
          </div>
        </div>
        <div className={styles.actions}>
          <small>{data ? `● Last updated: ${stamp(data.updated)}` : 'Data not loaded'}</small>
          <button type="button" className={styles.refresh} aria-label="Refresh" onClick={() => refresh()}>
            <RefreshCw size={16} className={busy ? styles.spin : ''} />
          </button>
          <button type="button" className={styles.ai} onClick={() => router.push(executiveDestinationHref('ai') || '/finance/ai-copilot')}>
            <Sparkles size={15} /> Ask Finance AI
          </button>
        </div>
      </div>
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
      <nav className={styles.tabs} aria-label="Executive views">
        {TABS.map((item) => (
          <button key={item} type="button" aria-pressed={tab === item} className={tab === item ? styles.active : ''} onClick={() => setTab(item)}>
            {item}
          </button>
        ))}
      </nav>
      {!data ? (
        <div role="status" className={styles.empty}>{busy ? 'Loading financial data…' : error || 'No financial data available.'}</div>
      ) : (
        <>
          <div className={styles.kpis}>
            {data.metrics.map((metric) => {
              const delta = metric.percent
                ? (metric.value == null || metric.prior == null ? null : metric.value - metric.prior)
                : (metric.value == null || metric.prior == null || !(metric.prior > 0) ? null : ((metric.value - metric.prior) / Math.abs(metric.prior)) * 100);
              const good = delta != null && (metric.lowerBetter ? delta <= 0 : delta >= 0);
              const Icon = ICONS[metric.label as keyof typeof ICONS] || BarChart3;
              const color = TONES[metric.tone] || TONES.blue;
              return (
                <button key={metric.label} type="button" className={styles.kpi} title={metric.source} onClick={() => go(metric.label)}>
                  <span className={styles.icon} style={{ color, background: `${color}14` }}><Icon size={18} /></span>
                  <div>
                    <b>{metric.label}</b>
                    <strong>{metric.percent ? (metric.value == null ? '—' : `${metric.value.toFixed(1)}%`) : money(metric.value)}</strong>
                    <em style={{ color: delta == null ? '#64748b' : good ? '#16a34a' : '#dc2626' }}>
                      {delta == null ? '—' : `${delta >= 0 ? '▲' : '▼'} ${Math.abs(delta).toFixed(1)}${metric.percent ? ' pp' : '%'}`}
                    </em>
                    <small>vs {metric.percent ? (metric.prior == null ? '—' : `${metric.prior.toFixed(1)}%`) : money(metric.prior)} (PY)</small>
                  </div>
                  <Spark values={metric.series} tone={metric.tone} />
                </button>
              );
            })}
          </div>
          <div className={styles.top}>
            {show('Financial Performance') ? <TrendPanel data={data} money={money} onOpen={() => go('trend')} /> : null}
            {show('Financial Performance') ? <BridgePanel data={data} money={money} onOpen={() => go('bridge')} /> : null}
            {show('Risk & Compliance') ? (
              <Panel title="Key Insights" onOpen={() => go('risks')}>
                <div className={styles.insights}>
                  {data.insights.length ? data.insights.map((insight) => (
                    <button key={insight.text} type="button" onClick={() => setDetail(insight)}>
                      <Sparkles size={14} color={TONES[insight.tone] || TONES.blue} />
                      <span>{insight.text}</span>
                      <span>›</span>
                    </button>
                  )) : <p className={styles.note}>No exceptions for this period.</p>}
                </div>
              </Panel>
            ) : null}
          </div>
          <div className={styles.bottom}>
            {show('Budget & Forecast') ? <BudgetPanel data={data} money={money} onOpen={() => go('budget')} /> : null}
            {show('Cash & Treasury') ? <CashPanel data={data} money={money} onOpen={() => go('cash')} /> : null}
            {show('Cash & Treasury', 'Risk & Compliance') ? (
              <Panel title="Accounts Ageing" onOpen={() => go(age)}>
                <div className={styles.toggle}>
                  {(['receivables', 'payables'] as const).map((item) => (
                    <button key={item} type="button" aria-pressed={age === item} className={age === item ? styles.active : ''} onClick={() => setAge(item)}>{item}</button>
                  ))}
                </div>
                <table className={styles.table}>
                  <tbody>
                    {data.ageing[age].map((row) => (
                      <tr key={row.label}><td>{row.label}</td><td>{money(row.value)}</td><td>—</td></tr>
                    ))}
                    <tr className={styles.total}><td>Total</td><td>{money(null)}</td><td /></tr>
                  </tbody>
                </table>
                <p className={styles.note}>Receivable and payable ageing is a Sage X3 ledger report.</p>
              </Panel>
            ) : null}
            {show('Projects') ? (
              <Panel title="Top Projects by Profitability" onOpen={() => go('projects')}>
                {data.projects.length ? (
                  <div className={styles.projects}>
                    {data.projects.map((project) => {
                      const width = Math.min(100, Math.abs(project.margin || 0));
                      return (
                        <button key={project.code} type="button" onClick={() => go(`project:${project.code}`)}>
                          <span>{project.name}</span>
                          <i className={styles.track}><i style={{ width: `${width}%`, background: (project.margin || 0) < 0 ? '#ef4444' : '#087cff' }} /></i>
                          <b>{project.margin == null ? '—' : `${project.margin.toFixed(1)}%`}</b>
                        </button>
                      );
                    })}
                  </div>
                ) : <p className={styles.note}>Profitability needs an NGN contract value. Projects without one are omitted.</p>}
              </Panel>
            ) : null}
          </div>
        </>
      )}
      <div className={styles.links}>
        {([
          ['My Work & Approvals', 'Pending approvals, exceptions and finance tasks.', 'work', BadgeCheck],
          ['Financial Modelling', 'Build and analyse financial and scenario models.', 'modelling', LineChart],
          ['Financial Analysis', 'Variance, profitability and trend analysis.', 'analysis', BarChart3],
          ['Financial Reporting', 'Financial statements and management reports.', 'reporting', FileBarChart],
          ['Ask Finance AI', 'Get insights and explanations from finance data.', 'ai', Sparkles],
        ] as Array<[string, string, string, LucideIcon]>).map(([title, description, key, Icon]) => (
          <button key={String(key)} type="button" className={styles.link} onClick={() => router.push(executiveDestinationHref(String(key)) || '/finance/overview')}>
            <Icon size={22} color="#0866ee" />
            <div><b>{String(title)}</b><small>{String(description)}</small></div>
            {key === 'work' && (data?.pendingApprovals || 0) > 0 ? <span className={styles.badge}>{data?.pendingApprovals}</span> : null}
          </button>
        ))}
      </div>
      {detail ? (
        <div className={styles.overlay} onClick={() => setDetail(null)}>
          <section className={styles.dialog} role="dialog" aria-modal="true" aria-label="Insight detail" onClick={(event) => event.stopPropagation()}>
            <button type="button" onClick={() => setDetail(null)}>Close ×</button>
            <h2>Financial insight</h2>
            <p>{detail.detail}</p>
            <small>Requires human review.</small>
            <div><Link href={detail.href}>Open the related report</Link></div>
          </section>
        </div>
      ) : null}
    </section>
  );
}

function Panel({ title, onOpen, children }: { title: string; onOpen: () => void; children: ReactNode }) {
  return (
    <section className={styles.panel}>
      <header>
        <h2>{title}</h2>
        <button type="button" aria-label={`View ${title}`} onClick={onOpen}>···</button>
      </header>
      {children}
    </section>
  );
}

function TrendPanel({ data, money, onOpen }: { data: ExecutiveOverviewSnapshot; money: (value: number | null) => string; onOpen: () => void }) {
  const rows = data.trend;
  const values = rows.flatMap((row) => [row.expense]).filter((value): value is number => value != null);
  const max = Math.max(1, ...values);
  const min = Math.min(0, ...values);
  const y = (value: number) => 145 - ((value - min) / (max - min || 1)) * 125;
  const x = (index: number) => 58 + (index * 340) / Math.max(1, rows.length - 1);
  return (
    <Panel title="Revenue vs Expenditure Trend" onOpen={onOpen}>
      <div className={styles.legend}><span><i style={{ background: '#087cff' }} />Revenue</span><span><i style={{ background: '#9333ea' }} />Operating expenses</span></div>
      <svg className={styles.chart} viewBox="0 0 420 174" role="img" aria-label="Revenue and expenditure trend">
        {[0, 1, 2, 3, 4].map((index) => (
          <g key={index}>
            <line x1="58" x2="398" y1={20 + index * 31.25} y2={20 + index * 31.25} stroke="#dce5f0" />
            <text x="3" y={24 + index * 31.25}>{money(max - (index * (max - min)) / 4)}</text>
          </g>
        ))}
        {rows.some((row) => row.expense != null) ? (
          <g>
            <polyline points={rows.map((row, index) => `${x(index)},${y(row.expense || 0)}`).join(' ')} fill="none" stroke="#9333ea" strokeWidth="2" />
            {rows.map((row, index) => <circle key={row.label} cx={x(index)} cy={y(row.expense || 0)} r="3" fill="white" stroke="#9333ea"><title>{`${row.label}: ${money(row.expense)}`}</title></circle>)}
          </g>
        ) : null}
        {rows.map((row, index) => <text key={row.label} x={x(index)} y="162" textAnchor="middle">{row.label}</text>)}
      </svg>
      <p className={styles.note}>Revenue stays blank until Sage X3 balances are connected. The expense line is live.</p>
    </Panel>
  );
}

function BridgePanel({ data, money, onOpen }: { data: ExecutiveOverviewSnapshot; money: (value: number | null) => string; onOpen: () => void }) {
  return (
    <Panel title={`Profit & Loss Bridge (${data.filters.period})`} onOpen={onOpen}>
      {data.bridgeReady ? <Waterfall rows={data.bridge} money={money} /> : (
        <dl className={styles.lines}>
          {data.bridge.map((row) => (
            <div key={row.label}><dt>{row.label}</dt><dd>{money(row.value)}</dd></div>
          ))}
        </dl>
      )}
      {!data.bridgeReady ? <p className={styles.note}>The waterfall opens when every statement movement is known. Operating expenses are signed as a deduction.</p> : null}
    </Panel>
  );
}

function Waterfall({ rows, money }: { rows: ExecutiveOverviewSnapshot['bridge']; money: (value: number | null) => string }) {
  let running = 0;
  const bars = rows.map((row) => {
    const value = row.value || 0;
    const start = row.total ? 0 : running;
    const end = row.total ? value : running + value;
    running = end;
    return { ...row, start, end, value };
  });
  const min = Math.min(0, ...bars.flatMap((bar) => [bar.start, bar.end]));
  const max = Math.max(1, ...bars.flatMap((bar) => [bar.start, bar.end]));
  const y = (value: number) => 145 - ((value - min) / (max - min)) * 115;
  const width = 350 / Math.max(1, bars.length);
  return (
    <svg className={styles.chart} viewBox="0 0 420 174" role="img" aria-label="Profit and loss waterfall">
      {bars.map((bar, index) => (
        <g key={bar.label}>
          <rect x={48 + index * width} y={Math.min(y(bar.start), y(bar.end))} width={width * 0.72} height={Math.max(1, Math.abs(y(bar.start) - y(bar.end)))} rx="3" fill={bar.total ? '#087cff' : bar.value < 0 ? '#ef4444' : '#16a34a'} />
          <text x={48 + index * width + width * 0.36} y={Math.min(y(bar.start), y(bar.end)) - 4} textAnchor="middle">{money(bar.value)}</text>
          <text x={48 + index * width + width * 0.36} y="164" textAnchor="middle" fontSize="8">{bar.label}</text>
        </g>
      ))}
    </svg>
  );
}

function BudgetPanel({ data, money, onOpen }: { data: ExecutiveOverviewSnapshot; money: (value: number | null) => string; onOpen: () => void }) {
  const plan = data.budget.plan;
  const actual = data.budget.actual;
  const ratio = plan && actual != null && plan > 0 ? (actual / plan) * 100 : null;
  const ring = ratio == null ? 0 : Math.max(0, Math.min(100, ratio));
  const variance = plan != null && actual != null ? plan - actual : null;
  return (
    <Panel title="Budget Performance" onOpen={onOpen}>
      <div className={styles.budget}>
        <div className={styles.donut} style={{ background: `conic-gradient(#0866ee ${ring}%, #e2e8f5 0)` }}>
          <div><strong>{ratio == null ? '—' : `${ratio.toFixed(1)}%`}</strong><small>Utilisation</small></div>
        </div>
        <dl>
          {[['Actual', actual], ['Budget', plan], ['Variance', variance], ['Forecast', data.budget.forecast]].map(([label, value]) => (
            <div key={String(label)}><dt>{String(label)}</dt><dd>{money(typeof value === 'number' ? value : null)}</dd></div>
          ))}
        </dl>
      </div>
    </Panel>
  );
}

function CashPanel({ data, money, onOpen }: { data: ExecutiveOverviewSnapshot; money: (value: number | null) => string; onOpen: () => void }) {
  const net = data.cash.inflow != null && data.cash.outflow != null ? data.cash.inflow - data.cash.outflow : null;
  const rows = data.cash.history;
  const max = Math.max(1, ...rows.map((row) => row.outflow || 0));
  const width = 280 / Math.max(1, rows.length);
  return (
    <Panel title="Cash Flow Position" onOpen={onOpen}>
      <div className={styles.cash}>
        <div className={styles.in}><b>{money(data.cash.inflow)}</b><small>Inflow</small></div>
        <div className={styles.out}><b>{money(data.cash.outflow)}</b><small>Outflow</small></div>
        <div className={styles.net}><b>{money(net)}</b><small>Net cash flow</small></div>
      </div>
      <svg className={styles.chart} viewBox="0 0 300 110" role="img" aria-label="Cash outflow history">
        {rows.map((row, index) => (
          <g key={row.label}>
            <rect x={16 + index * width} y={78 - ((row.outflow || 0) / max) * 64} width={Math.max(6, width * 0.45)} height={((row.outflow || 0) / max) * 64} fill="#f87171" rx="2">
              <title>{`${row.label}: ${money(row.outflow)}`}</title>
            </rect>
            <text x={16 + index * width + width * 0.2} y="96" textAnchor="middle">{row.label}</text>
          </g>
        ))}
      </svg>
      <p className={styles.note}>Outflows are payments marked paid. Inflows and the bank balance come from Sage X3.</p>
    </Panel>
  );
}
