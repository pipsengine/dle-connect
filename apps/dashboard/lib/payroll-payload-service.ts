import {
  buildPayrollCalculationFromSnapshot,
  buildUncalculatedPayrollDisplay,
  calculatePayrollForPeriod,
  filterPayrollCalculationByPack,
  maskPayrollCalculationRecords,
  summaryPayrollRecords,
  type PayrollCalculationRecord,
} from '@/lib/payroll-calculation-service';
import { applySalaryScheduleCompanionPay, applySalaryScheduleEmployerCost } from '@/lib/salary-schedule-overlay';
import { ensureSalaryScheduleOverrideLoaded } from '@/lib/salary-schedule-upload-sql';
import { buildPayrollJournalWorkspace } from '@/lib/payroll-journal-service';
import { getActivePayrollPeriod, listPayrollPeriods, payrollPeriodLabel } from '@/lib/payroll-period-store';
import {
  ensurePayrollRunsForPeriod,
  getPayrollRunForPeriod,
  listPayrollAudit,
  listPayrollRuns,
  listPayrollRunsForPeriod,
  payrollInputFingerprint,
  readPayrollSnapshot,
  payrollRunPeriodLabelForPack,
  resolvePayrollRunCompany,
  resolvePayrollRunPack,
  resolvePayrollRunScheduleId,
  type PayrollRunPack,
  type PayrollRunSnapshot,
  type UnifiedPayrollRun,
} from '@/lib/payroll-run-store';
import {
  PAYROLL_RUN_PACKS,
  normalizePayrollRunPack,
  payrollRunPackShortLabel,
} from '@/lib/payroll-employee-classification';
import {
  PAYROLL_SCHEDULE_SCOPES,
  findPayrollScheduleScope,
  normalizePayrollCompany,
  payrollRunScopes,
  payrollScheduleScopeById,
  type PayrollCompany,
  type PayrollCurrencySlice,
  type PayrollScheduleScope,
} from '@/lib/payroll-schedule-scope';
import {
  summarizePayrollReadiness,
} from '@/lib/payroll-readiness';
import { reapplyPayrollValidationPolicy } from '@/lib/payroll-tolerance';
import { managementPermissions, payrollSessionContext, processingPermissions } from '@/lib/payroll-session';
import { hasBankFinanceAccess, hasFullPayrollManagementAccess, hasPayrollSalaryReviewAccess, isFinancePayrollOnlyUser, isRestrictedPayrollStageApprover } from '@/lib/access/payroll-access';
import {
  getPayrollApprovalStageState,
  resolvePayrollApprovalNextOwner,
  resolvePayrollApprovalStageLabel,
} from '@/lib/payroll-approval-workflow';
import { filterPayrollRecordsByCurrencySlice, ngnPayrollKpiRecords } from '@/lib/payroll-bank-schedule-packs';
import {
  buildPayrollSalariesSummary,
} from '@/lib/payroll-salaries-summary';
import { resolvePayrollRunUsdNgnRate } from '@/lib/payroll-run-fx';
import {
  buildPayrollMonthOverMonth,
  totalsHaveFigures,
  type PayrollMomTotals,
  type PayrollMonthOverMonth,
} from '@/lib/payroll-month-over-month';
import { previousPayrollPeriod } from '@/lib/payroll-review-export';
import { stripPendingPayrollAmounts } from '@/lib/payroll-pending-display';

const roundMoney = (value: number) => Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;

const moneyTotalsFromRecords = (
  records: Array<{
    basePay?: number | null;
    allowances?: number | null;
    grossPay?: number | null;
    totalDeductions?: number | null;
    deductions?: number | null;
    netPay?: number | null;
    employerCost?: number | null;
  }>,
) => {
  const totals = { basePay: 0, allowances: 0, grossPay: 0, deductions: 0, netPay: 0, employerCost: 0 };
  for (const record of records) {
    totals.basePay += Number(record.basePay || 0);
    totals.allowances += Number(record.allowances || 0);
    totals.grossPay += Number(record.grossPay || 0);
    totals.deductions += Number(record.totalDeductions || record.deductions || 0);
    totals.netPay += Number(record.netPay || 0);
    totals.employerCost += Number(record.employerCost || 0);
  }
  return {
    basePay: roundMoney(totals.basePay),
    allowances: roundMoney(totals.allowances),
    grossPay: roundMoney(totals.grossPay),
    deductions: roundMoney(totals.deductions),
    netPay: roundMoney(totals.netPay),
    employerCost: roundMoney(totals.employerCost),
  };
};

/** Apply NGN/USD schedule card filter on top of a pack calculation. */
export const applyCurrencySliceToCalculation = <T extends {
  records: PayrollCalculationRecord[];
  summary: Record<string, unknown>;
}>(
  calculation: T,
  slice: PayrollCurrencySlice,
): T => {
  if (slice === 'all') return calculation;
  const records = filterPayrollRecordsByCurrencySlice(calculation.records, slice) as PayrollCalculationRecord[];
  const ready = records.filter((record) => record.status === 'Ready');
  const review = records.filter((record) => record.status === 'Review');
  const blocked = records.filter((record) => record.status === 'Blocked');
  const money = moneyTotalsFromRecords(records);
  const employees = records.length;
  // Preserve Excel Summary schedule* reference fields when present; live money/HC always from records.
  const preserveScheduleKpi = slice === 'ngn' && Number(calculation.summary.scheduleGrossPay || 0) > 0;
  return {
    ...calculation,
    records,
    summary: {
      ...calculation.summary,
      employees,
      payrollEligible: employees,
      ready: ready.length,
      review: review.length,
      blocked: blocked.length,
      readyEmployees: ready.length,
      reviewEmployees: review.length,
      blockedEmployees: blocked.length,
      basePay: money.basePay,
      allowances: money.allowances,
      grossPay: money.grossPay,
      totalDeductions: money.deductions,
      deductions: money.deductions,
      netPay: money.netPay,
      employerCost: money.employerCost,
      ...(preserveScheduleKpi
        ? {}
        : {
            scheduleGrossPay: money.grossPay,
            scheduleNetPay: money.netPay,
            scheduleEmployees: employees,
          }),
    },
  };
};

const FINALIZED_RUN_STATUSES = new Set([
  'Posted',
  'Published',
  'Closed',
]);

const COMPUTED_RUN_STATUSES = new Set([
  'Calculated',
  'Computed',
  'Validated',
  'Ready for Approval',
  'Submitted',
  'Under Review',
  'Finance Approved',
  'CFO Approved',
  'HR Approved',
  'Approved',
  'Released',
  'Locked',
  'Posted',
  'Published',
  'Closed',
]);

const isPayrollComputed = (run: UnifiedPayrollRun | null, periodRecord: { status: string } | null) => {
  if (periodRecord?.status === 'Closed' || periodRecord?.status === 'Posted' || periodRecord?.status === 'Locked') return true;
  if (!run) return false;
  if (run.status === 'Closed' || run.status === 'Posted' || run.status === 'Published' || run.status === 'Locked') return true;
  return COMPUTED_RUN_STATUSES.has(run.status);
};

const shouldUseSnapshot = (
  run: UnifiedPayrollRun | null,
  periodRecord: { status: string } | null,
  snapshot: PayrollRunSnapshot | null,
) => {
  if (!run || !snapshot?.records?.length) return false;
  if (periodRecord?.status === 'Closed' || periodRecord?.status === 'Posted' || periodRecord?.status === 'Locked') return true;
  return COMPUTED_RUN_STATUSES.has(run.status);
};

const refreshCalculationFromRecords = (
  calculation: Awaited<ReturnType<typeof calculatePayrollForPeriod>>,
  records: PayrollCalculationRecord[],
) => {
  const counted = summaryPayrollRecords(records);
  const ready = counted.filter((record) => record.status === 'Ready');
  const review = counted.filter((record) => record.status === 'Review');
  const blocked = counted.filter((record) => record.status === 'Blocked');
  const readiness = summarizePayrollReadiness(counted);
  const scheduleHeadcount = Number(calculation.summary.scheduleEmployees || 0);
  return {
    ...calculation,
    records,
    summary: {
      ...calculation.summary,
      employees: scheduleHeadcount || calculation.summary.employees,
      payrollEligible: scheduleHeadcount || calculation.summary.payrollEligible,
      ready: scheduleHeadcount || ready.length,
      review: review.length,
      blocked: blocked.length,
      blockedEmployees: blocked.length,
      readyEmployees: scheduleHeadcount || ready.length,
      reviewEmployees: review.length,
      readinessReadyEmployees: scheduleHeadcount || readiness.readinessReadyEmployees,
      readinessAwaitingTimesheetEmployees: readiness.readinessAwaitingTimesheetEmployees,
      readinessReviewEmployees: readiness.readinessReviewEmployees,
      readinessBlockedEmployees: readiness.readinessBlockedEmployees,
      exceptionCount: counted.reduce((sum, record) => sum + Number(record.exceptionCount || 0), 0),
      deferredExceptionCount: counted.reduce((sum, record) => sum + Number(record.deferredWarnings?.length || 0), 0),
    },
  };
};

const resolvePeriodCalculation = async (
  period: string,
  run: UnifiedPayrollRun | null,
  periodRecord: { status: string } | null,
  packOverride?: PayrollRunPack | null,
  companyOverride?: PayrollCompany | null,
  options?: { preserveStandingAmounts?: boolean; anyRunComputed?: boolean },
) => {
  const payrollComputed = Boolean(options?.anyRunComputed) || isPayrollComputed(run, periodRecord);
  const pack = packOverride || (run ? resolvePayrollRunPack(run) : undefined);
  const company = companyOverride || (run ? resolvePayrollRunCompany(run) : null);

  if (payrollComputed && run) {
    const snapshot = await readPayrollSnapshot(run.id);
    if (shouldUseSnapshot(run, periodRecord, snapshot) && snapshot) {
      await ensureSalaryScheduleOverrideLoaded(period);
      let calculation = await buildPayrollCalculationFromSnapshot(period, snapshot);
      calculation = {
        ...calculation,
        records: applySalaryScheduleEmployerCost(calculation.records, period),
      };
      if (pack) calculation = filterPayrollCalculationByPack(calculation, pack, company);
      calculation = refreshCalculationFromRecords(
        calculation,
        applySalaryScheduleCompanionPay(calculation.records, period),
      );
      let inputsChanged = false;
      if (snapshot.inputFingerprint) {
        const currentFingerprint = await payrollInputFingerprint(period).catch(() => snapshot.inputFingerprint);
        inputsChanged = currentFingerprint !== snapshot.inputFingerprint;
      }
      return { calculation, dataMode: 'snapshot' as const, payrollComputed: true, inputsChanged };
    }
  }

  const stored = await buildUncalculatedPayrollDisplay(period);
  if (run) {
    stored.summary = {
      ...stored.summary,
      employees: Number(run.employeeCount || 0),
      payrollEligible: Number(run.employeeCount || 0),
      grossPay: Number(run.grossPay || 0),
      deductions: Number(run.deductions || 0),
      totalDeductions: Number(run.deductions || 0),
      netPay: Number(run.netPay || 0),
      employerCost: Number(run.employerCost || 0),
    };
  }
  return {
    calculation: payrollComputed || options?.preserveStandingAmounts ? stored : stripPendingPayrollAmounts(stored),
    dataMode: payrollComputed ? 'snapshot' as const : 'pending' as const,
    payrollComputed,
  };
};

const totalsFromSummaryAndRecords = (
  period: string,
  summary: {
    employees?: number | null;
    payrollEligible?: number | null;
    scheduleEmployees?: number | null;
    grossPay?: number | null;
    scheduleGrossPay?: number | null;
    deductions?: number | null;
    totalDeductions?: number | null;
    netPay?: number | null;
    scheduleNetPay?: number | null;
    employerCost?: number | null;
  },
  records: Array<{
    grossPay?: number | null;
    totalDeductions?: number | null;
    deductions?: number | null;
    netPay?: number | null;
    employerCost?: number | null;
    payCurrency?: string | null;
    payrollGroup?: string | null;
  }>,
  payrollComputed: boolean,
  currencySlice: PayrollCurrencySlice = 'ngn',
): PayrollMomTotals => {
  const forKpi = currencySlice === 'usd'
    ? (records || [])
    : currencySlice === 'all'
      ? (records || [])
      : ngnPayrollKpiRecords(records);
  return {
    period,
    periodLabel: payrollPeriodLabel(period),
    employees: Number(summary.scheduleEmployees || summary.employees || summary.payrollEligible || forKpi.length || 0),
    grossPay: roundMoney(payrollComputed ? Number(summary.grossPay || 0) : 0),
    deductions: roundMoney(payrollComputed ? Number(summary.deductions || summary.totalDeductions || 0) : 0),
    netPay: roundMoney(payrollComputed ? Number(summary.netPay || 0) : 0),
    employerCost: roundMoney(payrollComputed ? Number(summary.employerCost || 0) : 0),
  };
};

const totalsFromCalculation = (
  period: string,
  calculation: Awaited<ReturnType<typeof calculatePayrollForPeriod>>,
  payrollComputed: boolean,
): PayrollMomTotals => totalsFromSummaryAndRecords(period, calculation.summary, calculation.records, payrollComputed);

const loadPriorMonthComparison = async (
  period: string,
  pack: PayrollRunPack,
  company: PayrollCompany,
  currencySlice: PayrollCurrencySlice = 'ngn',
): Promise<{ totals: PayrollMomTotals | null; records: PayrollCalculationRecord[] }> => {
  const priorPeriod = previousPayrollPeriod(period);
  if (!priorPeriod) return { totals: null, records: [] };
  const periodState = await listPayrollPeriods();
  const periodRecord = periodState.periods.find((item) => item.period === priorPeriod) || null;
  const scheduleId = currencySlice === 'usd' ? 'dle-usd' : findPayrollScheduleScope(pack, company).id;
  let run = await getPayrollRunForPeriod(priorPeriod, pack, company, scheduleId).catch(() => null);
  if (!run && currencySlice === 'usd') {
    run = await getPayrollRunForPeriod(priorPeriod, pack, company, 'dle-salaries').catch(() => null);
  }
  const payrollComputed = isPayrollComputed(run, periodRecord);

  if (payrollComputed && run) {
    const snapshot = await readPayrollSnapshot(run.id).catch(() => null);
    if (shouldUseSnapshot(run, periodRecord, snapshot) && snapshot) {
      let calculation = await buildPayrollCalculationFromSnapshot(priorPeriod, snapshot);
      calculation = filterPayrollCalculationByPack(calculation, pack, company);
      // Dollar comparison uses the DLE USD run when that month has one, otherwise the legacy shared snapshot.
      if (currencySlice === 'usd') {
        calculation = applyCurrencySliceToCalculation(calculation, 'usd');
        const totals = totalsFromSummaryAndRecords(priorPeriod, calculation.summary, calculation.records, true, 'usd');
        if (totalsHaveFigures(totals)) return { totals, records: calculation.records };
        return { totals: null, records: [] };
      }
      const totals = totalsFromCalculation(priorPeriod, calculation, true);
      if (totalsHaveFigures(totals)) return { totals, records: ngnPayrollKpiRecords(calculation.records) as PayrollCalculationRecord[] };
    }
  }

  if (currencySlice === 'usd') return { totals: null, records: [] };

  if (run && (Number(run.grossPay || 0) || Number(run.netPay || 0) || Number(run.employerCost || 0) || Number(run.employeeCount || 0))) {
    return {
      totals: {
        period: priorPeriod,
        periodLabel: payrollPeriodLabel(priorPeriod),
        employees: Number(run.employeeCount || 0),
        grossPay: roundMoney(Number(run.grossPay || 0)),
        deductions: roundMoney(Number(run.deductions || 0)),
        netPay: roundMoney(Number(run.netPay || 0)),
        employerCost: roundMoney(Number(run.employerCost || 0)),
      },
      records: [],
    };
  }
  return { totals: null, records: [] };
};

const buildMonthOverMonthForScope = async (
  period: string,
  periodLabel: string,
  pack: PayrollRunPack,
  company: PayrollCompany,
  current: PayrollMomTotals,
  currentRecords: PayrollCalculationRecord[],
  includeMoneyDetails: boolean,
  currencySlice: PayrollCurrencySlice = 'ngn',
): Promise<PayrollMonthOverMonth> => {
  const previous = await loadPriorMonthComparison(period, pack, company, currencySlice);
  return buildPayrollMonthOverMonth({
    currentPeriod: period,
    currentPeriodLabel: periodLabel,
    current,
    previous: previous.totals,
    currentRecords,
    previousRecords: previous.records,
    includeMoneyDetails,
    currency: currencySlice === 'usd' ? 'USD' : 'NGN',
  });
};

/** Live totals for every pack in the period, not the amounts persisted on the run header.
 * Run headers are only rewritten by calculate/create-run/validate/submit, so reading them
 * makes the unselected pack show whatever the last compute happened to write, while the
 * selected pack shows today's figures. The period total is what the NGN Excel export
 * covers, so the cards can be reconciled against the workbook.
 */
const runMatchesSchedule = (run: UnifiedPayrollRun, scope: PayrollScheduleScope) =>
  resolvePayrollRunScheduleId(run) === scope.id;

/** Status comes from this schedule's own run. Dollar figures can still be read from the legacy DLE Salaries snapshot until DLE USD is calculated. */
const runsForSchedule = (
  runs: UnifiedPayrollRun[],
  scope: PayrollScheduleScope,
  periodRecord: { status: string } | null,
) => {
  const own = runs.find((run) => runMatchesSchedule(run, scope)) || null;
  if (scope.id !== 'dle-usd') return { statusRun: own, calculationRun: own };
  const legacy = runs.find((run) => runMatchesSchedule(run, findPayrollScheduleScope('salaried', 'DLE'))) || null;
  if (!own) return { statusRun: legacy, calculationRun: legacy };
  if (!isPayrollComputed(own, periodRecord) && legacy && isPayrollComputed(legacy, periodRecord)) {
    return { statusRun: own, calculationRun: legacy };
  }
  return { statusRun: own, calculationRun: own };
};

const periodCanGainRuns = (periodRecord: { status: string } | null) => periodRecord?.status !== 'Closed';

const buildPackTotals = async (
  period: string,
  packRunsSource: UnifiedPayrollRun[],
  periodRecord: { status: string } | null,
  selected: { pack: PayrollRunPack; company: PayrollCompany; calculation: Awaited<ReturnType<typeof calculatePayrollForPeriod>>; payrollComputed: boolean },
) => {
  const scheduleTotals = await Promise.all(PAYROLL_SCHEDULE_SCOPES.map(async (scope) => {
    const { statusRun, calculationRun } = runsForSchedule(packRunsSource, scope, periodRecord);
    const selectedScheduleId = findPayrollScheduleScope(selected.pack, selected.company).id;
    const resolved = scope.id === selectedScheduleId
      ? { calculation: selected.calculation, payrollComputed: selected.payrollComputed }
      : await resolvePeriodCalculation(period, calculationRun, periodRecord, scope.pack, scope.company).catch(() => null);
    const sliced = resolved
      ? applyCurrencySliceToCalculation(resolved.calculation, scope.currencySlice)
      : null;
    const summary = sliced?.summary;
    return {
      id: scope.id,
      pack: scope.pack,
      company: scope.company,
      packLabel: scope.label,
      href: scope.href,
      runId: statusRun?.id || null,
      status: statusRun?.status || 'Draft',
      computed: Boolean(resolved?.payrollComputed),
      employeeCount: Number(summary?.payrollEligible || summary?.employees || 0),
      readyEmployees: Number(summary?.readyEmployees || summary?.ready || 0),
      grossPay: roundMoney(Number(summary?.grossPay || 0)),
      deductions: roundMoney(Number(summary?.deductions || 0)),
      netPay: roundMoney(Number(summary?.netPay || 0)),
    };
  }));
  const totals = PAYROLL_RUN_PACKS.map((pack) => {
    // Period totals reconcile to the NGN workbook. DLE USD stays on its own card.
    const items = scheduleTotals.filter((item) => item.pack === pack && item.id !== 'dle-usd');
    return {
      pack,
      packLabel: payrollRunPackShortLabel(pack),
      runId: items.find((item) => item.company === selected.company)?.runId || items[0]?.runId || null,
      status: items.find((item) => item.company === selected.company)?.status || items[0]?.status || 'Draft',
      computed: items.some((item) => item.computed),
      employeeCount: items.reduce((sum, item) => sum + item.employeeCount, 0),
      readyEmployees: items.reduce((sum, item) => sum + item.readyEmployees, 0),
      grossPay: roundMoney(items.reduce((sum, item) => sum + item.grossPay, 0)),
      deductions: roundMoney(items.reduce((sum, item) => sum + item.deductions, 0)),
      netPay: roundMoney(items.reduce((sum, item) => sum + item.netPay, 0)),
    };
  });

  const periodTotals = scheduleTotals
    .filter((item) => item.id !== 'dle-usd')
    .reduce(
    (acc, item) => ({
      employeeCount: acc.employeeCount + item.employeeCount,
      readyEmployees: acc.readyEmployees + item.readyEmployees,
      grossPay: roundMoney(acc.grossPay + item.grossPay),
      deductions: roundMoney(acc.deductions + item.deductions),
      netPay: roundMoney(acc.netPay + item.netPay),
      computedPacks: acc.computedPacks + (item.computed ? 1 : 0),
    }),
    { employeeCount: 0, readyEmployees: 0, grossPay: 0, deductions: 0, netPay: 0, computedPacks: 0 },
  );

  return {
    packTotals: totals,
    scheduleTotals,
    periodTotals: { ...periodTotals, allPacksComputed: periodTotals.computedPacks === PAYROLL_SCHEDULE_SCOPES.length },
  };
};

const mapRunForProcessing = (run: Awaited<ReturnType<typeof getPayrollRunForPeriod>>) => {
  if (!run) return null;
  const pack = resolvePayrollRunPack(run);
  const company = resolvePayrollRunCompany(run);
  const scheduleId = resolvePayrollRunScheduleId(run);
  const scope = payrollScheduleScopeById(scheduleId);
  return {
        id: run.id,
        period: run.period,
        periodLabel: payrollRunPeriodLabelForPack(payrollPeriodLabel(run.period), pack, company, scheduleId),
        pack,
        company,
        scheduleId,
        packLabel: scope?.label || payrollRunPackShortLabel(pack),
        status: run.status,
        employeeCount: run.employeeCount,
        grossPay: run.grossPay,
        netPay: run.netPay,
        totalDeductions: run.deductions,
        employerCost: run.employerCost,
        exceptionCount: run.exceptionCount,
        createdAt: run.createdAt,
        createdBy: run.createdBy,
        updatedAt: run.updatedAt,
        updatedBy: run.updatedBy,
        validatedAt: run.validatedAt || null,
        validatedBy: run.validatedBy || null,
        submittedAt: run.submittedAt || null,
        submittedBy: run.submittedBy || null,
        hrReviewedAt: run.hrReviewedAt || null,
        hrReviewedBy: run.hrReviewedBy || null,
        financeReviewedAt: run.financeReviewedAt || null,
        financeReviewedBy: run.financeReviewedBy || null,
        cfoReviewedAt: run.cfoReviewedAt || null,
        cfoReviewedBy: run.cfoReviewedBy || null,
        approvedAt: run.approvedAt || null,
        approvedBy: run.approvedBy || null,
        releasedAt: run.releasedAt || null,
        releasedBy: run.releasedBy || null,
        payslipsGeneratedAt: run.payslipsGeneratedAt || null,
        bankScheduleGeneratedAt: run.bankScheduleGeneratedAt || null,
        statutorySchedulesGeneratedAt: run.statutorySchedulesGeneratedAt || null,
        postedAt: run.postedAt || null,
        lastReminderAt: run.lastReminderAt || null,
        lastReminderStageId: run.lastReminderStageId || null,
        artifacts: run.artifacts || [],
        audit: (run.audit || []).map((entry) => ({
          at: entry.at,
          actor: entry.user,
          action: entry.action,
          from: entry.oldValue || undefined,
          to: entry.newValue || undefined,
          note: entry.comment || entry.reason || undefined,
        })),
  };
};

const knownPayrollPeriods = async (runs: Awaited<ReturnType<typeof listPayrollRuns>>, currentPeriod: string) => {
  const periodState = await listPayrollPeriods();
  const seeded = [periodState.activePeriod, ...periodState.periods.map((item) => item.period), currentPeriod];
  return Array.from(new Set([...seeded, ...runs.map((run) => run.period)]))
    .filter(Boolean)
    .sort((a, b) => b.localeCompare(a))
    .map((period) => {
      const periodRuns = runs.filter((item) => item.period === period);
      const run = periodRuns.find((item) => resolvePayrollRunPack(item) === 'salaried') || periodRuns[0];
      const periodRecord = periodState.periods.find((item) => item.period === period);
      return {
        period,
        periodLabel: payrollPeriodLabel(period),
        status: run?.status || periodRecord?.status || 'Draft',
        employeeCount: periodRuns.reduce((sum, item) => sum + Number(item.employeeCount || 0), 0),
        netPay: periodRuns.reduce((sum, item) => sum + Number(item.netPay || 0), 0),
        packs: periodRuns.map((item) => ({
          pack: resolvePayrollRunPack(item),
          company: resolvePayrollRunCompany(item),
          status: item.status,
          netPay: item.netPay,
          employeeCount: item.employeeCount,
        })),
      };
    });
};

const buildPackPayload = async (
  period: string,
  pack: PayrollRunPack,
  run: UnifiedPayrollRun | null,
  periodRecord: { status: string } | null,
  canViewMoney: boolean,
  company: PayrollCompany = 'DLE',
  scheduleScope?: PayrollScheduleScope | null,
  calculationRun?: UnifiedPayrollRun | null,
) => {
  const scope = scheduleScope || findPayrollScheduleScope(pack, company);
  const statusRun = run ? { ...run, pack: resolvePayrollRunPack(run) || pack, company: resolvePayrollRunCompany(run) || company, scheduleId: scope.id } : null;
  const sourceRun = calculationRun || statusRun;
  let resolved = await resolvePeriodCalculation(period, sourceRun, periodRecord, pack, company);
  let calculation = applyCurrencySliceToCalculation(resolved.calculation, scope.currencySlice);
  if (
    scope.currencySlice === 'usd'
    && calculation.records.length === 0
    && sourceRun
    && resolvePayrollRunScheduleId(sourceRun) !== 'dle-usd'
  ) {
    const live = await calculatePayrollForPeriod(period, { pack: scope.pack, company: scope.company });
    calculation = applyCurrencySliceToCalculation(live, 'usd');
    resolved = { ...resolved, calculation: live, payrollComputed: resolved.payrollComputed || calculation.records.length > 0 };
  }
  const dataMode = resolved.dataMode;
  const payrollComputed = resolved.payrollComputed;
  const totals = totalsFromSummaryAndRecords(period, calculation.summary, calculation.records, payrollComputed, scope.currencySlice);
  const presentMoney = (value: number | null | undefined, fallback: number) => {
    if (!payrollComputed) return roundMoney(Number(value || 0));
    return value == null || (Math.abs(Number(value || 0)) < 0.005 && Math.abs(fallback) >= 0.005)
      ? roundMoney(fallback)
      : value;
  };

  const summary = canViewMoney
    ? calculation.summary
    : {
        ...calculation.summary,
        basePay: null,
        allowances: null,
        grossPay: null,
        totalDeductions: null,
        deductions: null,
        netPay: null,
        employerCost: null,
        sageGrossPay: null,
        sageNetPay: null,
        grossVariance: null,
        netVariance: null,
        averageDeductionRatio: null,
      };
  const displaySummary = canViewMoney
    ? {
        ...summary,
        grossPay: presentMoney(summary.grossPay, totals.grossPay),
        totalDeductions: presentMoney(summary.totalDeductions, totals.deductions),
        deductions: presentMoney(summary.deductions, totals.deductions),
        netPay: presentMoney(summary.netPay, totals.netPay),
        employerCost: presentMoney(summary.employerCost, totals.employerCost),
        scheduleGrossPay: presentMoney(summary.scheduleGrossPay, totals.grossPay),
        scheduleNetPay: presentMoney(summary.scheduleNetPay, totals.netPay),
      }
    : summary;

  return {
    pack,
    company,
    packLabel: scope.label,
    scheduleId: scope.id,
    generatedAt: calculation.generatedAt,
    source: calculation.source,
    dataSource: calculation.dataSource,
    enterpriseSourceActive: calculation.enterpriseSourceActive,
    configurations: calculation.configurations,
    run: mapRunForProcessing(statusRun),
    dataMode,
    payrollComputed,
    summary: displaySummary,
    records: canViewMoney ? calculation.records : maskPayrollCalculationRecords(calculation.records),
    breakdowns: {
      byPayrollGroup: calculation.breakdowns.byPayrollGroup.map((item) =>
        canViewMoney ? item : { ...item, grossPay: null, netPay: null },
      ),
      byComponent: canViewMoney ? calculation.breakdowns.byComponent : [],
    },
    controls: calculation.controls,
    approvalWorkflow: {
      stageLabel: resolvePayrollApprovalStageLabel(statusRun),
      nextOwner: resolvePayrollApprovalNextOwner(statusRun),
      stages: getPayrollApprovalStageState(statusRun),
      currentOwnerHint: resolvePayrollApprovalNextOwner(statusRun),
    },
  };
};

export const buildProcessingPayload = async (
  request: Request,
  requestedPeriod?: string,
  requestedPack?: string | null,
  requestedCompany?: string | null,
  requestedScheduleId?: string | null,
) => {
  const { role, processingPerms } = await payrollSessionContext(request);
  const perms = processingPerms;
  const period = requestedPeriod || (await getActivePayrollPeriod());
  const scheduleFromId = payrollScheduleScopeById(requestedScheduleId);
  const pack = scheduleFromId?.pack || normalizePayrollRunPack(requestedPack) || 'salaried';
  const company = scheduleFromId?.company || normalizePayrollCompany(requestedCompany) || 'DLE';
  const scope = scheduleFromId || findPayrollScheduleScope(pack, company);
  const periodState = await listPayrollPeriods();
  const periodRecord = periodState.periods.find((item) => item.period === period) || null;

  const [runs, periodPackRuns] = await Promise.all([
    listPayrollRuns(),
    listPayrollRunsForPeriod(period),
  ]);

  let packRuns = periodPackRuns;
  const missingScope = payrollRunScopes().some(
    (item) => !packRuns.some((run) => runMatchesSchedule(run, item)),
  );
  if (periodCanGainRuns(periodRecord) && (!packRuns.length || missingScope)) {
    packRuns = await ensurePayrollRunsForPeriod(period, payrollPeriodLabel(period), 'System');
  }

  const packPayloads = await Promise.all(
    PAYROLL_SCHEDULE_SCOPES.map(async (item) => {
      const { statusRun, calculationRun } = runsForSchedule(packRuns, item, periodRecord);
      return buildPackPayload(period, item.pack, statusRun, periodRecord, perms.canViewMoney, item.company, item, calculationRun);
    }),
  );
  const activePack = packPayloads.find((item) => item.scheduleId === scope.id)
    || packPayloads.find((item) => item.pack === pack && item.company === company && item.scheduleId !== 'dle-usd')
    || packPayloads[0];
  const currentTotals = totalsFromSummaryAndRecords(
    period,
    activePack.summary,
    activePack.records,
    Boolean(activePack.payrollComputed),
    scope.currencySlice,
  );
  const monthOverMonth = await buildMonthOverMonthForScope(
    period,
    payrollPeriodLabel(period),
    pack,
    company,
    currentTotals,
    (scope.currencySlice === 'usd'
      ? activePack.records
      : ngnPayrollKpiRecords(activePack.records as PayrollCalculationRecord[])) as PayrollCalculationRecord[],
    perms.canViewMoney,
    scope.currencySlice,
  );

  const payrollFx = await resolvePayrollRunUsdNgnRate(period).catch(() => null);
  const fx = {
    rate: Number(payrollFx?.rate || 0) || 1620,
    rateDate: payrollFx?.rateDate || new Date().toISOString().slice(0, 10),
    source: payrollFx?.source || 'Fallback',
  };

  let priorTotalsNgn: PayrollMomTotals | null = null;
  let priorSchedules: ReturnType<typeof buildPayrollSalariesSummary>['schedules'] | null = null;
  let priorTotalEarningsNgn: number | null = null;
  const priorPeriod = previousPayrollPeriod(period);
  if (priorPeriod) {
    const priorResolved = await resolvePayrollRunUsdNgnRate(priorPeriod).catch(() => null);
    const priorFx = {
      rate: Number(priorResolved?.rate || fx.rate || 0) || 1620,
      rateDate: priorResolved?.rateDate || fx.rateDate,
      source: priorResolved?.source || fx.source || 'Fallback',
    };
    const priorRuns = await listPayrollRunsForPeriod(priorPeriod).catch(() => []);
    const priorPeriodRecord = periodState.periods.find((item) => item.period === priorPeriod) || null;
    const priorPacks = (await Promise.all(PAYROLL_SCHEDULE_SCOPES.map(async (item) => {
      const { statusRun: priorStatusRun, calculationRun: priorCalculationRun } = runsForSchedule(priorRuns, item, priorPeriodRecord);
      const resolved = await resolvePeriodCalculation(priorPeriod, priorCalculationRun, priorPeriodRecord, item.pack, item.company).catch(() => null);
      if (!resolved) return null;
      const sliced = applyCurrencySliceToCalculation(resolved.calculation, item.currencySlice);
      return {
        scheduleId: item.id,
        packLabel: item.label,
        pack: item.pack,
        company: item.company,
        payrollComputed: resolved.payrollComputed,
        run: {
          status: priorStatusRun?.status || 'Computed',
          employeeCount: Number(sliced.summary.employees || sliced.records.length || 0),
        },
        summary: sliced.summary,
        records: sliced.records,
      };
    }))).filter((item): item is NonNullable<typeof item> => Boolean(item));
    if (priorPacks.length) {
      const priorSummary = buildPayrollSalariesSummary({
        period: priorPeriod,
        packs: priorPacks,
        lockedFx: {
          rate: Number(priorFx.rate || 0) || Number(fx.rate || 0) || 1620,
          rateDate: priorFx.rateDate,
          source: priorFx.source || 'finance.FxRates',
        },
      });
      priorTotalsNgn = {
        period: priorPeriod,
        periodLabel: priorSummary.periodLabel,
        employees: priorSummary.headcount.total,
        grossPay: priorSummary.totalsNgn.grossPay,
        deductions: priorSummary.totalsNgn.deductions,
        netPay: priorSummary.totalsNgn.netPay,
        employerCost: priorSummary.totalsNgn.employerCost,
      };
      priorSchedules = priorSummary.schedules;
      priorTotalEarningsNgn = priorSummary.totalsNgn.totalEarnings;
    }
  }

  const salariesSummary = buildPayrollSalariesSummary({
    period,
    packs: packPayloads,
    lockedFx: {
      rate: Number(fx.rate || 0) || 1620,
      rateDate: fx.rateDate,
      source: fx.source || 'finance.FxRates',
    },
    priorTotalsNgn,
    priorTotalEarningsNgn,
    priorSchedules,
  });

  const responsePacks = packPayloads.map((item) => (
    item.scheduleId === activePack.scheduleId ? item : { ...item, records: [] }
  ));

  return {
    generatedAt: activePack.generatedAt,
    source: activePack.source,
    dataSource: activePack.dataSource,
    enterpriseSourceActive: activePack.enterpriseSourceActive,
    period,
    periodLabel: payrollRunPeriodLabelForPack(payrollPeriodLabel(period), pack, company, scope.id),
    pack: activePack.pack,
    company,
    packLabel: activePack.packLabel,
    scheduleId: scope.id,
    role,
    permissions: perms,
    monthOverMonth,
    salariesSummary,
    run: activePack.run,
    runs: runs.slice(0, 24).map((item) => mapRunForProcessing(item)).filter(Boolean),
    packRuns: responsePacks.map((item) => item.run).filter(Boolean),
    packs: responsePacks,
    availablePeriods: await knownPayrollPeriods(runs, period),
    configurations: activePack.configurations,
    summary: activePack.summary,
    records: activePack.records,
    breakdowns: activePack.breakdowns,
    controls: [
      ...activePack.controls,
      {
        id: 'approval',
        label: 'Segregated Approval',
        status: activePack.run?.status || 'Draft',
        detail: `HR Manager → Finance Manager → CFO → MD/CEO for ${activePack.packLabel}. Timesheet HR ack feeds OT/daily-rate; this run approval is the executive schedule sign-off.`,
        tone: activePack.run?.status === 'Posted' || activePack.run?.status === 'Locked' || activePack.run?.status === 'Approved' ? 'green' : 'violet',
      },
      {
        id: 'schedule-split',
        label: 'Payroll schedules',
        status: 'Split cost',
        detail: 'DLE Salaries (NGN), DLE USD, DLPC Salaries, DLE Day-rate, and DLPC Day-rate. Each schedule has its own approval. Open and close still apply to the whole month.',
        tone: 'cyan',
      },
    ],
    approvalWorkflow: activePack.approvalWorkflow,
  };
};

const mapManagementRun = (item: Awaited<ReturnType<typeof listPayrollRuns>>[number]) => {
  const pack = resolvePayrollRunPack(item);
  const company = resolvePayrollRunCompany(item);
  const scheduleId = resolvePayrollRunScheduleId(item);
  const scope = payrollScheduleScopeById(scheduleId);
  return {
  id: item.id,
  period: item.period,
  pack,
  company,
  scheduleId,
  packLabel: scope?.label || payrollRunPackShortLabel(pack),
  status: item.status,
  employeeCount: item.employeeCount,
  grossPay: item.grossPay,
  deductions: item.deductions,
  netPay: item.netPay,
  createdAt: item.createdAt,
  createdBy: item.createdBy,
  validatedAt: item.validatedAt || null,
  validatedBy: item.validatedBy || null,
  submittedAt: item.submittedAt || null,
  submittedBy: item.submittedBy || null,
  hrReviewedAt: item.hrReviewedAt || null,
  hrReviewedBy: item.hrReviewedBy || null,
  financeReviewedAt: item.financeReviewedAt || null,
  financeReviewedBy: item.financeReviewedBy || null,
  cfoReviewedAt: item.cfoReviewedAt || null,
  cfoReviewedBy: item.cfoReviewedBy || null,
  approvedAt: item.approvedAt || null,
  approvedBy: item.approvedBy || null,
  releasedAt: item.releasedAt || null,
  releasedBy: item.releasedBy || null,
  lockedAt: item.lockedAt || null,
  payslipsGeneratedAt: item.payslipsGeneratedAt || null,
  payslipsGeneratedBy: item.payslipsGeneratedBy || null,
  bankScheduleGeneratedAt: item.bankScheduleGeneratedAt || null,
  bankScheduleGeneratedBy: item.bankScheduleGeneratedBy || null,
  statutorySchedulesGeneratedAt: item.statutorySchedulesGeneratedAt || null,
  statutorySchedulesGeneratedBy: item.statutorySchedulesGeneratedBy || null,
  postedAt: item.postedAt || null,
  postedBy: item.postedBy || null,
  closedAt: item.closedAt || null,
  reopenedAt: item.reopenedAt || null,
  reopenedBy: item.reopenedBy || null,
  reopenReason: item.reopenReason || null,
  artifacts: item.artifacts || [],
  };
};

export const buildManagementPayload = async (
  request: Request,
  requestedPeriod?: string,
  requestedPack?: string | null,
  requestedCompany?: string | null,
) => {
  const { role, permissions, isGlobalAdmin, session } = await payrollSessionContext(request);
  const perms = managementPermissions(role, { isGlobalAdmin, permissions });
  const identity = {
    isGlobalAdmin,
    roles: session?.roles || [],
    employeeCode: session?.employeeCode,
    username: session?.username,
  };
  const restrictedApprover = isRestrictedPayrollStageApprover(identity);
  const financeOnlyAccess = restrictedApprover
    ? hasBankFinanceAccess(permissions || [])
    : isFinancePayrollOnlyUser(permissions || [], identity);
  const fullPayrollAccess = !restrictedApprover && (hasFullPayrollManagementAccess(permissions || []) || Boolean(isGlobalAdmin));
  const salaryReviewAccess = restrictedApprover || (!fullPayrollAccess && hasPayrollSalaryReviewAccess(permissions || []));
  const period = requestedPeriod || (await getActivePayrollPeriod());
  const periodState = await listPayrollPeriods();
  const pack = normalizePayrollRunPack(requestedPack) || 'salaried';
  // Pay Setup may request company=all so DLE + DLPC salary rows load together.
  const allCompanies = String(requestedCompany || '').trim().toLowerCase() === 'all';
  const setupView = new URL(request.url).searchParams.get('view')?.trim().toLowerCase() === 'setup';
  const company: PayrollCompany | null = allCompanies
    ? null
    : (normalizePayrollCompany(requestedCompany) || 'DLE');
  const scopeCompany: PayrollCompany = company || 'DLE';
  const scope = findPayrollScheduleScope(pack, scopeCompany);
  const [runs, periodPackRuns, auditTrail] = await Promise.all([
    listPayrollRuns(),
    listPayrollRunsForPeriod(period),
    listPayrollAudit(50),
  ]);
  const periodRecord = periodState.periods.find((item) => item.period === period) || null;
  let packRunsSource = periodPackRuns;
  const missingScope = payrollRunScopes().some(
    (item) => !packRunsSource.some((run) => runMatchesSchedule(run, item)),
  );
  if (periodCanGainRuns(periodRecord) && (!packRunsSource.length || missingScope)) {
    packRunsSource = await ensurePayrollRunsForPeriod(period, payrollPeriodLabel(period), 'System');
  }
  // company=all must not bind to a single DLE/DLPC run snapshot (that would drop the other site).
  const selectedRun = allCompanies
    ? null
    : (
      packRunsSource.find((item) => runMatchesSchedule(item, scope))
      || (await getPayrollRunForPeriod(period, pack, scopeCompany, scope.id))
      || null
    );
  const anyRunComputed = packRunsSource.some((item) => isPayrollComputed(item, periodRecord));
  const resolvedParts = allCompanies
    ? await Promise.all((['DLE', 'DLPC'] as PayrollCompany[]).map((itemCompany) => {
      const itemScope = findPayrollScheduleScope(pack, itemCompany);
      const itemRun = packRunsSource.find((item) => runMatchesSchedule(item, itemScope)) || null;
      return resolvePeriodCalculation(period, itemRun, periodRecord, pack, itemCompany, {
        preserveStandingAmounts: true,
        anyRunComputed,
      });
    }))
    : [await resolvePeriodCalculation(
      period,
      selectedRun,
      periodRecord,
      pack,
      company,
      {
        preserveStandingAmounts: setupView,
        anyRunComputed: undefined,
      },
    )];
  const calculation = allCompanies
    ? refreshCalculationFromRecords(resolvedParts[0].calculation, resolvedParts.flatMap((part) => part.calculation.records))
    : resolvedParts[0].calculation;
  const dataMode = resolvedParts.every((part) => part.dataMode === 'snapshot') ? 'snapshot' as const : resolvedParts[0].dataMode;
  const payrollComputed = resolvedParts.some((part) => part.payrollComputed);
  const payrollInputsChanged = resolvedParts.some((part) => Boolean(part.inputsChanged));
  const { packTotals, scheduleTotals, periodTotals } = await buildPackTotals(period, packRunsSource, periodRecord, {
    pack,
    company: scopeCompany,
    calculation,
    payrollComputed,
  });
  const currentRun = selectedRun && selectedRun.period === period ? mapManagementRun(selectedRun) : null;
  const mappedRuns = runs.map(mapManagementRun);
  const packRuns = packRunsSource.map(mapManagementRun);
  const records = perms.canViewMoney ? calculation.records : maskPayrollCalculationRecords(calculation.records);
  const exceptions = calculation.records
    .filter((record) => record.exceptionCount > 0)
    .flatMap((record) =>
      record.exceptions.map((issue, index) => ({
        id: `${record.employeeId}-${index}`,
        employeeId: record.employeeId,
        employeeName: record.fullName,
        issue,
        severity: record.riskSeverity,
        owner: issue.includes('Pay amount') || issue.includes('Payroll group') ? 'Payroll Officer' : issue.includes('status') ? 'HR Manager' : 'HR Officer',
      })),
    );

  const blocked = calculation.summary.blockedEmployees;
  const workflowStatus = currentRun?.status || (periodRecord?.status === 'Closed' ? 'Closed' : periodRecord?.status === 'Open' ? 'Draft' : periodRecord?.status || 'Draft');
  const journal = await buildPayrollJournalWorkspace({
    calculation,
    run: selectedRun,
    pack,
  }).catch(() => null);
  const monthOverMonth = await buildMonthOverMonthForScope(
    period,
    payrollPeriodLabel(period),
    pack,
    scopeCompany,
    totalsFromSummaryAndRecords(period, calculation.summary, calculation.records, payrollComputed),
    ngnPayrollKpiRecords(calculation.records) as PayrollCalculationRecord[],
    perms.canViewMoney,
  );

  return {
    generatedAt: calculation.generatedAt,
    source: `${calculation.dataSource.source} and unified payroll engine`,
    dataSource: calculation.dataSource,
    role,
    permissions: perms,
    access: { financeOnlyAccess, salaryReviewAccess },
    period,
    periodLabel: allCompanies
      ? `${payrollPeriodLabel(period)} · All companies`
      : payrollRunPeriodLabelForPack(payrollPeriodLabel(period), pack, scopeCompany),
    pack,
    company: allCompanies ? null : scopeCompany,
    packLabel: allCompanies
      ? (pack === 'daily-rate' ? 'All Day-rate' : 'All Salaries (DLE + DLPC)')
      : scope.label,
    scheduleId: allCompanies ? null : scope.id,
    dataMode,
    payrollComputed,
    payrollInputsChanged,
    monthOverMonth,
    isViewingActivePeriod: period === periodState.activePeriod,
    activePeriod: periodState.activePeriod,
    activePeriodLabel: payrollPeriodLabel(periodState.activePeriod),
    periodRecord: periodRecord
      ? {
          period: periodRecord.period,
          periodLabel: periodRecord.periodLabel,
          status: periodRecord.status,
          paymentDate: periodRecord.paymentDate,
          openedAt: periodRecord.openedAt,
          openedBy: periodRecord.openedBy,
          closedAt: periodRecord.closedAt,
          closedBy: periodRecord.closedBy,
        }
      : null,
    periods: periodState.periods.map((item) => {
      const itemPackRuns = runs.filter((row) => row.period === item.period);
      const periodRun = itemPackRuns.find((row) => runMatchesSchedule(row, scope))
        || itemPackRuns.find((row) => resolvePayrollRunPack(row) === pack)
        || itemPackRuns[0];
      return {
        period: item.period,
        periodLabel: item.periodLabel,
        status: item.status,
        runStatus: periodRun?.status || null,
        runId: periodRun?.id || null,
        packs: itemPackRuns.map((row) => ({
          pack: resolvePayrollRunPack(row),
          company: resolvePayrollRunCompany(row),
          status: row.status,
          netPay: row.netPay,
          employeeCount: row.employeeCount,
          runId: row.id,
        })),
        isActive: item.period === periodState.activePeriod,
        paymentDate: item.paymentDate,
        openedAt: item.openedAt,
        closedAt: item.closedAt,
      };
    }),
    summary: {
      totalEmployees: calculation.summary.employees,
      payrollEligible: calculation.summary.payrollEligible,
      readyEmployees: calculation.summary.readyEmployees,
      reviewEmployees: calculation.summary.reviewEmployees,
      readinessReadyEmployees: calculation.summary.readinessReadyEmployees,
      readinessAwaitingTimesheetEmployees: calculation.summary.readinessAwaitingTimesheetEmployees,
      readinessReviewEmployees: calculation.summary.readinessReviewEmployees,
      readinessBlockedEmployees: calculation.summary.readinessBlockedEmployees,
      blockedEmployees: calculation.summary.blockedEmployees,
      payrollCoveragePct: calculation.summary.employees
        ? Math.round((calculation.records.filter((record) => record.setupAssignedToPayroll).length / calculation.summary.employees) * 1000) / 10
        : 0,
      grossPay: payrollComputed ? roundMoney(calculation.summary.grossPay) : null,
      deductions: payrollComputed ? roundMoney(calculation.summary.deductions) : null,
      netPay: payrollComputed ? roundMoney(calculation.summary.netPay) : null,
      scheduleNetPay: Number(calculation.summary.scheduleNetPay || 0) || null,
      scheduleGrossPay: Number(calculation.summary.scheduleGrossPay || 0) || null,
      basePay: payrollComputed ? roundMoney(calculation.summary.basePay) : null,
      allowances: payrollComputed ? roundMoney(calculation.summary.allowances) : null,
      exceptionCount: calculation.summary.exceptionCount,
      deferredExceptionCount: calculation.summary.deferredExceptionCount,
    },
    packTotals,
    scheduleTotals,
    periodTotals,
    toleranceMode: calculation.toleranceMode,
    enterpriseSourceActive: calculation.enterpriseSourceActive,
    currentRun,
    packRuns,
    runs: mappedRuns.sort((a, b) => {
      if (a.period === period) return -1;
      if (b.period === period) return 1;
      return b.period.localeCompare(a.period);
    }),
    records,
    exceptions,
    breakdowns: {
      byPayrollGroup: calculation.breakdowns.byPayrollGroup,
      byDepartment: calculation.breakdowns.byDepartment.slice(0, 12),
      byEmploymentType: calculation.breakdowns.byEmploymentType,
    },
    controls: [
      { id: 'master-data', label: 'Master Data Validation', status: blocked ? 'Attention Required' : 'Passed', tone: blocked ? 'red' : 'green' },
      { id: 'statutory', label: 'PAYE, Pension, Statutory Funds', status: 'Calculated', tone: 'blue' },
      { id: 'approval', label: 'Segregated Approval', status: workflowStatus, tone: 'violet' },
      { id: 'audit', label: 'Payroll Audit Trail', status: 'Enabled', tone: 'cyan' },
    ],
    workflow: {
      currentStatus: workflowStatus,
      nextOwner: blocked
        ? 'Payroll Officer'
        : !currentRun?.validatedAt
          ? 'Payroll Supervisor'
          : !currentRun?.submittedAt
            ? 'Payroll Officer'
            : !currentRun?.hrReviewedAt
              ? 'HR Manager'
              : !currentRun?.financeReviewedAt
                ? 'Finance Manager'
            : !currentRun?.cfoReviewedAt
              ? 'CFO'
              : !currentRun?.approvedAt
                ? 'MD / CEO'
                : !currentRun?.releasedAt
                    ? 'Payroll Supervisor'
                    : !currentRun?.payslipsGeneratedAt || !currentRun?.bankScheduleGeneratedAt || !currentRun?.statutorySchedulesGeneratedAt
                      ? 'Payroll Officer'
                      : 'Payroll Officer',
      blockedActions: [
        ...(blocked ? ['Approval is blocked until validation exceptions are resolved.'] : []),
        ...(!currentRun?.approvedAt ? ['Payslip publishing, bank schedule generation, and journal posting require CFO approval.'] : []),
        ...(currentRun?.approvedAt && !currentRun.bankScheduleGeneratedAt ? ['Bank schedule must be generated before posting and closing.'] : []),
        ...(currentRun?.approvedAt && !currentRun.statutorySchedulesGeneratedAt ? ['Statutory schedules must be generated before posting and closing.'] : []),
        ...(currentRun?.postedAt && !currentRun.payslipsGeneratedAt ? ['Payslips must be published before period close.'] : []),
      ],
      approvalStage: blocked ? 'Validation' : resolvePayrollApprovalStageLabel(currentRun as UnifiedPayrollRun | null),
      stages: getPayrollApprovalStageState(currentRun as UnifiedPayrollRun | null),
    },
    auditTrail,
    artifacts: currentRun?.artifacts || [],
    journal,
    deferredExceptionCount: calculation.summary.deferredExceptionCount,
  };
};
