import {
  activatePayrollPeriod,
  closePayrollPeriodRecord,
  createPayrollPeriod,
  ensurePayrollPeriod,
  openPayrollPeriod,
  payrollPeriodLabel,
  reopenPayrollPeriodRecord,
} from '@/lib/payroll-period-store';
import { buildPayrollCalculationFromSnapshot, calculatePayrollForPeriod } from '@/lib/payroll-calculation-service';
import { PAYSLIP_REQUIRES_RELEASED_RESULT, recordsForPayslipPublication } from '@/lib/payroll-payslip-publication';
import { persistAppliedPayrollSchedulesToHris } from '@/lib/payroll-schedule-hris-persist';
import { payrollExcelAmountOverlayApplies } from '@/lib/payroll-source-of-truth';
import { assertStoredDayrateScheduleVisible } from '@/lib/dayrate-schedule-upload-sql';
import { assertStoredSalaryScheduleVisible } from '@/lib/salary-schedule-upload-sql';
import {
  appendPayrollArtifact,
  appendPayrollAudit,
  capturePayrollSnapshot,
  ensurePayrollRun,
  readPayrollSnapshot,
  ensurePayrollRunsForPeriod,
  freezePayrollRunFx,
  getPayrollRun,
  getPayrollRunForPeriod,
  listPayrollRunsForPeriod,
  payrollRunPeriodLabelForPack,
  resolvePayrollRunCompany,
  resolvePayrollRunPack,
  resolvePayrollRunScheduleId,
  savePayrollRun,
  type PayrollRunPack,
  type UnifiedPayrollRun,
  type UnifiedPayrollRunStatus,
} from '@/lib/payroll-run-store';
import {
  normalizePayrollRunPack,
  PAYROLL_RUN_PACKS,
  payrollRunPackShortLabel,
} from '@/lib/payroll-employee-classification';
import {
  payrollPeriodCloseError,
  payrollRunSatisfiesPeriodClose,
} from '@/lib/payroll-period-close';
import {
  PAYROLL_SCHEDULE_SCOPES,
  normalizePayrollCompany,
  payrollScheduleScopeById,
  type PayrollCompany,
} from '@/lib/payroll-schedule-scope';
import { applyCurrencySliceToCalculation } from '@/lib/payroll-payload-service';
import { payrollRunScopeMismatchMessage } from '@/lib/payroll-run-scope-guard';
import type { PayrollSessionRole } from '@/lib/payroll-session';
import {
  clearPayrollApprovalReminder,
  clearPayrollApprovalSignoffs,
  isPayrollRunInApproval,
  normalizePayrollApprovalAction,
  PAYROLL_RERUN_REASON_MIN_LENGTH,
  payrollApprovalStageGateMessage,
  payrollApprovalSignoffsAffectedByRerun,
  resolvePayrollApprovalActionForRun,
  type PayrollApprovalStageId,
} from '@/lib/payroll-approval-workflow';
import {
  notifyNextPayrollApprovalStage,
  notifyPayrollApprovalsReset,
  notifyPayrollFullyApproved,
  notifyPayrollRejected,
  notifyPayrollReleased,
  notifyPayrollRevisionRequested,
  notifyPayrollStageCompleted,
  notifyPayrollSubmitted,
} from '@/lib/payroll-approval-notification-service';
import { invalidateHrisEmployeeCaches } from '@/lib/hris-employee-cache';
import { invalidatePayrollEmployeeCache } from '@/lib/payroll-employee-source';
import {
  assertPayrollCutoverBackupBeforeOpen,
  runPayrollCutoverBackup,
} from '@/lib/payroll-cutover-backup-service';
import {
  postPayrollJournalBatch,
  reversePayrollJournalBatch,
} from '@/lib/payroll-journal-service';

type WorkflowInput = {
  action: string;
  period: string;
  actor: string;
  role: PayrollSessionRole;
  reason?: string;
  comment?: string;
  ip?: string | null;
  paymentDate?: string | null;
  isGlobalAdmin?: boolean;
  baseUrl?: string | null;
  /** Target pack for approval / artifact actions. Calculate/create without pack+company updates every schedule. */
  pack?: PayrollRunPack | string | null;
  company?: PayrollCompany | string | null;
  /** Schedule card the user acted on. DLE Salaries and DLE USD are separate runs. */
  scheduleId?: string | null;
  runId?: string | null;
};

const nowIso = () => new Date().toISOString();

const syncRunTotals = (run: UnifiedPayrollRun, summary: Awaited<ReturnType<typeof calculatePayrollForPeriod>>['summary']) => {
  run.employeeCount = summary.payrollEligible || summary.employees || 0;
  run.grossPay = summary.grossPay;
  run.deductions = summary.deductions;
  run.netPay = summary.netPay;
  run.employerCost = summary.employerCost;
  run.exceptionCount = summary.exceptionCount;
};

const transitionProcessingStatus = (action: string, current?: UnifiedPayrollRunStatus): UnifiedPayrollRunStatus => {
  if (action === 'calculate') return 'Calculated';
  if (action === 'submit' || action === 'submit-run') return 'Submitted';
  if (action === 'finance-approve') return 'Finance Approved';
  if (action === 'hr-approve') return 'HR Approved';
  if (action === 'approve-run') return 'Approved';
  if (action === 'release-run') return 'Released';
  if (action === 'generate-payslips') return 'Published';
  if (action === 'lock' || action === 'lock-run') return 'Locked';
  if (action === 'post' || action === 'post-run') return 'Posted';
  if (action === 'close-period') return 'Closed';
  if (action === 'reopen-period') return 'Reopened';
  if (action === 'reject' || action === 'reject-run') return 'Rejected';
  if (action === 'request-revision') return 'Revision Requested';
  if (action === 'create-run') return 'Computed';
  if (action === 'validate-payroll') return 'Validated';
  if (action === 'open-period') return 'Open';
  if (action === 'create-period') return 'Draft';
  if (action === 'reopen') return 'Reopened';
  return current || 'Calculated';
};

const assertNotBlocked = (summary: Awaited<ReturnType<typeof calculatePayrollForPeriod>>['summary'], actions: string[]) => {
  if (actions.includes('blocked-check') && summary.blocked > 0) {
    throw new Error('Blocked payroll exceptions must be resolved before this workflow action.');
  }
};

const FORCE_REFRESH_ACTIONS = new Set([
  'calculate',
  'create-run',
  'validate-payroll',
  'submit',
  'submit-run',
  'approve-run',
  'cfo-approve',
  'md-ceo-approve',
  'hr-manager-approve',
  'finance-manager-approve',
  'release-run',
  'post',
  'post-run',
  'close-period',
]);

export const executePayrollWorkflowAction = async (input: WorkflowInput) => {
  const { period, actor, role, reason, comment, ip, paymentDate, isGlobalAdmin, baseUrl } = input;
  let action = normalizePayrollApprovalAction(input.action) as string;
  if (['calculate', 'create-run', 'validate-payroll'].includes(action)) invalidatePayrollEmployeeCache();
  const periodLabel = payrollPeriodLabel(period);

  const requestedSchedule = payrollScheduleScopeById(input.scheduleId);
  let resolvedPack = requestedSchedule?.pack || normalizePayrollRunPack(input.pack);
  let resolvedCompany = requestedSchedule?.company || normalizePayrollCompany(input.company);
  if ((!resolvedPack || !resolvedCompany) && input.runId) {
    const byId = await getPayrollRun(input.runId);
    if (byId) {
      resolvedPack = resolvedPack || resolvePayrollRunPack(byId);
      resolvedCompany = resolvedCompany || resolvePayrollRunCompany(byId);
    }
  }

  const dualProcessActions = new Set(['calculate', 'create-run', 'validate-payroll', 'create-period', 'open-period', 'activate-period']);
  const periodWideActions = new Set(['close-period', 'reopen-period', 'reopen']);
  const processAllSchedules = (dualProcessActions.has(action) && !resolvedPack && !resolvedCompany) || periodWideActions.has(action);
  const packsToProcess: PayrollRunPack[] = processAllSchedules
    ? [...PAYROLL_RUN_PACKS]
    : [resolvedPack || 'salaried'];

  if (action === 'create-period') {
    await createPayrollPeriod(period, actor, paymentDate);
    const runs = await ensurePayrollRunsForPeriod(period, periodLabel, actor);
    for (const item of runs) {
      item.status = 'Draft';
      item.updatedBy = actor;
      await savePayrollRun(item);
      await appendPayrollAudit({
        user: actor,
        role,
        action: 'create-period',
        record: item.id,
        oldValue: null,
        newValue: 'Draft',
        reason: reason || null,
        comment: comment || null,
        ip,
      });
    }
    return {
      run: runs[0],
      runs,
      calculation: await calculatePayrollForPeriod(period, { pack: runs[0].pack, company: resolvePayrollRunCompany(runs[0]) }),
      periodRecord: await ensurePayrollPeriod(period, actor),
    };
  }

  if (action === 'open-period') {
    await assertPayrollCutoverBackupBeforeOpen(period);
    const periodRecord = await openPayrollPeriod(period, actor);
    const runs = await ensurePayrollRunsForPeriod(period, periodLabel, actor);
    for (const item of runs) {
      item.status = 'Open';
      item.updatedBy = actor;
      await savePayrollRun(item);
      await appendPayrollAudit({
        user: actor,
        role,
        action: 'open-period',
        record: item.id,
        oldValue: null,
        newValue: 'Open',
        reason: reason || null,
        comment: comment || null,
        ip,
      });
    }
    return {
      run: runs[0],
      runs,
      calculation: await calculatePayrollForPeriod(period, { pack: runs[0].pack, company: resolvePayrollRunCompany(runs[0]) }),
      periodRecord,
    };
  }

  if (action === 'activate-period') {
    await assertPayrollCutoverBackupBeforeOpen(period);
    const periodRecord = await activatePayrollPeriod(period, actor);
    const runs = await ensurePayrollRunsForPeriod(period, periodLabel, actor);
    for (const item of runs) {
      item.status = 'Open';
      await savePayrollRun(item);
      await appendPayrollAudit({
        user: actor,
        role,
        action: 'activate-period',
        record: item.id,
        oldValue: null,
        newValue: period,
        reason: reason || null,
        comment: comment || null,
        ip,
      });
    }
    return {
      run: runs[0],
      runs,
      calculation: await calculatePayrollForPeriod(period, { pack: runs[0].pack, company: resolvePayrollRunCompany(runs[0]) }),
      periodRecord,
    };
  }

  // Calculate / create-run / validate for every schedule when pack+company are not specified.
  if (['calculate', 'create-run', 'validate-payroll'].includes(action) && processAllSchedules) {
    if (String(reason || '').trim().length < PAYROLL_RERUN_REASON_MIN_LENGTH) {
      const inApproval = (await listPayrollRunsForPeriod(period)).filter((item) => isPayrollRunInApproval(item));
      if (inApproval.length) {
        throw new Error(
          `${inApproval.map((item) => `${item.periodLabel} (${item.status})`).join(', ')} ${inApproval.length === 1 ? 'is' : 'are'} in approval. `
          + `Re-running clears their approvals. Enter a reason (at least ${PAYROLL_RERUN_REASON_MIN_LENGTH} characters), or re-run one pack at a time.`,
        );
      }
    }
    if (payrollExcelAmountOverlayApplies(period)) await persistAppliedPayrollSchedulesToHris(period);
    const results: Array<{ run: UnifiedPayrollRun; calculation: Awaited<ReturnType<typeof calculatePayrollForPeriod>> }> = [];
    for (const scope of PAYROLL_SCHEDULE_SCOPES) {
      const nested = await executePayrollWorkflowAction({
        ...input,
        action,
        pack: scope.pack,
        company: scope.company,
        scheduleId: scope.id,
        runId: null,
      });
      results.push({ run: nested.run, calculation: nested.calculation });
    }
    return {
      run: results[0].run,
      runs: results.map((item) => item.run),
      calculation: results[0].calculation,
      packResults: results,
    };
  }

  const pack = packsToProcess[0];
  const company = resolvedCompany || 'DLE';
  const schedule = requestedSchedule;
  const runFromId = input.runId ? await getPayrollRun(input.runId) : null;
  if (runFromId && !periodWideActions.has(action)) {
    const mismatch = payrollRunScopeMismatchMessage(runFromId, input);
    if (mismatch) throw new Error(mismatch);
  }
  let run = runFromId
    || (await getPayrollRunForPeriod(period, pack, company, schedule?.id))
    || (await ensurePayrollRun(period, periodLabel, actor, pack, company, schedule?.id));
  run.pack = resolvePayrollRunPack(run);
  run.company = resolvePayrollRunCompany(run) || company;
  run.scheduleId = resolvePayrollRunScheduleId(run);
  run.periodLabel = payrollRunPeriodLabelForPack(periodLabel, run.pack, run.company, run.scheduleId);
  let calculation: Awaited<ReturnType<typeof calculatePayrollForPeriod>> | null = null;
  const loadCalculation = async () => {
    if (!calculation) {
      calculation = await calculatePayrollForPeriod(
        period,
        {
          forceRefresh: FORCE_REFRESH_ACTIONS.has(action),
          pack: resolvePayrollRunPack(run),
          company: resolvePayrollRunCompany(run) || company,
        },
      );
      const currencySlice = payrollScheduleScopeById(run.scheduleId)?.currencySlice || 'all';
      if (currencySlice !== 'all') calculation = applyCurrencySliceToCalculation(calculation, currencySlice);
      await assertStoredDayrateScheduleVisible(period);
      await assertStoredSalaryScheduleVisible(period);
    }
    return calculation;
  };

  const audit = async (auditAction: string, oldValue: string | null, newValue: string) => {
    await appendPayrollAudit({
      user: actor,
      role,
      action: auditAction,
      record: run?.id || `payroll-${period}-${pack}-${company}`,
      oldValue,
      newValue,
      reason: reason || null,
      comment: comment || null,
      ip,
    });
  };

  run = run || (await ensurePayrollRun(period, periodLabel, actor, pack, company, schedule?.id));
  action = resolvePayrollApprovalActionForRun(action, run) as string;

  const notifyNext = async () => {
    try {
      await notifyNextPayrollApprovalStage({ run: run!, actor, baseUrl });
    } catch (error) {
      console.warn('[payroll-workflow] approval notification failed', error);
    }
  };

  const notifyStageCompleted = async (stageId: PayrollApprovalStageId) => {
    try {
      await notifyPayrollStageCompleted({ run: run!, completedStageId: stageId, actor, baseUrl });
    } catch (error) {
      console.warn('[payroll-workflow] stage completed notification failed', error);
    }
  };

  const notifyStatus = async (task: () => Promise<unknown>) => {
    try {
      await task();
    } catch (error) {
      console.warn('[payroll-workflow] status notification failed', error);
    }
  };

  if (action === 'generate-bank-schedule') {
    if (!['Released', 'Locked', 'Published', 'Posted', 'Approved', 'Closed'].includes(run.status)) {
      throw new Error('Bank schedule generation requires released payroll.');
    }
    run.bankScheduleGeneratedAt = nowIso();
    run.bankScheduleGeneratedBy = actor;
    run.updatedBy = actor;
    await savePayrollRun(run);
    await appendPayrollArtifact(run.id, {
      type: 'bank-schedule',
      label: `Bank payment schedule (${payrollRunPackShortLabel(run.pack)}${run.company ? ` · ${run.company}` : ''})`,
      fileName: `bank-schedule-${period}-${run.pack}-${run.company || 'DLE'}.xls`,
      generatedBy: actor,
      meta: { netPay: run.netPay, employeeCount: run.employeeCount, pack: run.pack },
    });
    await audit('generate-bank-schedule', null, 'Bank schedule generated');
    return { run, calculation: calculation as NonNullable<typeof calculation> };
  }

  if (action === 'generate-statutory-schedules') {
    if (!['Released', 'Locked', 'Published', 'Posted', 'Approved', 'Closed'].includes(run.status)) {
      throw new Error('Statutory schedules require released payroll.');
    }
    run.statutorySchedulesGeneratedAt = nowIso();
    run.statutorySchedulesGeneratedBy = actor;
    run.updatedBy = actor;
    await savePayrollRun(run);
    await appendPayrollArtifact(run.id, {
      type: 'statutory-schedules',
      label: `PAYE, pension, NHF, NSITF, ITF schedules (${payrollRunPackShortLabel(run.pack)})`,
      fileName: `statutory-schedules-${period}-${run.pack}-${run.company || 'DLE'}.zip`,
      generatedBy: actor,
      meta: { pack: run.pack, company: run.company || 'DLE' },
    });
    await audit('generate-statutory-schedules', null, 'Statutory schedules generated');
    return { run, calculation: calculation as NonNullable<typeof calculation> };
  }

  if (action === 'generate-payslips') {
    if (!['Released', 'Locked', 'Posted', 'Published', 'Approved'].includes(run.status)) {
      throw new Error('Payslips can only be published after payroll release.');
    }
    if (!run.bankScheduleGeneratedAt) {
      throw new Error('Generate the bank schedule before publishing payslips.');
    }
    const releasedSnapshot = await readPayrollSnapshot(run.id);
    if (!releasedSnapshot?.records?.length) throw new Error(PAYSLIP_REQUIRES_RELEASED_RESULT);
    const releasedRecords = recordsForPayslipPublication(releasedSnapshot.records);
    const payslipCalculation = await buildPayrollCalculationFromSnapshot(period, {
      ...releasedSnapshot,
      records: releasedRecords,
    });
    const before = run.status;
    run.payslipsGeneratedAt = nowIso();
    run.payslipsGeneratedBy = actor;
    run.status = run.postedAt ? run.status : 'Published';
    run.updatedBy = actor;
    await savePayrollRun(run);
    await capturePayrollSnapshot(
      run.id,
      action,
      actor,
      releasedSnapshot.summary as Record<string, unknown>,
      releasedRecords,
    );
    invalidateHrisEmployeeCaches();
    await appendPayrollArtifact(run.id, {
      type: 'payslips',
      label: 'Employee payslips published to ESS',
      fileName: `payslips-${period}-${run.pack}-${run.company || 'DLE'}.json`,
      generatedBy: actor,
      meta: { employeeCount: payslipCalculation.summary.payrollEligible, pack: run.pack, company: run.company || 'DLE' },
    });
    await audit(action, before, run.status);
    return { run, calculation: payslipCalculation };
  }

  const isRerunAction = ['calculate', 'create-run', 'validate-payroll'].includes(action);
  const rerunReason = String(reason || '').trim();
  const affectedSignoffs = isRerunAction ? payrollApprovalSignoffsAffectedByRerun(run) : [];
  if (isRerunAction && isPayrollRunInApproval(run) && rerunReason.length < PAYROLL_RERUN_REASON_MIN_LENGTH) {
    throw new Error(
      `${run.periodLabel} is ${run.status}. Re-running it clears every approval and sends it back to Payroll for resubmission. `
      + `Enter a reason (at least ${PAYROLL_RERUN_REASON_MIN_LENGTH} characters); the approvers will be emailed.`,
    );
  }

  calculation = await loadCalculation();

  if (isRerunAction) {
    if (payrollExcelAmountOverlayApplies(period)) await persistAppliedPayrollSchedulesToHris(period);
    assertNotBlocked(calculation.summary, action === 'validate-payroll' ? ['blocked-check'] : []);
    const before = run.status;
    const clearsApprovals = Boolean(run.submittedAt)
      || ['Submitted', 'Under Review', 'HR Approved', 'Finance Approved', 'CFO Approved', 'Approved', 'Revision Requested', 'Rejected'].includes(run.status);
    run.status = transitionProcessingStatus(action, run.status);
    syncRunTotals(run, calculation.summary);
    if (action === 'validate-payroll') {
      run.validatedAt = nowIso();
      run.validatedBy = actor;
    }
    if (action === 'create-run') {
      run.validatedAt = run.validatedAt || nowIso();
      run.validatedBy = run.validatedBy || actor;
    }
    if (clearsApprovals) clearPayrollApprovalSignoffs(run);
    run.updatedBy = actor;
    const frozenFx = await freezePayrollRunFx(period);
    if (frozenFx && !(Number(run.usdNgnFx?.rate) > 0)) run.usdNgnFx = frozenFx;
    await savePayrollRun(run);
    await capturePayrollSnapshot(run.id, action, actor, calculation.summary as unknown as Record<string, unknown>, calculation.records);
    await audit(action, before, run.status);
    if (affectedSignoffs.length) {
      await notifyStatus(() => notifyPayrollApprovalsReset({
        run: run!,
        actor,
        reason: rerunReason,
        previousStatus: before,
        affected: affectedSignoffs,
        baseUrl,
      }));
    }
    return { run, calculation };
  }

  if (action === 'close-period' && packsToProcess.length > 1) {
    const targets = await ensurePayrollRunsForPeriod(period, periodLabel, actor);
    const blockers = targets.filter((item) => !payrollRunSatisfiesPeriodClose(item));
    if (blockers.length) {
      throw new Error(payrollPeriodCloseError(period, blockers));
    }
    for (const item of targets) {
      if (item.status === 'Closed') {
        run = item;
        continue;
      }
      const before = item.status;
      item.status = 'Closed';
      item.closedAt = nowIso();
      item.lockedAt = item.lockedAt || nowIso();
      item.updatedBy = actor;
      await savePayrollRun(item);
      await appendPayrollAudit({
        user: actor,
        role,
        action: 'close-period',
        record: item.id,
        oldValue: before,
        newValue: 'Closed',
        reason: reason || null,
        comment: comment || null,
        ip,
      });
      run = item;
    }
    calculation = await calculatePayrollForPeriod(period, { pack: resolvePayrollRunPack(run), company: resolvePayrollRunCompany(run) });
    const periodRecord = await closePayrollPeriodRecord(period, actor, reason);
    if (periodRecord.status !== 'Closed') {
      throw new Error('Payroll runs closed but period record could not be persisted to DLE_Enterprise.');
    }
    const backup = {
      skipped: true as const,
      queued: true as const,
      payrollPeriod: period,
      reason: 'Period closed. Database backup will run in the background.',
    };
    void runPayrollCutoverBackup(period, actor).then(async (result) => {
      await appendPayrollAudit({
        user: actor,
        role,
        action: 'payroll-cutover-backup',
        record: run.id,
        oldValue: result.skipped ? 'Skipped' : 'Started',
        newValue: result.skipped ? (result.reason || 'Skipped') : (result.record?.backupFilePath || period),
        reason: reason || null,
        comment: comment || null,
        ip,
      });
    }).catch((error) => {
      console.error('[payroll] cutover backup after close failed', error);
    });
    return { run, runs: await listPayrollRunsForPeriod(period), calculation, periodRecord, payrollCutoverBackup: backup };
  }

  if ((action === 'reopen-period' || action === 'reopen') && packsToProcess.length > 1) {
    if (!reason || reason.trim().length < 3) throw new Error('Reopening requires a reason.');
    const periodRuns = await listPayrollRunsForPeriod(period);
    const targets = periodRuns.length ? periodRuns : await ensurePayrollRunsForPeriod(period, periodLabel, actor);
    for (const item of targets) {
      if (item.status !== 'Closed') {
        const scheduleLabel = payrollScheduleScopeById(resolvePayrollRunScheduleId(item))?.label
          || payrollRunPackShortLabel(resolvePayrollRunPack(item));
        throw new Error(`Only closed schedules can be reopened (${scheduleLabel}: ${item.status}).`);
      }
      const before = item.status;
      item.status = 'Reopened';
      item.reopenedAt = nowIso();
      item.reopenedBy = actor;
      item.reopenReason = reason;
      item.updatedBy = actor;
      await savePayrollRun(item);
      await appendPayrollAudit({
        user: actor,
        role,
        action: 'reopen-period',
        record: item.id,
        oldValue: before,
        newValue: 'Reopened',
        reason: reason || null,
        comment: comment || null,
        ip,
      });
      run = item;
    }
    const periodRecord = await reopenPayrollPeriodRecord(period, actor, reason);
    calculation = await calculatePayrollForPeriod(period, { pack: resolvePayrollRunPack(run), company: resolvePayrollRunCompany(run) });
    return { run, runs: await listPayrollRunsForPeriod(period), calculation, periodRecord };
  }

  if (action === 'submit' || action === 'submit-run') {
    assertNotBlocked(calculation.summary, ['blocked-check']);
    if (!['Computed', 'Calculated', 'Validated', 'Ready for Approval'].includes(run.status)) {
      throw new Error(`Cannot submit payroll from ${run.status}. Process payroll first.`);
    }
    const before = run.status;
    run.status = 'Submitted';
    run.submittedAt = nowIso();
    run.submittedBy = actor;
    clearPayrollApprovalReminder(run);
    run.updatedBy = actor;
    await savePayrollRun(run);
    await capturePayrollSnapshot(run.id, action, actor, calculation.summary as unknown as Record<string, unknown>, calculation.records);
    await audit(action, before, run.status);
    await notifyStatus(() => notifyPayrollSubmitted({ run, actor, baseUrl }));
    await notifyNext();
    return { run, calculation };
  }

  if (action === 'hr-manager-approve') {
    assertNotBlocked(calculation.summary, ['blocked-check']);
    if (!isGlobalAdmin && !['Submitted', 'Under Review'].includes(run.status)) {
      throw new Error(payrollApprovalStageGateMessage(action, run.status) || `HR Manager approval is not available. Current status: ${run.status}.`);
    }
    const before = run.status;
    run.status = 'HR Approved';
    run.hrReviewedAt = nowIso();
    run.hrReviewedBy = actor;
    clearPayrollApprovalReminder(run);
    run.updatedBy = actor;
    await savePayrollRun(run);
    await capturePayrollSnapshot(run.id, action, actor, calculation.summary as unknown as Record<string, unknown>, calculation.records);
    await audit(action, before, run.status);
    await notifyStageCompleted('hr-manager');
    await notifyNext();
    return { run, calculation };
  }

  if (action === 'finance-manager-approve') {
    assertNotBlocked(calculation.summary, ['blocked-check']);
    if (!isGlobalAdmin && run.status !== 'HR Approved') {
      throw new Error(payrollApprovalStageGateMessage(action, run.status) || `Finance Manager approval is not available. Current status: ${run.status}.`);
    }
    const before = run.status;
    run.status = 'Finance Approved';
    run.financeReviewedAt = nowIso();
    run.financeReviewedBy = actor;
    clearPayrollApprovalReminder(run);
    run.updatedBy = actor;
    await savePayrollRun(run);
    await capturePayrollSnapshot(run.id, action, actor, calculation.summary as unknown as Record<string, unknown>, calculation.records);
    await audit(action, before, run.status);
    await notifyStageCompleted('finance-manager');
    await notifyNext();
    return { run, calculation };
  }

  if (action === 'cfo-approve') {
    assertNotBlocked(calculation.summary, ['blocked-check']);
    if (!isGlobalAdmin && run.status !== 'Finance Approved') {
      throw new Error(payrollApprovalStageGateMessage(action, run.status) || `CFO approval is not available. Current status: ${run.status}.`);
    }
    if (!isGlobalAdmin && (run.submittedBy === actor || run.createdBy === actor)) throw new Error('Self-approval is not allowed.');
    const before = run.status;
    run.status = 'CFO Approved';
    run.cfoReviewedAt = nowIso();
    run.cfoReviewedBy = actor;
    clearPayrollApprovalReminder(run);
    run.updatedBy = actor;
    await savePayrollRun(run);
    await capturePayrollSnapshot(run.id, action, actor, calculation.summary as unknown as Record<string, unknown>, calculation.records);
    await audit(action, before, run.status);
    await notifyStageCompleted('cfo');
    await notifyNext();
    return { run, calculation };
  }

  if (action === 'md-ceo-approve') {
    assertNotBlocked(calculation.summary, ['blocked-check']);
    if (!isGlobalAdmin && run.status !== 'CFO Approved') {
      throw new Error(payrollApprovalStageGateMessage(action, run.status) || `MD / CEO approval is not available. Current status: ${run.status}.`);
    }
    if (!isGlobalAdmin && (run.submittedBy === actor || run.createdBy === actor)) throw new Error('Self-approval is not allowed.');
    const before = run.status;
    run.status = 'Approved';
    run.approvedAt = nowIso();
    run.approvedBy = actor;
    clearPayrollApprovalReminder(run);
    run.updatedBy = actor;
    await savePayrollRun(run);
    await capturePayrollSnapshot(run.id, action, actor, calculation.summary as unknown as Record<string, unknown>, calculation.records);
    await audit(action, before, run.status);
    await notifyStageCompleted('md-ceo');
    await notifyStatus(() => notifyPayrollFullyApproved({ run, actor, baseUrl }));
    return { run, calculation };
  }

  if (action === 'release-run') {
    if (run.status !== 'Approved') {
      throw new Error('Payroll can only be released after MD / CEO approval.');
    }
    const before = run.status;
    run.status = 'Released';
    run.releasedAt = nowIso();
    run.releasedBy = actor;
    run.lockedAt = run.lockedAt || nowIso();
    run.updatedBy = actor;
    syncRunTotals(run, calculation.summary);
    await savePayrollRun(run);
    await capturePayrollSnapshot(run.id, action, actor, calculation.summary as unknown as Record<string, unknown>, calculation.records);
    invalidateHrisEmployeeCaches();
    await audit(action, before, run.status);
    await notifyStatus(() => notifyPayrollReleased({ run, actor, baseUrl }));
    return { run, calculation };
  }

  if (action === 'post' || action === 'post-run') {
    if (!['Released', 'Locked', 'Published'].includes(run.status)) {
      throw new Error('Payroll journal cannot be posted before payroll release.');
    }
    if (!run.bankScheduleGeneratedAt || !run.statutorySchedulesGeneratedAt) {
      throw new Error('Generate bank and statutory schedules before posting payroll.');
    }
    calculation = calculation || await calculatePayrollForPeriod(period, { pack: resolvePayrollRunPack(run), company: resolvePayrollRunCompany(run) });
    const journalBatch = await postPayrollJournalBatch({
      calculation,
      run,
      actor,
      pack: resolvePayrollRunPack(run),
    });
    const before = run.status;
    run.status = 'Posted';
    run.postedAt = journalBatch.postedAt || nowIso();
    run.postedBy = actor;
    run.updatedBy = actor;
    await savePayrollRun(run);
    await appendPayrollArtifact(run.id, {
      type: 'journal',
      label: `Payroll journal posted (${journalBatch.batchId})`,
      fileName: journalBatch.exportFileName || `payroll-journal-${period}-${run.pack}.csv`,
      generatedBy: actor,
      meta: {
        pack: run.pack,
        batchId: journalBatch.batchId,
        lineCount: journalBatch.lines.length,
        totalDebit: journalBatch.totalDebit,
        totalCredit: journalBatch.totalCredit,
        balanced: journalBatch.balanced,
        employeeCount: journalBatch.employeeCount,
        netPay: journalBatch.netPay,
        exportFileName: journalBatch.exportFileName,
      },
    });
    await audit(action, before, run.status);
    return { run, calculation, journalBatch };
  }

  if (action === 'reverse-journal-posting' || action === 'reverse-journal') {
    if (!reason || reason.trim().length < 3) throw new Error('Reversing a payroll journal requires a reason.');
    const pack = resolvePayrollRunPack(run);
    if (run.status !== 'Posted' && !run.postedAt) {
      throw new Error('Only posted payroll journals can be reversed.');
    }
    const reversed = await reversePayrollJournalBatch({
      period,
      pack,
      actor,
      reason,
    });
    const before = run.status;
    run.status = run.releasedAt ? 'Released' : 'Published';
    run.postedAt = null;
    run.postedBy = null;
    run.updatedBy = actor;
    await savePayrollRun(run);
    await appendPayrollArtifact(run.id, {
      type: 'journal',
      label: `Payroll journal reversed (${reversed.batchId})`,
      fileName: reversed.exportFileName,
      generatedBy: actor,
      meta: {
        pack,
        batchId: reversed.batchId,
        status: 'Reversed',
        reason,
      },
    });
    await audit(action, before, run.status);
    return { run, calculation, journalBatch: reversed };
  }

  if (action === 'close-period') {
    if (run.status === 'Closed') {
      const periodRecord = await closePayrollPeriodRecord(period, actor, reason);
      return { run, calculation, periodRecord, payrollCutoverBackup: { skipped: true, payrollPeriod: period, reason: 'Period already closed.' } };
    }
    if (!payrollRunSatisfiesPeriodClose(run)) {
      throw new Error(payrollPeriodCloseError(period, [run]));
    }
    const before = run.status;
    run.status = 'Closed';
    run.closedAt = nowIso();
    run.lockedAt = run.lockedAt || nowIso();
    run.updatedBy = actor;
    await savePayrollRun(run);
    const periodRecord = await closePayrollPeriodRecord(period, actor, reason);
    if (periodRecord.status !== 'Closed') {
      throw new Error('Payroll run closed but period record could not be persisted to DLE_Enterprise.');
    }
    await audit('close-period', before, run.status);
    void runPayrollCutoverBackup(period, actor).then(async (backup) => {
      await audit(
        'payroll-cutover-backup',
        backup.skipped ? 'Skipped' : 'Started',
        backup.skipped ? (backup.reason || 'Skipped') : (backup.record?.backupFilePath || period),
      );
    }).catch((error) => {
      console.error('[payroll] cutover backup after close failed', error);
    });
    return {
      run,
      calculation,
      periodRecord,
      payrollCutoverBackup: {
        skipped: true,
        queued: true,
        payrollPeriod: period,
        reason: 'Period closed. Database backup will run in the background.',
      },
    };
  }

  if (action === 'reopen-period' || action === 'reopen') {
    if (!reason || reason.trim().length < 3) throw new Error('Reopening requires a reason.');
    if (run.status !== 'Closed') throw new Error('Only closed payroll periods can be reopened.');
    const before = run.status;
    run.status = 'Reopened';
    run.reopenedAt = nowIso();
    run.reopenedBy = actor;
    run.reopenReason = reason;
    run.updatedBy = actor;
    await savePayrollRun(run);
    const periodRecord = await reopenPayrollPeriodRecord(period, actor, reason);
    await audit('reopen-period', before, run.status);
    return { run, calculation, periodRecord };
  }

  if (action === 'reject-run' || action === 'reject') {
    const before = run.status;
    run.status = 'Rejected';
    clearPayrollApprovalSignoffs(run);
    run.updatedBy = actor;
    await savePayrollRun(run);
    await audit(action, before, run.status);
    await notifyStatus(() => notifyPayrollRejected({ run, actor, reason: reason || comment, baseUrl }));
    return { run, calculation };
  }

  if (action === 'request-revision') {
    const before = run.status;
    run.status = 'Revision Requested';
    clearPayrollApprovalSignoffs(run);
    run.updatedBy = actor;
    await savePayrollRun(run);
    await audit(action, before, run.status);
    await notifyStatus(() => notifyPayrollRevisionRequested({ run, actor, reason: reason || comment, baseUrl }));
    return { run, calculation };
  }

  if (action === 'lock' || action === 'lock-run') {
    const before = run.status;
    run.status = 'Locked';
    run.lockedAt = nowIso();
    run.updatedBy = actor;
    await savePayrollRun(run);
    await audit(action, before, run.status);
    return { run, calculation };
  }

  throw new Error(`Unsupported payroll workflow action: ${action}`);
};
