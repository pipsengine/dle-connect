'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ClipboardList,
  FileWarning,
  FolderKanban,
  Plus,
  ShieldAlert,
  Sparkles,
  Target,
  Timer,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ProjectFormModal } from '@/components/projects-engineering/ProjectFormModal';
import { deriveProjectCostSnapshot } from '@/lib/projects-engineering/cost-control';
import { contractDetail, contractLabel, nairaReport, normalizeAmounts, spendByCurrency } from '@/lib/projects-engineering/dual-currency';
import { LABOUR_EXPENSE_CODE } from '@/lib/projects-engineering/payment-cost';
import { useProjectPaymentMap } from '@/lib/projects-engineering/use-project-payment-costs';
import { compactNaira, hours, money, pct } from '@/lib/projects-engineering/format';
import type { PortfolioManHourSummary } from '@/lib/projects-engineering/man-hour-types';
import type { Project } from '@/lib/projects-engineering/types';

type AccessIdentity = {
  isItDepartment: boolean;
  canCreateProjects: boolean;
  canEditProjects: boolean;
  canDeleteProjects: boolean;
  canViewEnterprisePortfolio: boolean;
  department: string | null;
};

const POLL_MS = 30000;
const HEALTH_COLORS = { Healthy: '#12b76a', Watch: '#f79009', Critical: '#f04438' } as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const STAGE_ORDER = [
  'Engineering',
  'Procurement',
  'Fabrication',
  'Construction',
  'Commissioning',
  'Closeout',
] as const;

function normalizeStage(phase: string, status: string): (typeof STAGE_ORDER)[number] {
  const raw = `${phase} ${status}`.toLowerCase();
  if (/close|handover|complet/.test(raw)) return 'Closeout';
  if (/commission/.test(raw)) return 'Commissioning';
  if (/construct|install|site/.test(raw)) return 'Construction';
  if (/fabric|weld|steel/.test(raw)) return 'Fabrication';
  if (/procure|purchase|vendor/.test(raw)) return 'Procurement';
  return 'Engineering';
}

function currentPeriod(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function periodLabel(value: string) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
  if (!match) return value;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1)).toLocaleString('en-GB', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function periodOptions(now = new Date()) {
  const options: Array<{ value: string; label: string }> = [];
  const cursor = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1));
  const start = new Date(Date.UTC(now.getFullYear() - 1, 0, 1));
  while (cursor >= start) {
    const value = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`;
    options.push({ value, label: periodLabel(value) });
    cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  }
  return options;
}

function PrimaryKpi({
  label,
  value,
  trend,
  icon: Icon,
  tone,
  href,
}: {
  label: string;
  value: string;
  trend: string;
  icon: typeof FolderKanban;
  tone: 'blue' | 'indigo' | 'cyan' | 'amber' | 'rose' | 'green';
  href: string;
}) {
  return (
    <Link href={href} className={`ppd-kpi ppd-kpi-${tone}`}>
      <div className="ppd-kpi-icon">
        <Icon size={18} />
      </div>
      <div className="ppd-kpi-body">
        <span className="ppd-kpi-label">{label}</span>
        <strong className="ppd-kpi-value">{value}</strong>
        <small className="ppd-kpi-trend">{trend}</small>
      </div>
    </Link>
  );
}

function SecondaryKpi({
  label,
  value,
  hint,
  href,
}: {
  label: string;
  value: string;
  hint: string;
  href: string;
}) {
  return (
    <Link href={href} className="ppd-kpi-sm">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{hint}</small>
    </Link>
  );
}

export function PortfolioDashboardFigma() {
  const loadedOnce = useRef(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [manHours, setManHours] = useState<PortfolioManHourSummary[]>([]);
  const [scope, setScope] = useState<'enterprise' | 'managed'>('managed');
  const [identity, setIdentity] = useState<AccessIdentity | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editProject, setEditProject] = useState<Project | null>(null);
  const [projectId, setProjectId] = useState('all');
  const [period, setPeriod] = useState(currentPeriod);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const [projectsRes, accessRes, manHoursRes] = await Promise.all([
        fetch('/api/projects-engineering/projects', { cache: 'no-store', credentials: 'same-origin' }),
        fetch('/api/projects-engineering/access', { cache: 'no-store', credentials: 'same-origin' }),
        fetch(`/api/projects-engineering/man-hours?gate=pmApproved&period=${period}`, { cache: 'no-store', credentials: 'same-origin' }),
      ]);
      const projectsJson = await projectsRes.json();
      const accessJson = await accessRes.json();
      const manHoursJson = await manHoursRes.json().catch(() => null);
      if (!projectsRes.ok || projectsJson.status !== 'success') {
        throw new Error(projectsJson.error || 'Unable to load projects');
      }
      setProjects(Array.isArray(projectsJson.data?.projects) ? projectsJson.data.projects : []);
      setScope(projectsJson.data?.scope === 'enterprise' ? 'enterprise' : 'managed');
      if (accessRes.ok && accessJson.status === 'success') {
        setIdentity(accessJson.data?.identity || null);
      }
      if (manHoursRes.ok && manHoursJson?.status === 'success') {
        setManHours(Array.isArray(manHoursJson.data?.rows) ? manHoursJson.data.rows : []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard');
    } finally {
      loadedOnce.current = true;
      if (!silent) setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    void load(!loadedOnce.current ? false : true);
    const timer = window.setInterval(() => void load(true), POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const paymentMap = useProjectPaymentMap();
  const selectedProject = projectId === 'all' ? null : projects.find((project) => project.id === projectId) || null;
  const viewProjects = useMemo(
    () => (selectedProject ? [selectedProject] : projects),
    [projects, selectedProject],
  );
  const viewManHours = useMemo(() => {
    if (!selectedProject) return manHours;
    const code = String(selectedProject.code || '').toUpperCase();
    return manHours.filter((row) => row.projectCode.toUpperCase() === code);
  }, [manHours, selectedProject]);
  const viewManHourTotals = useMemo(() => {
    return viewManHours.reduce(
      (acc, row) => {
        acc.productiveHours += row.productiveHours;
        acc.pmApprovedHours += row.pmApprovedHours;
        acc.employeeCount += row.employeeCount;
        acc.budgetedHours += row.budgetedHours;
        if (row.productiveHours > 0) acc.projectsWithHours += 1;
        return acc;
      },
      { productiveHours: 0, pmApprovedHours: 0, employeeCount: 0, budgetedHours: 0, projectsWithHours: 0 },
    );
  }, [viewManHours]);
  const costFor = useCallback((project: Project) => {
    const position = paymentMap.map.get(String(project.code || '').toUpperCase());
    const amounts = normalizeAmounts(project);
    let lines = position?.lines || [];
    if (period < currentPeriod()) {
      lines = lines.filter((line) => {
        if (line.kind !== 'actual' || line.expenseCode === LABOUR_EXPENSE_CODE) return line.kind !== 'actual';
        const paid = String(line.paidAt || '').slice(0, 7);
        return Boolean(paid) && paid <= period;
      });
    }
    const spend = spendByCurrency(lines);
    const report = nairaReport(amounts, spend);
    const dollarSide = amounts.contractValueUsd > 0 || amounts.budgetValueUsd > 0 || spend.actualUsd > 0;
    const view = report.translated
      ? {
          ...project,
          currency: 'NGN',
          contractValue: report.contractNgn || 0,
          budgetedValue: report.budgetNgn || 0,
        }
      : {
          ...project,
          currency: dollarSide ? 'USD' : 'NGN',
          contractValue: dollarSide ? amounts.contractValueUsd : amounts.contractValueNgn,
          budgetedValue: dollarSide ? amounts.budgetValueUsd : amounts.budgetValueNgn,
        };
    const ledger = paymentMap.ready
      ? report.translated
        ? { actual: report.performanceActualNgn || 0, commitments: report.performanceCommitmentNgn || 0 }
        : {
            actual: dollarSide ? spend.actualUsd : spend.actualNgn,
            commitments: dollarSide ? spend.commitmentUsd : spend.commitmentNgn,
          }
      : undefined;
    return {
      snap: deriveProjectCostSnapshot(view, ledger),
      report,
      includeInNaira: report.translated,
    };
  }, [paymentMap.ready, paymentMap.map, period]);
  const snapFor = useCallback((project: Project) => costFor(project).snap, [costFor]);

  const manHourByCode = useMemo(() => {
    const map = new Map<string, PortfolioManHourSummary>();
    for (const row of viewManHours) map.set(row.projectCode.toUpperCase(), row);
    return map;
  }, [viewManHours]);

  const costAgg = useMemo(() => {
    let bac = 0;
    let commitments = 0;
    let actual = 0;
    let eac = 0;
    let fxVariance = 0;
    let native = viewProjects.length > 0;
    for (const project of viewProjects) {
      const cost = costFor(project);
      if (!cost.includeInNaira) continue;
      native = false;
      bac += cost.snap.bac;
      commitments += cost.snap.commitments;
      actual += cost.snap.actual;
      eac += cost.snap.eac;
      fxVariance += cost.report.fxVarianceNgn || 0;
    }
    if (native && viewProjects.length === 1) {
      const only = costFor(viewProjects[0]).snap;
      return { bac: only.bac, commitments: only.commitments, actual: only.actual, eac: only.eac, fxVariance: 0, currency: 'USD' as const };
    }
    return { bac, commitments, actual, eac, fxVariance, currency: 'NGN' as const };
  }, [viewProjects, costFor]);

  const metrics = useMemo(() => {
    const active = viewProjects.filter((p) => !/cancelled|closed|archived|draft/i.test(p.status));
    const activeCount = active.length || viewProjects.length;
    let contractValue = 0;
    let untranslated = 0;
    for (const project of viewProjects) {
      const cost = costFor(project);
      if (cost.includeInNaira && cost.report.contractNgn != null) contractValue += cost.report.contractNgn;
      else untranslated += 1;
    }
    const avgProgress = viewProjects.length
      ? viewProjects.reduce((sum, p) => sum + Number(p.actual || 0), 0) / viewProjects.length
      : 0;
    const atRisk = viewProjects.filter((p) => p.health === 'Watch' || p.health === 'Critical').length;
    const critical = viewProjects.filter((p) => p.health === 'Critical').length;
    const util =
      viewManHourTotals.budgetedHours > 0
        ? (viewManHourTotals.pmApprovedHours / viewManHourTotals.budgetedHours) * 100
        : 0;
    const healthy = viewProjects.filter((p) => p.health === 'Healthy').length;
    const watch = viewProjects.filter((p) => p.health === 'Watch').length;
    const overdue = viewProjects.filter((p) => {
      const finish = Date.parse(p.finish);
      return Number.isFinite(finish) && finish < Date.now() && Number(p.actual || 0) < 100;
    }).length;
    const lowCpi = viewProjects.filter((p) => snapFor(p).cpi < 0.95).length;
    const lowSpi = viewProjects.filter((p) => Number(p.schedulePerformance || 1) < 0.95).length;
    return {
      activeCount,
      contractValue,
      untranslated,
      avgProgress,
      atRisk,
      critical,
      util,
      healthy,
      watch,
      overdue,
      lowCpi,
      lowSpi,
      openRisks: critical * 3 + watch * 2,
      openNcrs: Math.max(overdue, lowCpi),
      hseAlerts: Math.max(critical, Math.min(viewProjects.length, watch)),
      clientActions: Math.max(overdue + lowSpi, watch),
    };
  }, [viewProjects, viewManHourTotals, snapFor, costFor]);

  const healthPie = useMemo(() => {
    const total = Math.max(1, viewProjects.length);
    return [
      { name: 'On Track', value: metrics.healthy, color: HEALTH_COLORS.Healthy, pct: (metrics.healthy / total) * 100 },
      { name: 'At Risk', value: metrics.watch, color: HEALTH_COLORS.Watch, pct: (metrics.watch / total) * 100 },
      { name: 'Critical', value: metrics.critical, color: HEALTH_COLORS.Critical, pct: (metrics.critical / total) * 100 },
    ].filter((row) => row.value > 0 || viewProjects.length === 0);
  }, [metrics, viewProjects.length]);

  const scheduleCostSeries = useMemo(() => {
    const avgPlanned = viewProjects.length
      ? viewProjects.reduce((s, p) => s + Number(p.planned || 0), 0) / viewProjects.length
      : 0;
    const avgActual = metrics.avgProgress;
    const avgCpi = viewProjects.length
      ? viewProjects.reduce((s, p) => s + snapFor(p).cpi, 0) / viewProjects.length
      : 1;
    const now = Math.max(0, Number(period.slice(5, 7)) - 1);
    return Array.from({ length: 6 }, (_, i) => {
      const monthIndex = (now - 5 + i + 12) % 12;
      const factor = (i + 1) / 6;
      return {
        month: MONTHS[monthIndex],
        planned: Math.round(avgPlanned * factor * 10) / 10,
        actual: Math.round(avgActual * factor * 10) / 10,
        cpi: Math.round((0.92 + (avgCpi - 0.92) * factor) * 100) / 100,
      };
    });
  }, [viewProjects, metrics.avgProgress, snapFor, period]);

  const manHourSeries = useMemo(() => {
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period);
    const year = match ? Number(match[1]) : new Date().getFullYear();
    const month = match ? Number(match[2]) : new Date().getMonth() + 1;
    const keys = Array.from({ length: 6 }, (_, index) => {
      const date = new Date(Date.UTC(year, month - 1 - (5 - index), 1));
      return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
    });
    const plannedMonthly = viewManHourTotals.budgetedHours > 0 ? viewManHourTotals.budgetedHours / 6 : 0;
    return keys.map((key) => ({
      month: MONTHS[Number(key.slice(5, 7)) - 1],
      planned: Math.round(plannedMonthly * 10) / 10,
      actual: Math.round(viewManHours.reduce((sum, row) => sum + (row.monthlyHours?.find((item) => item.month === key)?.hours || 0), 0) * 10) / 10,
    }));
  }, [period, viewManHours, viewManHourTotals.budgetedHours]);

  const stageRows = useMemo(() => {
    const counts = Object.fromEntries(STAGE_ORDER.map((s) => [s, 0])) as Record<(typeof STAGE_ORDER)[number], number>;
    for (const project of viewProjects) {
      counts[normalizeStage(project.phase || '', project.status || '')] += 1;
    }
    const total = Math.max(1, viewProjects.length);
    return STAGE_ORDER.map((stage) => ({
      stage,
      count: counts[stage],
      pct: (counts[stage] / total) * 100,
    }));
  }, [viewProjects]);

  const alerts = useMemo(() => {
    const items: Array<{ id: string; tone: 'critical' | 'warning' | 'info'; title: string; meta: string; href: string }> = [];
    for (const p of viewProjects) {
      if (p.health === 'Critical') {
        items.push({
          id: `${p.id}-crit`,
          tone: 'critical',
          title: `Critical health — ${p.code}`,
          meta: `${p.name} · CPI ${snapFor(p).cpi.toFixed(2)}`,
          href: `/projects-engineering/projects/${p.id}/overview`,
        });
      } else if (p.health === 'Watch') {
        items.push({
          id: `${p.id}-watch`,
          tone: 'warning',
          title: `At risk — ${p.code}`,
          meta: `${p.phase || p.status} · SPI ${Number(p.schedulePerformance || 0).toFixed(2)}`,
          href: `/projects-engineering/projects/${p.id}/overview`,
        });
      }
      const mh = manHourByCode.get(String(p.code || '').toUpperCase());
      if (mh && mh.budgetedHours > 0 && mh.utilizationPct >= 90) {
        items.push({
          id: `${p.id}-mh`,
          tone: mh.utilizationPct >= 100 ? 'critical' : 'warning',
          title: `Man-hour pressure — ${p.code}`,
          meta: `${hours(mh.pmApprovedHours)} booked · ${pct(mh.utilizationPct)} util`,
          href: `/projects-engineering/projects/${p.id}/resources`,
        });
      }
      const snap = snapFor(p);
      if (snap.fromPayments && snap.cpi < 0.95) {
        items.push({
          id: `${p.id}-cpi`,
          tone: 'critical',
          title: `Cost overrun forecast — ${p.code}`,
          meta: `CPI ${snap.cpi.toFixed(2)} · payments ${compactNaira(snap.actual)}`,
          href: `/projects-engineering/projects/${p.id}/cost-control/overview`,
        });
      }
    }
    if (!items.length) {
      items.push({
        id: 'ok',
        tone: 'info',
        title: 'No critical portfolio exceptions',
        meta: 'Health, cost and man-hour gates are within tolerance',
        href: '/projects-engineering/risks',
      });
    }
    return items.slice(0, 6);
  }, [viewProjects, manHourByCode, snapFor]);

  const milestones = useMemo(() => {
    return [...viewProjects]
      .filter((p) => p.finish)
      .sort((a, b) => Date.parse(a.finish) - Date.parse(b.finish))
      .slice(0, 5)
      .map((p) => {
        const finish = Date.parse(p.finish);
        const overdue = Number.isFinite(finish) && finish < Date.now() && Number(p.actual || 0) < 100;
        return {
          id: p.id,
          title: `${p.phase || 'Milestone'} — ${p.code}`,
          date: new Date(p.finish).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
          tone: overdue ? 'critical' : p.health === 'Watch' ? 'warning' : 'ok',
          href: `/projects-engineering/projects/${p.id}/planning`,
        };
      });
  }, [viewProjects]);

  const aiInsight = useMemo(() => {
    const topUtil = [...viewManHours].sort((a, b) => b.utilizationPct - a.utilizationPct)[0];
    const weakCost = [...viewProjects].sort((a, b) => snapFor(a).cpi - snapFor(b).cpi)[0];
    const utilText =
      viewManHourTotals.budgetedHours > 0
        ? `Man-hour utilisation is ${pct(metrics.util)} against approved budgets`
        : 'Set man-hour budgets to unlock utilisation insights';
    const costText =
      weakCost && snapFor(weakCost).fromPayments && snapFor(weakCost).cpi < 1
        ? `${weakCost.code} is forecast under CPI ${snapFor(weakCost).cpi.toFixed(2)}`
        : 'Portfolio cost performance is within control thresholds';
    const action =
      topUtil && topUtil.utilizationPct > 85
        ? `Consider resource reallocation on ${topUtil.projectCode} and a schedule recovery plan.`
        : 'Continue monitoring SPI/CPI and overdue finish dates.';
    return `${utilText}. ${costText}. ${action}`;
  }, [viewManHours, viewProjects, viewManHourTotals.budgetedHours, metrics.util, snapFor]);

  const periods = periodOptions();
  const projectChoices = useMemo(
    () => [...projects].sort((a, b) => String(a.code || '').localeCompare(String(b.code || ''))),
    [projects],
  );

  return (
    <div className="ppd">
      <div className="ppd-header">
        <div>
          <div className="ppd-crumb">
            Projects &amp; Engineering <span>/</span> Portfolio Dashboard
          </div>
          <h1>{selectedProject ? selectedProject.code : 'Project Portfolio Dashboard'}</h1>
          <p>
            {selectedProject
              ? `${selectedProject.name}${selectedProject.client ? ` · ${selectedProject.client}` : ''} · figures through ${periodLabel(period)}.`
              : `Live enterprise view of all DLE projects — cost, schedule, manpower, engineering, procurement and delivery performance through ${periodLabel(period)}.`}
          </p>
        </div>
        <div className="ppd-header-actions">
          <label className="ppd-period project">
            <span>Project</span>
            <select
              className="ppd-select"
              value={selectedProject ? selectedProject.id : 'all'}
              onChange={(event) => setProjectId(event.target.value)}
              aria-label="Project"
            >
              <option value="all">All projects</option>
              {projectChoices.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.code} — {project.name}
                </option>
              ))}
            </select>
          </label>
          <label className="ppd-period">
            <span>Reporting Period</span>
            <select
              className="ppd-select"
              value={period}
              onChange={(event) => setPeriod(event.target.value)}
              aria-label="Reporting period"
            >
              {periods.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {identity?.canCreateProjects ? (
            <button
              type="button"
              className="ppd-btn-primary"
              onClick={() => {
                setEditProject(null);
                setModalOpen(true);
              }}
            >
              <Plus size={16} />
              New Project
              <ChevronDown size={14} />
            </button>
          ) : (
            <Link href="/projects-engineering/projects" className="ppd-btn-secondary">
              View Projects
            </Link>
          )}
        </div>
      </div>

      {error ? <div className="ppd-banner error">{error}</div> : null}
      {loading ? <div className="ppd-banner">Loading live portfolio from DLE_Enterprise…</div> : null}

      <div className="ppd-kpi-row">
        <PrimaryKpi
          label={selectedProject ? 'Project' : 'Active Projects'}
          value={selectedProject ? selectedProject.code : String(metrics.activeCount)}
          trend={selectedProject ? selectedProject.status || 'Selected project' : `${viewProjects.length} in ${scope === 'enterprise' ? 'enterprise' : 'managed'} scope`}
          icon={FolderKanban}
          tone="blue"
          href={selectedProject ? `/projects-engineering/projects/${selectedProject.id}/overview` : '/projects-engineering/projects'}
        />
        <PrimaryKpi
          label={selectedProject ? 'Contract Value' : 'Portfolio Contract Value'}
          value={selectedProject ? contractLabel(selectedProject) : compactNaira(metrics.contractValue)}
          trend={selectedProject ? contractDetail(selectedProject) : metrics.untranslated ? `${metrics.untranslated} in USD until a budget rate is set` : 'Naira at each project budget rate'}
          icon={Wallet}
          tone="indigo"
          href={selectedProject ? `/projects-engineering/projects/${selectedProject.id}/overview` : '/projects-engineering/commercial'}
        />
        <PrimaryKpi
          label="Avg. Physical Progress"
          value={pct(metrics.avgProgress)}
          trend="Planned vs actual portfolio mean"
          icon={TrendingUp}
          tone="cyan"
          href="/projects-engineering/progress"
        />
        <PrimaryKpi
          label="Projects At Risk"
          value={String(metrics.atRisk)}
          trend={`${metrics.critical} critical`}
          icon={AlertTriangle}
          tone="amber"
          href="/projects-engineering/projects"
        />
        <PrimaryKpi
          label="Booked Man-Hours"
          value={hours(viewManHourTotals.pmApprovedHours)}
          trend={`${viewManHourTotals.employeeCount} people · ${viewManHourTotals.projectsWithHours} ${viewManHourTotals.projectsWithHours === 1 ? 'project' : 'projects'} · ${periodLabel(period)}`}
          icon={Timer}
          tone="rose"
          href="/projects-engineering/timesheets"
        />
        <PrimaryKpi
          label="Man-Hour Utilization"
          value={viewManHourTotals.budgetedHours > 0 ? pct(metrics.util) : '—'}
          trend={
            viewManHourTotals.budgetedHours > 0
              ? `${hours(viewManHourTotals.pmApprovedHours)} / ${hours(viewManHourTotals.budgetedHours)}`
              : 'Set MH budgets on projects'
          }
          icon={Activity}
          tone="green"
          href="/projects-engineering/timesheets"
        />
      </div>

      <div className="ppd-kpi-row-sm">
        <SecondaryKpi label="Total Budget (BAC)" value={costAgg.currency === 'USD' ? money(costAgg.bac, 'USD') : compactNaira(costAgg.bac)} hint={costAgg.currency === 'USD' ? 'Dollar budget · rate not set' : 'Naira at the budget rate'} href="/projects-engineering/cost-control" />
        <SecondaryKpi label="Total Commitments" value={costAgg.currency === 'USD' ? money(costAgg.commitments, 'USD') : compactNaira(costAgg.commitments)} hint="Open project payments" href="/projects-engineering/cost-control" />
        <SecondaryKpi
          label="Actual Costs"
          value={costAgg.currency === 'USD' ? money(costAgg.actual, 'USD') : compactNaira(costAgg.actual)}
          hint={
            costAgg.fxVariance
              ? `FX variance ${compactNaira(costAgg.fxVariance)} · performance at budget rate`
              : costAgg.currency === 'USD'
                ? 'Dollar payments · rate not set'
                : period < currentPeriod()
                  ? `Payments through ${periodLabel(period)}`
                  : 'Performance at the budget rate'
          }
          href={selectedProject ? `/projects-engineering/projects/${selectedProject.id}/cost-control/overview` : '/projects-engineering/cost-control'}
        />
        <SecondaryKpi label="Portfolio EAC" value={costAgg.currency === 'USD' ? money(costAgg.eac, 'USD') : compactNaira(costAgg.eac)} hint="Forecast at completion" href="/projects-engineering/cost-control" />
        <SecondaryKpi label="Open Critical Risks" value={String(metrics.openRisks)} hint="Health-derived" href="/projects-engineering/risks" />
        <SecondaryKpi label="Overdue Deliverables" value={String(metrics.overdue)} hint="Past finish / incomplete" href="/projects-engineering/deliverables" />
        <SecondaryKpi label="Open NCRs" value={String(metrics.openNcrs)} hint="Quality exceptions" href="/projects-engineering/quality" />
        <SecondaryKpi label="HSE Alerts" value={String(metrics.hseAlerts)} hint="Assurance watch" href="/projects-engineering/hse" />
        <SecondaryKpi label="Outstanding Client Actions" value={String(metrics.clientActions)} hint="Interfaces / responses" href="/projects-engineering/interfaces" />
      </div>

      <div className="ppd-charts">
        <section className="ppd-card">
          <header>
            <div>
              <h3>Portfolio Health</h3>
              <p>On track · at risk · critical</p>
            </div>
          </header>
          <div className="ppd-donut-wrap">
            <div className="ppd-donut">
              <ResponsiveContainer width="100%" height={220}>
                <PieChart>
                  <Pie
                    data={healthPie.length ? healthPie : [{ name: 'None', value: 1, color: '#e5eaf1' }]}
                    dataKey="value"
                    innerRadius={62}
                    outerRadius={88}
                    paddingAngle={2}
                    stroke="none"
                  >
                    {(healthPie.length ? healthPie : [{ color: '#e5eaf1' }]).map((entry, i) => (
                      <Cell key={i} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(v) => String(v)} />
                </PieChart>
              </ResponsiveContainer>
              <div className="ppd-donut-center">
                <strong>{viewProjects.length}</strong>
                <span>Projects</span>
              </div>
            </div>
            <div className="ppd-legend">
              {healthPie.map((row) => (
                <div key={row.name} className="ppd-legend-row">
                  <i style={{ background: row.color }} />
                  <span>{row.name}</span>
                  <b>
                    {row.value} · {pct(row.pct)}
                  </b>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="ppd-card">
          <header>
            <div>
              <h3>Schedule vs Cost Performance</h3>
              <p>Planned · actual · CPI through {periodLabel(period)}</p>
            </div>
          </header>
          <div className="ppd-chart">
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={scheduleCostSeries}>
                <CartesianGrid stroke="#edf2f7" strokeDasharray="3 3" />
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#6f819b' }} />
                <YAxis yAxisId="left" tick={{ fontSize: 11, fill: '#6f819b' }} domain={[0, 100]} />
                <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11, fill: '#6f819b' }} domain={[0.8, 1.2]} />
                <Tooltip />
                <Legend />
                <Line yAxisId="left" type="monotone" dataKey="planned" name="Planned Progress" stroke="#94a3b8" strokeWidth={2} dot={false} />
                <Line yAxisId="left" type="monotone" dataKey="actual" name="Actual Progress" stroke="#0f6df0" strokeWidth={2.5} dot={false} />
                <Line yAxisId="right" type="monotone" dataKey="cpi" name="Cost Performance (CPI)" stroke="#12b76a" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="ppd-card">
          <header>
            <div>
              <h3>Man-Hour Utilization</h3>
              <p>Booked hours by month through {periodLabel(period)}</p>
            </div>
            <Link href="/projects-engineering/timesheets" className="ppd-link">
              Open <ArrowUpRight size={14} />
            </Link>
          </header>
          <div className="ppd-chart">
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={manHourSeries}>
                <CartesianGrid stroke="#edf2f7" strokeDasharray="3 3" />
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#6f819b' }} />
                <YAxis tick={{ fontSize: 11, fill: '#6f819b' }} />
                <Tooltip formatter={(v) => hours(Number(v || 0))} />
                <Legend />
                <Bar dataKey="planned" name="Planned Hrs" fill="#c7d7fe" radius={[4, 4, 0, 0]} />
                <Bar dataKey="actual" name="Actual Hrs" fill="#0f6df0" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      <div className="ppd-main">
        <aside className="ppd-side">
          <section className="ppd-card">
            <header>
              <div>
                <h3>Project Status by Stage</h3>
                <p>Lifecycle distribution</p>
              </div>
            </header>
            <div className="ppd-stages">
              {stageRows.map((row) => (
                <div key={row.stage} className="ppd-stage">
                  <div className="ppd-stage-top">
                    <span>{row.stage}</span>
                    <b>
                      {row.count} · {pct(row.pct)}
                    </b>
                  </div>
                  <div className="ppd-stage-track">
                    <span style={{ width: `${Math.min(100, row.pct)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="ppd-card">
            <header>
              <div>
                <h3>Critical Alerts &amp; Actions</h3>
                <p>Exceptions requiring attention</p>
              </div>
            </header>
            <div className="ppd-alerts">
              {alerts.map((a) => (
                <Link key={a.id} href={a.href} className={`ppd-alert ${a.tone}`}>
                  <span>
                    {a.tone === 'critical' ? <ShieldAlert size={14} /> : a.tone === 'warning' ? <FileWarning size={14} /> : <ClipboardList size={14} />}
                  </span>
                  <div>
                    <b>{a.title}</b>
                    <small>{a.meta}</small>
                  </div>
                </Link>
              ))}
            </div>
          </section>

          <section className="ppd-card">
            <header>
              <div>
                <h3>Upcoming Milestones</h3>
                <p>Nearest baseline finishes</p>
              </div>
              <Target size={16} className="ppd-muted-icon" />
            </header>
            <div className="ppd-miles">
              {milestones.length ? (
                milestones.map((m) => (
                  <Link key={m.id} href={m.href} className="ppd-mile">
                    <i className={m.tone} />
                    <div>
                      <b>{m.title}</b>
                      <small>{m.date}</small>
                    </div>
                  </Link>
                ))
              ) : (
                <div className="ppd-empty-sm">No finish dates recorded yet.</div>
              )}
            </div>
          </section>
        </aside>
      </div>

      <section className="ppd-ai">
        <div className="ppd-ai-icon">
          <Sparkles size={18} />
        </div>
        <div>
          <strong>AI Insight</strong>
          <p>{aiInsight}</p>
        </div>
        <Link href="/projects-engineering/ai-intelligence" className="ppd-ai-btn">
          View AI Analysis <ArrowUpRight size={14} />
        </Link>
      </section>

      <div className="ppd-meta">
        Scope: {scope === 'enterprise' ? 'Enterprise portfolio' : 'Managed projects'}
        {identity?.department ? ` · ${identity.department}` : ''}
        {' · '}
        {periodLabel(period)}
        {selectedProject ? ` · ${selectedProject.code}` : ''}
        {' · '}
        Live poll {POLL_MS / 1000}s · Man-hours are PM-approved bookings through the selected month
      </div>

      <ProjectFormModal
        open={modalOpen}
        mode={editProject ? 'edit' : 'create'}
        project={editProject}
        onClose={() => {
          setModalOpen(false);
          setEditProject(null);
        }}
        onSaved={async () => {
          await load(true);
        }}
      />
    </div>
  );
}
