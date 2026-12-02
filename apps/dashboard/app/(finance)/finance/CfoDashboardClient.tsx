'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  CircleDollarSign,
  Coins,
  CreditCard,
  FileBarChart2,
  FileText,
  Landmark,
  PieChart,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Upload,
  XCircle,
} from 'lucide-react';
import { Cell, Pie, PieChart as RechartsPieChart, ResponsiveContainer } from 'recharts';
import {
  emptyCommandCentre,
  type FinanceCommandCentreKpi,
  type FinanceCommandCentreSnapshot,
} from '@/lib/finance-intelligence/command-centre';
import { compactNaira } from '@/lib/projects-engineering/format';
import styles from './cfo-dashboard.module.css';

type Tone = 'blue' | 'green' | 'purple' | 'orange' | 'teal' | 'red' | 'amber';

const POLL_MS = 20_000;
const EXPENSE_TONES: Tone[] = ['red', 'purple', 'green', 'blue', 'orange', 'amber', 'teal'];

const toneClass = (tone: Tone) => styles[`tone_${tone}`];

const fmtSync = (iso: string | null | undefined) => {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', {
    timeZone: 'Africa/Lagos',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const fmtWhen = (iso: string) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { date: '—', time: '' };
  return {
    date: date.toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: '2-digit', month: 'short', year: 'numeric' }),
    time: date.toLocaleTimeString('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit' }),
  };
};

const moneyOrDash = (value: number | null | undefined) => (value == null ? '—' : compactNaira(value));

const signedMoney = (value: number) => {
  const text = compactNaira(Math.abs(value));
  return value < 0 ? `(${text})` : text;
};

const kpiIcon = (id: string) => {
  if (id === 'gross-profit') return <PieChart size={21} />;
  if (id === 'net-profit') return <Coins size={21} />;
  if (id === 'opex') return <Landmark size={21} />;
  if (id === 'cash') return <Banknote size={21} />;
  if (id === 'budget') return <FileBarChart2 size={21} />;
  if (id === 'commitments') return <FileText size={21} />;
  return <TrendingUp size={21} />;
};

const kpiTone = (id: string): Tone => {
  if (id === 'gross-profit') return 'green';
  if (id === 'net-profit') return 'purple';
  if (id === 'opex') return 'orange';
  if (id === 'cash') return 'teal';
  if (id === 'commitments') return 'red';
  return 'blue';
};

function KpiCard({ item }: { item: FinanceCommandCentreKpi }) {
  const favourable = item.deltaPct == null
    ? true
    : item.increaseIsFavourable ? item.deltaPct >= 0 : item.deltaPct <= 0;
  return (
    <div className={styles.kpiCard}>
      <div className={`${styles.kpiIcon} ${toneClass(kpiTone(item.id))}`}>{kpiIcon(item.id)}</div>
      <div className={styles.kpiBody}>
        <div className={styles.kpiLabel}>{item.label}</div>
        <div className={styles.kpiValue}>{item.valueKnown ? compactNaira(item.value) : '—'}</div>
        {item.progress != null ? (
          <>
            <div className={styles.progressTrack}>
              <div className={styles.progressBar} style={{ width: `${Math.min(100, Math.max(0, item.progress))}%` }} />
            </div>
            <div className={styles.kpiSubtext}>Utilised: {item.progress.toFixed(1)}%</div>
          </>
        ) : item.deltaPct != null ? (
          <div className={`${styles.kpiTrend} ${favourable ? styles.positive : styles.negative}`}>
            {(item.deltaPct ?? 0) < 0 ? <ArrowDownRight size={14} /> : <ArrowUpRight size={14} />}
            <span>{Math.abs(item.deltaPct).toFixed(1)}%</span>
            <span className={styles.muted}>vs LY</span>
          </div>
        ) : (
          <div className={styles.kpiSubtext}>{item.subtitle}</div>
        )}
      </div>
    </div>
  );
}

function Selector({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.selector}>
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
      </div>
    </div>
  );
}

function CardLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className={styles.cardLink}>
      <span>{children}</span>
      <ChevronRight size={16} />
    </Link>
  );
}

function BudgetPerformance({ budget }: { budget: FinanceCommandCentreSnapshot['budget'] }) {
  const hasBudget = budget.total > 0;
  const data = hasBudget
    ? [
      { name: 'Utilised', value: Math.min(budget.spent, budget.total) || 0.0001 },
      { name: 'Available', value: Math.max(budget.available, 0) },
    ]
    : [{ name: 'None', value: 1 }];
  const colors = hasBudget ? ['#1677ff', '#18a87a'] : ['#e2e8f0'];

  return (
    <section className={styles.card}>
      <div className={styles.cardHeader}>
        <h2>Budget Performance (YTD)</h2>
        <span className={styles.scopeLabel}>All Departments</span>
      </div>

      <div className={styles.budgetContent}>
        <div className={styles.budgetChart}>
          <div className={styles.donutWrap}>
            <ResponsiveContainer width="100%" height={180}>
              <RechartsPieChart>
                <Pie data={data} dataKey="value" innerRadius={58} outerRadius={78} startAngle={90} endAngle={-270} paddingAngle={1} stroke="none">
                  {data.map((_, index) => (
                    <Cell key={index} fill={colors[index % colors.length]} />
                  ))}
                </Pie>
              </RechartsPieChart>
            </ResponsiveContainer>
            <div className={styles.donutLabel}>
              <strong>{budget.total > 0 ? `${budget.utilisedPct.toFixed(1)}%` : '—'}</strong>
              <span>Budget Utilised</span>
            </div>
          </div>

          <div className={styles.budgetLegend}>
            <div>
              <span className={`${styles.legendDot} ${styles.blueDot}`} />
              <strong>{compactNaira(budget.spent)}</strong>
              <small>Actual / Committed</small>
            </div>
            <div>
              <span className={`${styles.legendDot} ${styles.greenDot}`} />
              <strong>{compactNaira(budget.available)}</strong>
              <small>Budget Available</small>
            </div>
            <div>
              <span className={`${styles.legendDot} ${styles.greyDot}`} />
              <strong>{compactNaira(budget.total)}</strong>
              <small>Total Budget</small>
            </div>
          </div>
        </div>

        <div className={styles.budgetTableWrap}>
          <div className={styles.tableTitle}>Budget vs Actual</div>
          <table className={styles.compactTable}>
            <thead>
              <tr>
                <th />
                <th>Budget</th>
                <th>Actual</th>
                <th>Variance</th>
                <th>% Var</th>
              </tr>
            </thead>
            <tbody>
              {budget.rows.map((row) => (
                <tr key={row.name}>
                  <td>{row.name}</td>
                  <td>{moneyOrDash(row.budget)}</td>
                  <td>{moneyOrDash(row.actual)}</td>
                  <td className={row.variance == null ? undefined : row.variance >= 0 ? styles.positive : styles.negative}>
                    {row.variance == null ? '—' : signedMoney(row.variance)}
                  </td>
                  <td className={row.percent == null ? undefined : row.percent >= 0 ? styles.positive : styles.negative}>
                    {row.percent == null ? '—' : `${row.percent.toFixed(1)}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className={styles.emptyNote}>{budget.note}</p>
        </div>
      </div>

      <CardLink href="/finance/reporting/management">View budget vs actual report</CardLink>
    </section>
  );
}

function OperatingExpenses({ expenses }: { expenses: FinanceCommandCentreSnapshot['expenses'] }) {
  return (
    <section className={styles.card}>
      <div className={styles.cardHeader}>
        <div>
          <h2>Top Operating Expenses (YTD)</h2>
          <span className={styles.smallMuted}>NGN</span>
        </div>
        <Link href="/finance/analysis/performance" className={styles.textButton}>View all</Link>
      </div>

      <div className={styles.expenseHeader}>
        <span>Expense Category</span>
        <span>Actual</span>
        <span>% of Total</span>
        <span>vs LY</span>
      </div>

      {expenses.length ? (
        <div className={styles.expenseList}>
          {expenses.map((item, index) => (
            <div className={styles.expenseRow} key={item.category}>
              <div className={styles.expenseName}>
                <span className={`${styles.expenseIcon} ${toneClass(EXPENSE_TONES[index % EXPENSE_TONES.length])}`}>
                  <CircleDollarSign size={14} />
                </span>
                {item.category}
              </div>
              <strong>{compactNaira(item.actual)}</strong>
              <span>{item.share.toFixed(1)}%</span>
              <span className={item.change == null ? styles.muted : item.change >= 0 ? styles.positive : styles.negative}>
                {item.change == null ? '—' : `${item.change >= 0 ? '↑' : '↓'} ${Math.abs(item.change).toFixed(1)}%`}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className={styles.emptyNote}>No disbursed expenses or posted payroll in this financial year.</p>
      )}

      <CardLink href="/finance/analysis/performance">View cost analysis report</CardLink>
    </section>
  );
}

function CashFlowSummary({ lines }: { lines: FinanceCommandCentreSnapshot['cashFlow'] }) {
  return (
    <section className={styles.card}>
      <div className={styles.cardHeader}>
        <h2>Cash Flow Summary (YTD)</h2>
      </div>
      <div className={styles.cashList}>
        {lines.map((item) => (
          <div className={styles.cashRow} key={item.label}>
            <span>{item.label}</span>
            <strong className={item.amount == null || item.tone === 'neutral' ? undefined : styles[item.tone]}>
              {moneyOrDash(item.amount)}
            </strong>
          </div>
        ))}
      </div>
      <p className={styles.emptyNote}>Outflows are payments marked paid. Inflows and bank balances follow Sage X3.</p>
      <CardLink href="/finance/reporting/statements">View cash flow statement</CardLink>
    </section>
  );
}

function ProjectPerformanceTable({ projects }: { projects: FinanceCommandCentreSnapshot['projects'] }) {
  return (
    <section className={styles.card}>
      <div className={styles.cardHeader}>
        <div>
          <h2>Project Performance (YTD)</h2>
          <span className={styles.smallMuted}>NGN</span>
        </div>
        <div className={styles.headerActions}>
          <span className={styles.scopeLabel}>All Projects</span>
          <Link href="/finance/reporting/management" className={styles.textButton}>View all</Link>
        </div>
      </div>

      <div className={styles.tableScroll}>
        <table className={styles.projectTable}>
          <thead>
            <tr>
              <th>Project</th>
              <th>Contract Value</th>
              <th>Budget</th>
              <th>Actual Cost</th>
              <th>Commitments</th>
              <th>Forecast Cost</th>
              <th>Variance</th>
              <th>Revenue</th>
              <th>Gross Margin</th>
              <th>Margin %</th>
              <th>Health</th>
            </tr>
          </thead>
          <tbody>
            {projects.length ? projects.map((project) => (
              <tr key={project.project}>
                <td>
                  <div className={styles.projectName}>
                    <span className={`${styles.healthDot} ${
                      project.health === 'On Track' ? styles.healthGreen : project.health === 'At Risk' ? styles.healthAmber : styles.healthRed
                    }`} />
                    <div>
                      <strong>{project.project}</strong>
                      <span>{project.name}</span>
                    </div>
                  </div>
                </td>
                <td>{compactNaira(project.contractValue)}</td>
                <td>{compactNaira(project.budget)}</td>
                <td>{compactNaira(project.actualCost)}</td>
                <td>{compactNaira(project.commitments)}</td>
                <td>{compactNaira(project.forecastCost)}</td>
                <td className={project.variance >= 0 ? styles.positive : styles.negative}>{signedMoney(project.variance)}</td>
                <td>—</td>
                <td>—</td>
                <td>—</td>
                <td>
                  <span className={`${styles.statusPill} ${
                    project.health === 'On Track' ? styles.statusGreen : project.health === 'At Risk' ? styles.statusAmber : styles.statusRed
                  }`}>{project.health}</span>
                </td>
              </tr>
            )) : (
              <tr>
                <td colSpan={11}>No active projects in Projects & Engineering.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <CardLink href="/finance/reporting/management">View full project performance report</CardLink>
    </section>
  );
}

function RecentActivity({ activities }: { activities: FinanceCommandCentreSnapshot['activities'] }) {
  const iconMap = {
    success: <CheckCircle2 size={15} />,
    warning: <CalendarDays size={15} />,
    info: <FileText size={15} />,
    danger: <XCircle size={15} />,
    purple: <CreditCard size={15} />,
  };

  return (
    <section className={styles.card}>
      <div className={styles.cardHeader}>
        <h2>Recent Activities</h2>
        <Link href="/finance/approvals" className={styles.textButton}>View all</Link>
      </div>
      {activities.length ? (
        <div className={styles.activityList}>
          {activities.map((item) => {
            const when = fmtWhen(item.at);
            return (
              <div className={styles.activityRow} key={`${item.reference}-${item.at}-${item.title}`}>
                <div className={`${styles.activityIcon} ${styles[`activity_${item.type}`]}`}>{iconMap[item.type]}</div>
                <div className={styles.activityText}>
                  <strong>{item.title}</strong>
                  {item.reference ? <span>{item.reference}</span> : null}
                </div>
                <div className={styles.activityDate}>
                  <span>{when.date}</span>
                  <span>{when.time}</span>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <p className={styles.emptyNote}>No payment activity yet.</p>
      )}
    </section>
  );
}

function Alerts({ alerts }: { alerts: FinanceCommandCentreSnapshot['alerts'] }) {
  const icons = {
    red: <AlertTriangle size={20} />,
    orange: <CircleDollarSign size={20} />,
    amber: <CalendarDays size={20} />,
    blue: <ShieldCheck size={20} />,
  };
  return (
    <section className={styles.card}>
      <div className={styles.cardHeader}>
        <h2>Alerts & Notifications</h2>
      </div>
      {alerts.length ? (
        <div className={styles.alertGrid}>
          {alerts.map((alert) => (
            <div className={`${styles.alertCard} ${styles[`alert_${alert.tone}`]}`} key={alert.id}>
              <div className={styles.alertIcon}>{icons[alert.tone]}</div>
              <div>
                <strong>{alert.title}</strong>
                <span>{alert.description}</span>
                <Link href={alert.href}>{alert.action} →</Link>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className={styles.emptyNote}>No open alerts.</p>
      )}
    </section>
  );
}

function QuickActions() {
  const actions = [
    { label: 'Approve Payments', href: '/finance/approvals/inbox', icon: <CheckCircle2 size={20} />, tone: 'green' as Tone },
    { label: 'Budget Transfer', href: '/finance/reporting/management', icon: <TrendingUp size={20} />, tone: 'orange' as Tone },
    { label: 'Generate Report', href: '/finance/reporting/builder/report-builder', icon: <FileText size={20} />, tone: 'blue' as Tone },
    { label: 'Cash Forecast', href: '/finance/approvals/treasury', icon: <BarChart3 size={20} />, tone: 'purple' as Tone },
    { label: 'Upload Document', href: '/finance/approvals/payments', icon: <Upload size={20} />, tone: 'green' as Tone },
  ];

  return (
    <section className={styles.card}>
      <div className={styles.cardHeader}>
        <h2>Quick Actions</h2>
      </div>
      <div className={styles.quickGrid}>
        {actions.map((item) => (
          <Link href={item.href} className={styles.quickAction} key={item.label}>
            <span className={`${styles.quickIcon} ${toneClass(item.tone)}`}>{item.icon}</span>
            <span>{item.label}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

export default function CfoDashboardClient({
  snapshot,
}: {
  snapshot: FinanceCommandCentreSnapshot | null;
}) {
  const [live, setLive] = useState<FinanceCommandCentreSnapshot>(() => snapshot || emptyCommandCentre());
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const inflight = useRef(false);

  const reload = useCallback(async (manual = false) => {
    if (inflight.current) return;
    inflight.current = true;
    if (manual) setRefreshing(true);
    try {
      const response = await fetch('/api/finance/workspace?view=command-centre', {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      const json = await response.json() as { status?: string; data?: FinanceCommandCentreSnapshot };
      if (!response.ok || json.status !== 'success' || !json.data?.generatedAt) {
        throw new Error('Refresh failed');
      }
      setLive(json.data);
      setRefreshError('');
    } catch {
      setRefreshError('Could not refresh. Showing the last snapshot.');
    } finally {
      inflight.current = false;
      if (manual) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (snapshot) setLive(snapshot);
  }, [snapshot]);

  useEffect(() => {
    if (!snapshot) void reload();
    const tick = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    const id = window.setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [reload, snapshot]);

  const connected = /connect/i.test(live.integrationStatus);
  const syncLabel = fmtSync(live.lastRefreshAt || live.generatedAt);

  return (
    <div className={styles.app}>
      <div className={styles.pageIdentity}>
        <div>
          <h1>CFO Dashboard</h1>
          <p>Real-time overview of financial performance, approvals and strategic insights.</p>
          <p className={styles.liveNote}>{live.source}</p>
        </div>

        <div className={styles.headerControls}>
          <Selector label="Company" value={live.filters.company} />
          <Selector label="FY" value={live.filters.fiscalYear} />
          <Selector label="Period" value={live.filters.period} />

          <div className={styles.connectedTop} style={connected ? undefined : { borderColor: '#e2e8f0', background: '#f8fafc' }}>
            <span className={styles.connectionDot} style={connected ? undefined : { background: '#94a3b8', boxShadow: 'none' }} />
            <div>
              <strong style={connected ? undefined : { color: '#334155' }}>{connected ? 'Connected' : live.integrationStatus}</strong>
              <small style={connected ? undefined : { color: '#64748b' }}>Last sync: {syncLabel}</small>
            </div>
          </div>

          <button type="button" className={styles.refreshButton} onClick={() => void reload(true)} disabled={refreshing}>
            <RefreshCw size={16} className={refreshing ? styles.spin : undefined} />
            Refresh
          </button>
          {refreshError ? <p className={styles.refreshError}>{refreshError}</p> : null}
        </div>
      </div>

      <section className={styles.kpiGrid}>
        {live.kpis.map((item) => (
          <KpiCard key={item.id} item={item} />
        ))}
      </section>

      <section className={styles.primaryGrid}>
        <BudgetPerformance budget={live.budget} />
        <OperatingExpenses expenses={live.expenses} />
        <CashFlowSummary lines={live.cashFlow} />
      </section>

      <section className={styles.secondaryGrid}>
        <ProjectPerformanceTable projects={live.projects} />
        <RecentActivity activities={live.activities} />
      </section>

      <section className={styles.bottomGrid}>
        <Alerts alerts={live.alerts} />
        <QuickActions />
      </section>
    </div>
  );
}
