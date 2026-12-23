'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Card, DataTable, KpiCard, MiniBar, PageHeading, Progress, Status, Toolbar } from '@/components/projects-engineering/UI';
import { ManHourUtilizationPanel } from '@/components/projects-engineering/ManHourUtilizationPanel';
import { CostControlOverviewFigma } from '@/components/projects-engineering/CostControlOverviewFigma';
import { deriveProjectCostSnapshot, projectBudgetSourceLabel } from '@/lib/projects-engineering/cost-control';
import { nairaReport, normalizeAmounts, spendByCurrency } from '@/lib/projects-engineering/dual-currency';
import { LABOUR_EXPENSE_CODE } from '@/lib/projects-engineering/payment-cost';
import { useProjectPaymentMap, useProjectPaymentPosition } from '@/lib/projects-engineering/use-project-payment-costs';
import { money } from '@/lib/projects-engineering/format';
import type { Project } from '@/lib/projects-engineering/types';

export const costTabs = [
  ['overview', 'Overview'],
  ['budget-baseline', 'Budget & Baseline'],
  ['cbs', 'CBS & Cost Codes'],
  ['commitments', 'Commitments'],
  ['actuals', 'Actual Costs'],
  ['labour-timesheets', 'Labour & Timesheets'],
  ['forecast', 'Forecast / ETC'],
  ['earned-value', 'Earned Value'],
  ['variations', 'Variations'],
  ['cash-flow', 'Cash Flow'],
  ['period-close', 'Period Close'],
  ['reports', 'Reports'],
] as const;

export type CostTabKey = (typeof costTabs)[number][0];

const EmptyCostRegister = ({ title, subtitle }: { title: string; subtitle: string }) => (
  <Card title={title} subtitle={subtitle}>
    <p style={{ margin: 0, color: '#6f7f95', fontSize: 12, lineHeight: 1.5 }}>
      No rows in this register yet. Actual cost is disbursed project payments plus payroll labour booked to the project. Open commitments are project payments that have not been paid.
    </p>
  </Card>
);

function useLiveCost(project: Project) {
  const payments = useProjectPaymentPosition(project.code);
  const view = useMemo(() => {
    const amounts = normalizeAmounts(project);
    const spend = spendByCurrency(payments.position.lines);
    const report = nairaReport(amounts, spend);
    const dollarSide = amounts.contractValueUsd > 0 || amounts.budgetValueUsd > 0 || spend.actualUsd > 0;
    const display = report.translated
      ? { ...project, currency: 'NGN', contractValue: report.contractNgn || 0, budgetedValue: report.budgetNgn || 0 }
      : {
          ...project,
          currency: dollarSide ? 'USD' : project.currency || 'NGN',
          contractValue: dollarSide ? amounts.contractValueUsd : amounts.contractValueNgn || project.contractValue,
          budgetedValue: dollarSide ? amounts.budgetValueUsd : amounts.budgetValueNgn || project.budgetedValue,
        };
    const ledger = payments.ready
      ? report.translated
        ? { actual: report.performanceActualNgn || 0, commitments: report.performanceCommitmentNgn || 0 }
        : {
            actual: dollarSide ? spend.actualUsd : spend.actualNgn,
            commitments: dollarSide ? spend.commitmentUsd : spend.commitmentNgn,
          }
      : undefined;
    return {
      display,
      report,
      snap: deriveProjectCostSnapshot(display, ledger),
    };
  }, [project, payments.ready, payments.position.lines]);
  return { ...payments, ...view };
}

const paymentRows = (lines: ReturnType<typeof useLiveCost>['lines'], kind: 'actual' | 'commitment') =>
  lines
    .filter((line) => line.kind === kind)
    .map((line) => [
      line.requestNumber,
      line.beneficiaryName || '—',
      line.paymentType || '—',
      line.status,
      line.paidAt ? new Date(line.paidAt).toLocaleDateString('en-GB') : '—',
      money(line.amountNgn, 'NGN'),
    ]);

export function CostControlHeader({ project, active = 'overview' }: { project: Project; active?: string }) {
  const { snap, display } = useLiveCost(project);
  return (
    <>
      <div className="cost-hero cc-figma-hero">
        <div className="cost-hero-top">
          <div>
            <div className="eyebrow">Project Controls</div>
            <h1>Cost Control</h1>
            <p>
              Monitor and control project costs, commitments, manpower utilization and forecasts for {project.code} · {project.name}.
            </p>
          </div>
          <div className="page-actions">
            <Button variant="secondary" href="/projects-engineering/cost-control">
              Portfolio Workbench
            </Button>
            <Button href={`/projects-engineering/projects/${project.id}/cost-control/labour-timesheets`}>Labour & Timesheets</Button>
            <Button variant="secondary" href={`/projects-engineering/projects/${project.id}/resources`}>
              Man Hours
            </Button>
          </div>
        </div>
        <div className="cost-hero-metrics">
          <div>
            <small>Project Manager</small>
            <strong>{project.manager}</strong>
          </div>
          <div>
            <small>Cost Controller</small>
            <strong>Cost Control Unit</strong>
          </div>
          <div>
            <small>Contract Value</small>
            <strong>{money(display.contractValue, display.currency)}</strong>
          </div>
          <div>
            <small>Physical Progress</small>
            <Progress value={Number(project.actual || 0)} />
          </div>
          <div>
            <small>Cost Health</small>
            <Status>{snap.health}</Status>
          </div>
        </div>
      </div>
      <nav className="cost-tabs cc-figma-tabs">
        {costTabs.map(([key, label]) => (
          <Link
            key={key}
            href={`/projects-engineering/projects/${project.id}/cost-control/${key}`}
            className={active === key ? 'active' : ''}
          >
            {label}
          </Link>
        ))}
      </nav>
    </>
  );
}

export function CostControlWorkbench() {
  const router = useRouter();
  const paymentMap = useProjectPaymentMap();
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/projects-engineering/projects', { cache: 'no-store', credentials: 'same-origin' });
      const json = await res.json();
      if (!res.ok || json.status !== 'success') throw new Error(json.error || 'Unable to load projects');
      setProjects(Array.isArray(json.data?.projects) ? json.data.projects : []);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load cost workbench');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 30000);
    return () => window.clearInterval(timer);
  }, [load]);

  const portfolio = useMemo(() => {
    const snaps = projects.map((p) => {
      const position = paymentMap.map.get(String(p.code || '').toUpperCase());
      const amounts = normalizeAmounts(p);
      const spend = spendByCurrency(position?.lines || []);
      const report = nairaReport(amounts, spend);
      const dollarSide = amounts.contractValueUsd > 0 || amounts.budgetValueUsd > 0 || spend.actualUsd > 0;
      const display = report.translated
        ? { ...p, currency: 'NGN', contractValue: report.contractNgn || 0, budgetedValue: report.budgetNgn || 0 }
        : {
            ...p,
            currency: dollarSide ? 'USD' : p.currency || 'NGN',
            contractValue: dollarSide ? amounts.contractValueUsd : amounts.contractValueNgn || p.contractValue,
            budgetedValue: dollarSide ? amounts.budgetValueUsd : amounts.budgetValueNgn || p.budgetedValue,
          };
      const ledger = paymentMap.ready
        ? report.translated
          ? { actual: report.performanceActualNgn || 0, commitments: report.performanceCommitmentNgn || 0 }
          : {
              actual: dollarSide ? spend.actualUsd : spend.actualNgn,
              commitments: dollarSide ? spend.commitmentUsd : spend.commitmentNgn,
            }
        : undefined;
      return { project: display, snap: deriveProjectCostSnapshot(display, ledger) };
    });
    const nairaSnaps = snaps.filter((x) => x.project.currency === 'NGN');
    const bac = nairaSnaps.reduce((s, x) => s + x.snap.bac, 0);
    const commitments = nairaSnaps.reduce((s, x) => s + x.snap.commitments, 0);
    const actual = nairaSnaps.reduce((s, x) => s + x.snap.actual, 0);
    const eac = nairaSnaps.reduce((s, x) => s + x.snap.eac, 0);
    const atRisk = snaps.filter((x) => x.snap.health !== 'Healthy').length;
    return { snaps, bac, commitments, actual, eac, atRisk };
  }, [projects, paymentMap.ready, paymentMap.map]);

  const rows = portfolio.snaps.map(({ project, snap }) => [
    <button
      type="button"
      className="project-cell project-cell-btn"
      key={project.id}
      onClick={() => router.push(`/projects-engineering/projects/${project.id}/cost-control/overview`)}
    >
      <span className="project-avatar">{project.code.slice(0, 2)}</span>
      <div>
        <b>{project.name}</b>
        <small>{project.code}</small>
      </div>
    </button>,
    money(snap.bac, project.currency),
    money(snap.commitments, project.currency),
    money(snap.actual, project.currency),
    money(snap.etc, project.currency),
    money(snap.eac, project.currency),
    money(snap.vac, project.currency),
    snap.cpi.toFixed(2),
    <Status key={`${project.id}-h`}>{snap.health}</Status>,
  ]);

  return (
    <>
      <PageHeading
        title="Cost Control Workbench"
        description="Portfolio-wide command centre for project budgets, commitments, labour allocations, forecasts, earned value, variations and monthly cost close — driven by live DLE_Enterprise projects."
        actions={
          <>
            <Button variant="secondary" href="/projects-engineering/projects">
              Projects
            </Button>
            <Button href="/projects-engineering">Portfolio Dashboard</Button>
          </>
        }
      />
      {error ? <div className="audit-strip">⚠ {error}</div> : null}
      {loading ? <div className="audit-strip">Loading live cost portfolio…</div> : null}
      <div className="kpi-grid six">
        <KpiCard label="Controlled Budget" value={money(portfolio.bac, 'NGN')} delta={`${projects.length} projects`} href="/projects-engineering/projects" />
        <KpiCard
          label="Commitments"
          value={money(portfolio.commitments, 'NGN')}
          delta={portfolio.bac ? `${((portfolio.commitments / portfolio.bac) * 100).toFixed(1)}% of budget` : '—'}
          tone="indigo"
          href="/projects-engineering/cost-control"
        />
        <KpiCard
          label="Actual Cost"
          value={money(portfolio.actual, 'NGN')}
          delta={portfolio.bac ? `${((portfolio.actual / portfolio.bac) * 100).toFixed(1)}% of budget` : '—'}
          tone="cyan"
        />
        <KpiCard
          label="Portfolio EAC"
          value={money(portfolio.eac, 'NGN')}
          delta={`${money(portfolio.eac - portfolio.bac, 'NGN')} vs BAC`}
          tone="amber"
        />
        <KpiCard label="At Risk Projects" value={String(portfolio.atRisk)} delta="Watch + Critical CPI/health" tone="rose" />
        <KpiCard label="Live Refresh" value="30s" delta="Auto-updates from enterprise projects" tone="purple" />
      </div>
      <div className="grid two-one">
        <Card title="Portfolio Cost Position" subtitle="Budget, commitments, actuals and forecast by live project" action={<Toolbar placeholder="Search project..." />}>
          {!projects.length && !loading ? (
            <p style={{ margin: 0, color: '#6f7f95', fontSize: 12 }}>No live projects available.</p>
          ) : (
            <DataTable headers={['Project', 'BAC', 'Commitments', 'Actual', 'ETC', 'EAC', 'VAC', 'CPI', 'Cost Health']} rows={rows} />
          )}
        </Card>
        <Card title="Cost Controller Inbox" subtitle="Priority follow-ups from live portfolio">
          <div className="cost-inbox">
            {portfolio.snaps
              .filter((x) => x.snap.health !== 'Healthy')
              .slice(0, 5)
              .map(({ project, snap }) => (
                <button
                  type="button"
                  className={`inbox-row ${snap.health === 'Critical' ? 'danger' : 'warning'} project-cell-btn`}
                  key={project.id}
                  onClick={() => router.push(`/projects-engineering/projects/${project.id}/cost-control/overview`)}
                  style={{ width: '100%', textAlign: 'left' }}
                >
                  <span />
                  <div>
                    <b>{project.code} cost review</b>
                    <small>
                      CPI {snap.cpi.toFixed(2)} · VAC {money(snap.vac, project.currency)}
                    </small>
                  </div>
                  <em>{snap.health}</em>
                  <span className="btn secondary" style={{ padding: '5px 8px', fontSize: 9 }}>
                    Review
                  </span>
                </button>
              ))}
            {!portfolio.snaps.some((x) => x.snap.health !== 'Healthy') ? (
              <div className="inbox-row info">
                <span />
                <div>
                  <b>No escalations</b>
                  <small>All projects in scope are cost-healthy on current profiles.</small>
                </div>
                <em>OK</em>
                <span />
              </div>
            ) : null}
          </div>
        </Card>
      </div>
      <div className="grid two">
        <Card title="Budget Consumption by Project">
          {portfolio.snaps.slice(0, 6).map(({ project, snap }) => (
            <button
              type="button"
              className="bar-link"
              key={project.id}
              onClick={() => router.push(`/projects-engineering/projects/${project.id}/cost-control/overview`)}
            >
              <MiniBar label={project.name} value={snap.bac ? Math.min(100, (snap.actual / snap.bac) * 100) : 0} />
            </button>
          ))}
          {!portfolio.snaps.length ? <p style={{ margin: 0, color: '#6f7f95', fontSize: 12 }}>No projects.</p> : null}
        </Card>
        <Card title="Portfolio Cost Alerts">
          <div className="alert-stack">
            {portfolio.snaps
              .filter((x) => x.snap.vac < 0)
              .slice(0, 3)
              .map(({ project, snap }) => (
                <div key={project.id}>
                  <b>
                    {project.code} forecast exceeds BAC by {money(Math.abs(snap.vac), project.currency)}
                  </b>
                  <p>Open the project cost workspace to challenge ETC and lock an approved forecast period.</p>
                </div>
              ))}
            {!portfolio.snaps.some((x) => x.snap.vac < 0) ? (
              <div>
                <b>No forecast overruns on current profiles</b>
                <p>Project actuals and open payments are within the budgeted value (BAC).</p>
              </div>
            ) : null}
          </div>
        </Card>
      </div>
    </>
  );
}

type ProjectProps = { project: Project };

export function CostOverview({ project }: ProjectProps) {
  return <CostControlOverviewFigma project={project} />;
}

export function BudgetBaseline({ project }: ProjectProps) {
  const { snap, display } = useLiveCost(project);
  return (
    <>
      <div className="kpi-grid five">
        <KpiCard label="Current BAC" value={money(snap.bac, display.currency)} delta={projectBudgetSourceLabel(project)} />
        <KpiCard label="Status" value={project.status} delta={project.phase} tone="indigo" />
        <KpiCard label="Health" value={snap.health} delta={`CPI ${snap.cpi.toFixed(2)}`} tone="amber" />
        <KpiCard label="Actual" value={money(snap.actual, display.currency)} delta={snap.fromPayments ? 'Payments and payroll labour' : 'Loading payments'} tone="cyan" />
        <KpiCard label="Available (proxy)" value={money(Math.max(0, snap.bac - snap.commitments), display.currency)} delta="BAC − commitments" />
      </div>
      <div className="grid two">
        <EmptyCostRegister title="Baseline Governance" subtitle={`No locked baselines for ${project.code} yet`} />
        <Card title="Budget Control Rules">
          <div className="policy-list">
            <div>
              <b>Baseline lock</b>
              <p>Approved budgets cannot be directly edited. Changes require a controlled budget-transfer or variation workflow.</p>
            </div>
            <div>
              <b>Funding validation</b>
              <p>Every commitment must resolve to Project → WBS → CBS → Cost Code before approval.</p>
            </div>
            <div>
              <b>Segregation of duties</b>
              <p>Cost Controller validates budget availability but cannot approve own originated financial transactions.</p>
            </div>
            <div>
              <b>Auditability</b>
              <p>Previous and new values, user, reason, approval reference and timestamp are retained in pm.AuditLog.</p>
            </div>
          </div>
        </Card>
      </div>
    </>
  );
}

export function CBS({ project }: ProjectProps) {
  return <EmptyCostRegister title="CBS & Cost Codes" subtitle={`No CBS hierarchy for ${project.code} yet`} />;
}
export function Commitments({ project }: ProjectProps) {
  const { snap, lines, display } = useLiveCost(project);
  const rows = paymentRows(lines, 'commitment');
  return (
    <>
      <div className="kpi-grid five">
        <KpiCard label="Total Commitments" value={money(snap.commitments, display.currency)} delta={snap.fromPayments ? 'Open project payments' : 'Loading payments'} />
        <KpiCard label="BAC" value={money(snap.bac, display.currency)} delta={projectBudgetSourceLabel(project)} tone="indigo" />
        <KpiCard label="Available" value={money(Math.max(0, snap.bac - snap.commitments - snap.actual), display.currency)} delta="BAC − actual − open" tone="cyan" />
        <KpiCard label="Status" value={project.status} delta={project.health} tone="amber" />
        <KpiCard label="Open items" value={String(rows.length)} delta="Not yet disbursed" tone="purple" />
      </div>
      {rows.length ? (
        <Card title="Commitment Register" subtitle={`Project payments awaiting disbursement for ${project.code}`}>
          <DataTable headers={['Request', 'Beneficiary', 'Type', 'Status', 'Paid', 'Amount']} rows={rows} />
        </Card>
      ) : (
        <EmptyCostRegister title="Commitment Register" subtitle={snap.fromPayments ? `No open project payments for ${project.code}` : `Loading project payments for ${project.code}`} />
      )}
      <Card title="Budget Check Workflow">
        <div className="workflow-strip">
          <span>Requirement Raised</span>
          <i>→</i>
          <span>Project/WBS Selected</span>
          <i>→</i>
          <span>CBS/Cost Code</span>
          <i>→</i>
          <span className="active">Cost Control Validation</span>
          <i>→</i>
          <span>Approval Matrix</span>
          <i>→</i>
          <span>PO / Commitment</span>
        </div>
      </Card>
    </>
  );
}
export function Actuals({ project }: ProjectProps) {
  const { snap, lines, display } = useLiveCost(project);
  const rows = paymentRows(lines, 'actual');
  return (
    <>
      <div className="kpi-grid four">
        <KpiCard label="Actual Cost" value={money(snap.actual, display.currency)} delta={snap.fromPayments ? 'Payments and payroll labour' : 'Loading payments'} />
        <KpiCard label="CPI" value={snap.cpi.toFixed(2)} delta={snap.fromPayments ? 'Earned value ÷ actual cost' : 'Loading payments'} tone="indigo" />
        <KpiCard label="EAC" value={money(snap.eac, display.currency)} delta="Forecast final" tone="amber" />
        <KpiCard label="VAC" value={money(snap.vac, display.currency)} delta="vs BAC" tone="rose" />
      </div>
      {rows.length ? (
        <Card title="Actual Cost Ledger" subtitle={`Paid project payments and payroll labour for ${project.code}`}>
          <DataTable headers={['Request', 'Beneficiary', 'Type', 'Status', 'Paid', 'Amount']} rows={rows} />
        </Card>
      ) : (
        <EmptyCostRegister title="Actual Cost Ledger" subtitle={snap.fromPayments ? `No disbursed payments or payroll labour for ${project.code}` : `Loading project payments for ${project.code}`} />
      )}
    </>
  );
}
export function LabourTimesheets({ project }: ProjectProps) {
  return (
    <>
      <ManHourUtilizationPanel project={project} mode="labour" />
      <div className="grid two">
        <Card title="Validation Rules">
          <div className="policy-list">
            <div>
              <b>Project authorization</b>
              <p>Employee must be assigned to the project or authorized work package.</p>
            </div>
            <div>
              <b>WBS/CBS compatibility</b>
              <p>Selected WBS must map to the chosen financial cost code.</p>
            </div>
            <div>
              <b>Budget availability</b>
              <p>Labour control account must have sufficient forecast / man-hour capacity.</p>
            </div>
            <div>
              <b>Approval chain</b>
              <p>Supervisor → Project Manager → Cost Control → GM Ops → HR / Payroll.</p>
            </div>
          </div>
        </Card>
        <Card title="Workflow">
          <div className="workflow-column">
            <span>Supervisor enters timesheet</span>
            <i>↓</i>
            <span>Project Manager verifies work performed</span>
            <i>↓</i>
            <span className="active">Cost Controller validates project/cost allocation</span>
            <i>↓</i>
            <span>HR validates employee/payroll rules</span>
            <i>↓</i>
            <span>Payroll processing / labour actual</span>
          </div>
        </Card>
      </div>
    </>
  );
}
export function Forecast({ project }: ProjectProps) {
  const { snap, display } = useLiveCost(project);
  return (
    <>
      <div className="kpi-grid five">
        <KpiCard label="BAC" value={money(snap.bac, display.currency)} delta={projectBudgetSourceLabel(project)} />
        <KpiCard label="Actual" value={money(snap.actual, display.currency)} delta={snap.fromPayments ? 'Payments and payroll labour' : 'Loading payments'} tone="cyan" />
        <KpiCard label="ETC (cost)" value={money(snap.etc, display.currency)} delta="Money remaining proxy" tone="purple" />
        <KpiCard label="EAC" value={money(snap.eac, display.currency)} delta="Forecast final cost" tone="amber" />
        <KpiCard label="VAC" value={money(snap.vac, display.currency)} delta={snap.bac ? `${(((snap.eac / snap.bac) - 1) * 100).toFixed(1)}% vs BAC` : '—'} tone="rose" />
      </div>
      <ManHourUtilizationPanel project={project} mode="forecast" canEditBudget />
      <Card title="Forecast Governance">
        <div className="workflow-strip">
          <span>Period Open</span>
          <i>→</i>
          <span>Owners Update ETC</span>
          <i>→</i>
          <span className="active">Cost Control Challenge / Consolidate</span>
          <i>→</i>
          <span>PM Review</span>
          <i>→</i>
          <span>CFO Approval</span>
          <i>→</i>
          <span>Forecast Locked</span>
        </div>
      </Card>
    </>
  );
}
export function EarnedValue({ project }: ProjectProps) {
  const { snap, display } = useLiveCost(project);
  const cv = snap.ev - snap.actual;
  const sv = snap.ev - snap.pv;
  return (
    <>
      <div className="kpi-grid six">
        <KpiCard label="PV" value={money(snap.pv, display.currency)} delta="Planned value" />
        <KpiCard label="EV" value={money(snap.ev, display.currency)} delta="Earned value" tone="indigo" />
        <KpiCard label="AC" value={money(snap.actual, display.currency)} delta={snap.fromPayments ? 'Payments and payroll labour' : 'Loading payments'} tone="cyan" />
        <KpiCard label="CPI" value={snap.cpi.toFixed(2)} delta="Cost efficiency" tone="amber" />
        <KpiCard label="SPI" value={snap.spi.toFixed(2)} delta="Schedule efficiency" tone="rose" />
        <KpiCard label="VAC" value={money(snap.vac, display.currency)} delta="vs BAC" tone="purple" />
      </div>
      <div className="grid two">
        <Card title="EVM Interpretation">
          <div className="evm-grid">
            <div>
              <span>CV = EV − AC</span>
              <b>{money(cv, display.currency)}</b>
              <small>{cv < 0 ? 'Cost overrun' : 'Cost underrun'}</small>
            </div>
            <div>
              <span>SV = EV − PV</span>
              <b>{money(sv, display.currency)}</b>
              <small>{sv < 0 ? 'Behind plan' : 'Ahead of plan'}</small>
            </div>
            <div>
              <span>CPI = EV / AC</span>
              <b>{snap.cpi.toFixed(2)}</b>
              <small>Cost efficiency</small>
            </div>
            <div>
              <span>SPI = EV / PV</span>
              <b>{snap.spi.toFixed(2)}</b>
              <small>Schedule efficiency</small>
            </div>
          </div>
        </Card>
        <EmptyCostRegister title="EVM by Discipline" subtitle={`Discipline EV rows not yet stored for ${project.code}`} />
      </div>
    </>
  );
}
export function Variations({ project }: ProjectProps) {
  return <EmptyCostRegister title="Cost Impact Assessment Register" subtitle={`No variations for ${project.code} yet`} />;
}
export function CashFlow({ project }: ProjectProps) {
  const { snap, lines, display } = useLiveCost(project);
  const months = new Map<string, number>();
  for (const line of lines) {
    if (line.kind !== 'actual' || line.expenseCode === LABOUR_EXPENSE_CODE) continue;
    const when = line.paidAt || line.postedAt;
    const key = when ? when.slice(0, 7) : 'Undated';
    months.set(key, (months.get(key) || 0) + line.amountNgn);
  }
  const rows = [...months.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([period, amount]) => [period, money(amount, 'NGN'), money(snap.actual, 'NGN')]);
  if (!rows.length) {
    return <EmptyCostRegister title="Monthly Project Cash Flow" subtitle={snap.fromPayments ? `No disbursed payments for ${project.code} yet` : `Loading project payments for ${project.code}`} />;
  }
  return (
    <Card title="Monthly Project Cash Flow" subtitle={`Disbursed project payments for ${project.code}. Payroll labour is included in actual cost, not in this monthly cash list.`}>
      <DataTable headers={['Period', 'Paid in period', 'Project actual to date']} rows={rows} />
    </Card>
  );
}
export function PeriodClose({ project }: ProjectProps) {
  return (
    <div className="grid two">
      <Card title="Cost Period Close Checklist" subtitle={project.code}>
        <div className="control-check">
          <label>
            <input type="checkbox" readOnly /> Lock prior timesheet period
          </label>
          <label>
            <input type="checkbox" readOnly /> Reconcile Sage X3 actuals
          </label>
          <label>
            <input type="checkbox" readOnly /> Import approved payroll labour costs
          </label>
          <label>
            <input type="checkbox" readOnly /> Resolve cost-code exceptions
          </label>
          <label>
            <input type="checkbox" readOnly /> Update ETC by control account
          </label>
          <label>
            <input type="checkbox" readOnly /> Calculate EVM metrics
          </label>
          <label>
            <input type="checkbox" readOnly /> PM review and challenge
          </label>
          <label>
            <input type="checkbox" readOnly /> CFO approval and lock period
          </label>
        </div>
      </Card>
      <EmptyCostRegister title="Close Exceptions" subtitle={`No open period exceptions for ${project.code}`} />
    </div>
  );
}
export function CostReports({ project }: ProjectProps) {
  return (
    <div className="report-grid">
      {[
        ['Monthly Cost Report', 'BAC, commitments, actuals, ETC, EAC, VAC, CPI/SPI'],
        ['Budget vs Actual', 'Control-account and cost-code variance'],
        ['Commitment Report', 'PR, PO, subcontract position'],
        ['Labour Cost Report', 'Approved hours, overtime and exceptions'],
        ['EVM Report', 'PV, EV, AC, CPI, SPI, CV, SV'],
        ['Forecast & EAC Report', 'Bottom-up ETC and EAC movement'],
      ].map((r) => (
        <Card key={r[0]}>
          <div className="report-card">
            <div className="report-icon">▥</div>
            <h3>{r[0]}</h3>
            <p>
              {r[1]} for {project.code}.
            </p>
            <div>
              <span>On demand</span>
              <small>Cost Control · PM · Finance</small>
            </div>
            <Button variant="secondary" href={`/projects-engineering/projects/${project.id}/cost-control/overview`}>
              Open cost overview
            </Button>
          </div>
        </Card>
      ))}
    </div>
  );
}

export const costSectionMap: Record<string, React.ComponentType<ProjectProps>> = {
  overview: CostOverview,
  'budget-baseline': BudgetBaseline,
  cbs: CBS,
  commitments: Commitments,
  actuals: Actuals,
  'labour-timesheets': LabourTimesheets,
  forecast: Forecast,
  'earned-value': EarnedValue,
  variations: Variations,
  'cash-flow': CashFlow,
  'period-close': PeriodClose,
  reports: CostReports,
};
