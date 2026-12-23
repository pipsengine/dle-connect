import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sql from 'mssql';
import { readUsers } from '@/lib/auth/auth-store';
import { findNamedHrManager } from '@/lib/payroll-acting-approvers';
import type { SessionPayload } from '@/lib/auth/session';
import { getDleEnterpriseDbPool, type DleEmployeeDirectoryRow } from '@/lib/dle-enterprise-db';
import {
  isIisPackageDataPath,
  readHrisDataFile,
  resolveDurableHrisDataDir,
  resolvePreferredHrisDataFile,
  writeHrisDataFile,
} from '@/lib/hris-data-paths';
import {
  dormantLongPolicy,
  isConfirmedPermanent,
  hrSetAnnualLeaveRemovesConfirmationLock,
  readHrSetAnnualLeaveKeys,
  isFourteenDayPaidLeaveEmployee,
  isLeaveTypeEligibleForEmployee,
  leaveTypeIneligibilityMessage,
  annualLeaveEntitlementForEmployee,
  auditLeaveAction,
  readLeaveApplicationsForReconciliation,
  validateLeaveAction,
  type LeaveActionId,
  type LeavePayload,
  type LeaveRole,
  type LeaveStatus,
  type WorkflowStage,
} from '@/lib/leave-management-store';
import { postLeaveAllowanceOnAnnualLeaveApproval } from '@/lib/payroll-leave-allowance-store';
import { syncCCodeLeaveToTimesheet } from '@/lib/timesheet-leave-sync';
import {
  approvalStatusForEss,
  isLeaveEssRequest,
  isPendingLeaveStatus,
  leavePendingInfo,
  leaveRequestStillNeedsLineManagerEmail,
  lineManagerApprovalAlreadyRecorded,
  workflowStageForEssStatus,
} from '@/lib/leave-request-shared';
import { invalidatePayrollEmployeeCache, readPayrollEmployees } from '@/lib/payroll-employee-source';
import { sendLeaveApprovalRequestEmail, sendLeaveRelieverAssignmentEmail, sendLeaveWorkflowEmail, resolveEmployeeMailbox, resolveMailProvider, type MailSendResult } from '@/lib/mail-service';
import { buildEssEmployeeLookupKeys } from '@/lib/ess-dashboard-store';
import { personNamesLooselyMatch } from '@/lib/person-name-match';
import { normalizePayrollMatchKey } from '@/lib/sage-people-payroll-store';
import { supervisorCodesMatch } from '@/lib/timesheet-agege-blasting';
import { employeeReportsToManager } from '@/lib/reporting-manager-match';
import { HRIS_LEAVE_SOURCE, isLegacySageLeaveImport, normalizeLeaveTypeName } from '@/lib/hris-leave-read';
import { createEnterpriseNotification } from '@/lib/enterprise-notifications-store';
import { invalidateEssPortalCache } from '@/lib/ess-portal-cache';
import {
  calculateLeaveDays,
  decodeLeaveExceptionsPayload,
  encodeLeaveExceptionsPayload,
  essLeaveApplicationHasPastDates,
  leaveApplicationsConflict,
  leaveCalendarTodayIso,
  normalizeLeaveIsoDate,
  PAST_LEAVE_APPLICATION_MESSAGE,
} from '@/lib/leave-day-engine';
import { isStatutoryNigeriaWorkHoliday, resolveNigeriaPublicHolidays } from '@/lib/nigeria-public-holidays';
import {
  listWorkflowDeliveries,
  recordWorkflowDelivery,
  runWorkflowDeliveryStep,
  summarizeWorkflowDeliveries,
  wasLeaveManagerEmailDelivered,
  WorkflowDeliveryError,
  type WorkflowDeliveryEntry,
} from '@/lib/workflow-delivery-log';

export type EssLeaveRequestStatus =
  | 'Draft'
  | 'Submitted'
  | 'Under Review'
  | 'Line Manager Review'
  | 'HR Review'
  | 'Finance Review'
  | 'Approved'
  | 'Rejected'
  | 'Terminated'
  | 'Closed';

export type EssLeaveRequest = {
  id: string;
  employeeId: string;
  category: string;
  title: string;
  status: EssLeaveRequestStatus;
  priority: 'Low' | 'Normal' | 'High';
  submittedAt: string;
  updatedAt: string;
  approvers: string[];
  comments: Array<{ at: string; actor: string; comment: string }>;
  leaveType?: string;
  startDate?: string;
  endDate?: string;
  /** Chargeable leave days selected within the period (may be non-contiguous). */
  selectedDates?: string[];
  /** Public holidays excluded from the charged leave days after employee confirmation. */
  excludedHolidays?: Array<{ date: string; label: string }>;
  days?: number;
  payrollPeriod?: string;
  paidLeave?: boolean;
  reason?: string;
  relieverEmployeeId?: string;
  relieverName?: string;
  lineManagerEmployeeId?: string;
  lineManagerName?: string;
  handover?: string;
  attachmentNames?: string[];
  workflow?: Array<{ stage: string; owner: string; status: string; actedAt?: string | null; comment?: string | null }>;
};

const compact = (value: unknown) => String(value || '').trim();
const clean = compact;

const parseStoredLeaveComments = (value: unknown): EssLeaveRequest['comments'] => {
  if (Array.isArray(value)) {
    return value
      .map((entry) => ({
        at: compact((entry as { at?: string }).at),
        actor: compact((entry as { actor?: string }).actor) || 'Leave Workflow',
        comment: compact((entry as { comment?: string }).comment),
      }))
      .filter((entry) => entry.comment);
  }
  try {
    return parseStoredLeaveComments(JSON.parse(String(value || '[]')));
  } catch {
    return [];
  }
};

const parseStoredLeaveWorkflow = (value: unknown): NonNullable<EssLeaveRequest['workflow']> => {
  if (Array.isArray(value)) {
    return value
      .map((entry) => ({
        stage: compact((entry as { stage?: string }).stage),
        owner: compact((entry as { owner?: string }).owner),
        status: compact((entry as { status?: string }).status) || 'Pending',
        actedAt: compact((entry as { actedAt?: string }).actedAt) || null,
        comment: compact((entry as { comment?: string }).comment) || null,
      }))
      .filter((entry) => entry.stage);
  }
  try {
    return parseStoredLeaveWorkflow(JSON.parse(String(value || '[]')));
  } catch {
    return [];
  }
};

const resolveDashboardRoot = () => {
  const cwd = process.cwd();
  const dashboardSuffix = path.join('apps', 'dashboard');
  return cwd.endsWith(dashboardSuffix) ? cwd : path.join(cwd, dashboardSuffix);
};

const DATA_DIR = (() => {
  const fromEnv = compact(process.env.DLE_HRIS_DATA_DIR);
  if (fromEnv && !isIisPackageDataPath(fromEnv)) return path.resolve(fromEnv);
  return resolveDurableHrisDataDir() || path.join(resolveDashboardRoot(), 'data', 'hris');
})();
const ESS_REQUESTS_FILE = 'ess-requests.json';

export const ESS_REQUESTS_PATH = resolvePreferredHrisDataFile(ESS_REQUESTS_FILE);
export const LEAVE_ATTACHMENTS_ROOT = path.join(DATA_DIR, 'leave-attachments');
export const LEAVE_CALENDAR_CONFIG_PATH = path.join(DATA_DIR, 'leave-calendar-config.json');

const round2 = (value: number) => Math.round(value * 100) / 100;
const workflowDeadlineDays = 5;

export { workflowDeadlineDays };

const isWorkingDate = (date: Date) => {
  const day = date.getUTCDay();
  return day !== 0 && day !== 6;
};

export const workingDaysSince = (fromIso: string, toIso = new Date().toISOString()) => {
  const from = new Date(fromIso);
  const to = new Date(toIso);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) return 0;
  let days = 0;
  for (let d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + 1)); d <= to; d = new Date(d.getTime() + 24 * 60 * 60 * 1000)) {
    if (isWorkingDate(d)) days += 1;
  }
  return days;
};

const essRequestTimestamp = (item: EssLeaveRequest) => {
  const raw = compact(item.updatedAt) || compact(item.submittedAt);
  const time = new Date(raw).getTime();
  return Number.isNaN(time) ? 0 : time;
};

/** Merge every known ESS JSON store so IIS read-only deploy copies cannot hide new submissions. */
export const readAllEssRequests = async (): Promise<EssLeaveRequest[]> => {
  const merged = new Map<string, EssLeaveRequest>();
  const ingest = (parsed: unknown) => {
    if (!Array.isArray(parsed)) return;
    for (const item of parsed as EssLeaveRequest[]) {
      if (!item?.id) continue;
      const existing = merged.get(item.id);
      if (!existing || essRequestTimestamp(item) >= essRequestTimestamp(existing)) {
        merged.set(item.id, item);
      }
    }
  };
  const stored = await readHrisDataFile(ESS_REQUESTS_FILE, ESS_REQUESTS_PATH || undefined);
  if (stored?.text) {
    try {
      ingest(JSON.parse(stored.text));
    } catch {
      // Ignore a corrupt JSON copy and keep going from SQL.
    }
  }
  return [...merged.values()].sort((left, right) => essRequestTimestamp(right) - essRequestTimestamp(left));
};

export const writeAllEssRequests = async (requests: EssLeaveRequest[]) => {
  const content = JSON.stringify(requests, null, 2);
  try {
    await writeHrisDataFile(ESS_REQUESTS_FILE, content, ESS_REQUESTS_PATH || undefined);
  } catch (error) {
    console.warn('[leave-workflow] unable to write ESS requests store', error);
    throw new Error('Leave requests could not be saved to a writable data folder. Leave already stored in SQL is still available.');
  }
  invalidateEssPortalCache();
};

export const readEssLeaveRequests = async () =>
  (await loadWorkflowLeaveRequests()).filter((item) => isLeaveEssRequest(item));

const PENDING_WORKFLOW_STATUSES = new Set<EssLeaveRequestStatus>(['Submitted', 'Under Review', 'Line Manager Review', 'HR Review']);

const readPendingLeaveRequestsFromDb = async (employees: DleEmployeeDirectoryRow[]) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) return [] as EssLeaveRequest[];
  const mapRows = (recordset: Record<string, unknown>[] | undefined) =>
    (recordset || [])
      .map((row) => {
        try {
          return essLeaveRequestFromDbRow(row, employees);
        } catch (error) {
          console.warn('[leave-workflow] skipped unreadable pending leave row', {
            id: compact(row.Id),
            reason: error instanceof Error ? error.message : 'map failed',
          });
          return null;
        }
      })
      .filter((item: EssLeaveRequest | null): item is EssLeaveRequest => Boolean(item))
      .filter((item) => PENDING_WORKFLOW_STATUSES.has(item.status) || isPendingLeaveStatus(item.status));
  try {
    const result = await pool.request().query(`
SELECT [Id],[EmployeeId],[FullName],[LeaveType],[StartDate],[EndDate],[Days],[StatusName],[WorkflowStage],[ManagerName],[ActingOfficer],[CreatedAt],[UpdatedAt],[CommentsJson],[WorkflowJson],[ExceptionsJson]
FROM [hris].[LeaveApplications]
WHERE ([StatusName] IN (N'Under Review', N'Submitted', N'Line Manager Review', N'HR Review')
   OR [WorkflowStage] IN (N'Supervisor', N'HR'))
  AND [Id] NOT LIKE N'sage-leave-tx-%';`);
    return mapRows(result.recordset as Record<string, unknown>[]);
  } catch (error) {
    console.warn('[leave-workflow] pending leave SQL read failed', error instanceof Error ? error.message : error);
    try {
      const result = await pool.request().query(`
SELECT [Id],[EmployeeId],[FullName],[LeaveType],[StartDate],[EndDate],[Days],[StatusName],[WorkflowStage],[ManagerName],[ActingOfficer],[CreatedAt],[UpdatedAt]
FROM [hris].[LeaveApplications]
WHERE ([StatusName] IN (N'Under Review', N'Submitted', N'Line Manager Review', N'HR Review')
   OR [WorkflowStage] IN (N'Supervisor', N'HR'))
  AND [Id] NOT LIKE N'sage-leave-tx-%';`);
      return mapRows(result.recordset as Record<string, unknown>[]);
    } catch {
      return [] as EssLeaveRequest[];
    }
  }
};

const managerEmailDeliveryComplete = async (request: EssLeaveRequest) =>
  lineManagerApprovalAlreadyRecorded(request) || await wasLeaveManagerEmailDelivered(request.id);

const deliveryCommentPresent = (comments: EssLeaveRequest['comments'], comment: string) =>
  (comments || []).some((entry) => compact(entry.comment) === comment
    || (/line manager email delivered/i.test(comment) && /line manager email delivered/i.test(entry.comment)));

const mergeLeaveComments = (
  left: EssLeaveRequest['comments'],
  right: EssLeaveRequest['comments'],
): EssLeaveRequest['comments'] => {
  const seen = new Set<string>();
  const merged = [];
  for (const entry of [...(left || []), ...(right || [])]) {
    const comment = compact(entry?.comment);
    if (!comment) continue;
    const key = `${compact(entry.at)}|${comment}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ at: compact(entry.at), actor: compact(entry.actor) || 'Leave Workflow', comment });
  }
  return merged.sort((a, b) => a.at.localeCompare(b.at));
};

/** Store the send receipt on the SQL row. JSON copies are often stale and must not be the only copy. */
const appendLeaveApplicationSqlComment = async (
  requestId: string,
  entry: { at: string; actor: string; comment: string },
) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) return false;
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
  try {
    const existing = await new sql.Request(transaction)
      .input('Id', sql.NVarChar(120), requestId)
      .query(`SELECT [CommentsJson] FROM [hris].[LeaveApplications] WITH (UPDLOCK, ROWLOCK) WHERE [Id]=@Id;`);
    const row = existing.recordset[0] as { CommentsJson?: unknown } | undefined;
    if (!row) {
      await transaction.rollback();
      return false;
    }
    const comments = parseStoredLeaveComments(row.CommentsJson);
    if (!deliveryCommentPresent(comments, entry.comment)) {
      await new sql.Request(transaction)
        .input('Id', sql.NVarChar(120), requestId)
        .input('CommentsJson', sql.NVarChar(sql.MAX), JSON.stringify([...(comments || []), entry]))
        .query(`UPDATE [hris].[LeaveApplications] SET [CommentsJson]=@CommentsJson WHERE [Id]=@Id;`);
    }
    await transaction.commit();
    return true;
  } catch (error) {
    await transaction.rollback().catch(() => undefined);
    throw error;
  }
};

const appendRequestDeliveryComment = async (requestId: string, actorName: string, comment: string) => {
  const now = new Date().toISOString();
  const entry = { at: now, actor: actorName, comment };
  const sqlSaved = await appendLeaveApplicationSqlComment(requestId, entry).catch((error) => {
    console.warn('[leave-workflow] unable to append delivery comment to SQL', error);
    return false;
  });
  let jsonSaved = false;
  try {
    const requests = await readAllEssRequests();
    const current = requests.find((item) => item.id === requestId);
    if (current && !deliveryCommentPresent(current.comments, comment)) {
      const next = requests.map((item) => item.id === requestId
        ? {
            ...item,
            updatedAt: now,
            comments: [...(item.comments || []), entry],
          }
        : item);
      await writeAllEssRequests(next);
      invalidateEssPortalCache();
    }
    jsonSaved = Boolean(current);
  } catch (error) {
    console.warn('[leave-workflow] unable to append delivery comment to ESS JSON', error);
  }
  if (!sqlSaved && !jsonSaved) {
    throw new Error(`Delivery receipt for ${requestId} could not be stored.`);
  }
};

const lineManagerEmailRepairClaims = new Set<string>();

const assertMailSendResult = (result: MailSendResult, step: string, requestId: string) => {
  if (!result.sent) {
    throw new WorkflowDeliveryError({
      step,
      channel: 'email',
      requestId,
      reason: result.reason || 'Email was not sent.',
    });
  }
  return result;
};

export type LeaveNotificationDeliveryResult = {
  inApp: { ok: boolean; error?: string };
  email: { ok: boolean; skipped?: boolean; reason?: string; messageId?: string; provider?: string };
};

export const getLeaveRequestDeliveryTrace = async (requestId: string) => {
  const entries = await listWorkflowDeliveries({ requestId, limit: 40 });
  return summarizeWorkflowDeliveries(entries);
};

export const listLeaveWorkflowDeliveryLog = async (input?: {
  requestId?: string;
  failedOnly?: boolean;
  limit?: number;
}): Promise<WorkflowDeliveryEntry[]> =>
  listWorkflowDeliveries({
    requestId: input?.requestId,
    failedOnly: input?.failedOnly,
    limit: input?.limit,
  });

export const resolveLeaveApproverEmployee = (
  request: EssLeaveRequest,
  requester: DleEmployeeDirectoryRow,
  employees: DleEmployeeDirectoryRow[],
): DleEmployeeDirectoryRow | null => {
  if (request.lineManagerEmployeeId) {
    const assigned = resolveEmployeeReference(employees, request.lineManagerEmployeeId);
    if (assigned) return assigned;
  }
  return resolveLineManagerRecipient(requester, employees);
};

export const repairPendingLeaveManagerNotifications = async (input?: {
  baseUrl?: string | null;
  actorName?: string;
}) => {
  const { employees } = await readPayrollEmployees();
  const requests = await loadWorkflowLeaveRequests({ repair: false });
  const due = requests.filter((request) => {
    if (!leaveRequestStillNeedsLineManagerEmail(request)) return false;
    if (lineManagerEmailRepairClaims.has(request.id)) return false;
    lineManagerEmailRepairClaims.add(request.id);
    return true;
  });
  try {
    for (const request of due) {
      if (await managerEmailDeliveryComplete(request)) continue;
      const requester = resolveEmployeeReference(employees, request.employeeId);
      if (!requester) continue;
      const manager = resolveLeaveApproverEmployee(request, requester, employees);
      if (!manager) continue;
      try {
        await notifyLineManagerLeaveSubmitted({
          request,
          requester,
          manager,
          actorName: input?.actorName || 'Leave Workflow',
          baseUrl: input?.baseUrl,
        });
      } catch (error) {
        console.error('[leave-workflow] failed to repair pending manager notification', { requestId: request.id, error });
      }
    }
  } finally {
    for (const request of due) lineManagerEmailRepairClaims.delete(request.id);
  }
};

export const persistEssLeaveRequest = async (item: EssLeaveRequest) => {
  const { employees } = await readPayrollEmployees();
  await upsertEssLeaveRequestToDb(item, employees);
};

export const runLeaveSubmitFollowUp = async (input: {
  request: EssLeaveRequest;
  requester: DleEmployeeDirectoryRow;
  actorName: string;
  baseUrl?: string | null;
  leaveType: string;
  leaveDays: number;
  title: string;
  lineManagerLabel: string;
  resolvedManager?: DleEmployeeDirectoryRow | null;
  session: SessionPayload;
}): Promise<{ deliveryWarnings: string[]; deliveryTrace: ReturnType<typeof summarizeWorkflowDeliveries> }> => {
  const deliveryWarnings: string[] = [];
  const { employees } = await readPayrollEmployees();
  const manager = input.resolvedManager || resolveLeaveApproverEmployee(input.request, input.requester, employees);

  try {
    await runWorkflowDeliveryStep({
      requestId: input.request.id,
      module: 'leave',
      step: 'persist-leave-request-db',
      channel: 'database',
      actor: input.actorName,
      task: () => persistEssLeaveRequest(input.request),
    });
  } catch (error) {
    console.error('[leave-workflow] leave database sync failed after submit', error);
    throw error;
  }

  if (manager && input.request.status === 'Line Manager Review' && !(await managerEmailDeliveryComplete(input.request))) {
    try {
      await notifyLineManagerLeaveSubmitted({
        request: input.request,
        requester: input.requester,
        manager,
        actorName: input.actorName,
        baseUrl: input.baseUrl,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Line manager notification failed.';
      deliveryWarnings.push(reason);
      console.error('[leave-workflow] line manager notification failed after leave submit', error);
      await appendRequestDeliveryComment(
        input.request.id,
        input.actorName,
        `Line manager email FAILED for ${manager.fullName}: ${reason}`,
      ).catch(() => undefined);
    }
  } else if (!manager) {
    const reason = 'No line manager could be resolved for this employee.';
    deliveryWarnings.push(reason);
    await recordWorkflowDelivery({
      requestId: input.request.id,
      module: 'leave',
      step: 'line-manager-approval-email',
      channel: 'email',
      status: 'failed',
      actor: input.actorName,
      error: reason,
    }).catch(() => undefined);
  }

  try {
    await runWorkflowDeliveryStep({
      requestId: input.request.id,
      module: 'leave',
      step: 'reserve-leave-balance',
      channel: 'balance',
      actor: input.actorName,
      critical: false,
      task: async () => {
        await applyLeaveBalanceImpact({
          employee: input.requester,
          leaveType: input.leaveType,
          days: input.leaveDays,
          mode: 'reserve-pending',
          required: true,
        });
        invalidateEssPortalCache();
      },
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Leave balance reservation failed.';
    deliveryWarnings.push(reason);
    console.error('[leave-workflow] leave balance reservation failed after submit', error);
  }

  try {
    await notifyLeaveWorkflow(input.session, {
      requestId: input.request.id,
      recipient: input.requester,
      title: 'Leave request submitted',
      body: `${input.title} has been submitted and routed to ${input.lineManagerLabel}. It must be approved within ${workflowDeadlineDays} working days.`,
      severity: 'success',
      request: input.request,
      requester: input.requester,
      emailEvent: 'submitted',
      baseUrl: input.baseUrl,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Requester notification failed.';
    deliveryWarnings.push(reason);
    console.error('[leave-workflow] requester notification failed after leave submit', error);
  }

  const deliveryTrace = await getLeaveRequestDeliveryTrace(input.request.id);
  return { deliveryWarnings, deliveryTrace };
};

export const repairLeaveRequestApproverRouting = async (
  request: EssLeaveRequest,
  employees: DleEmployeeDirectoryRow[],
  options?: { notify?: boolean; baseUrl?: string | null; actorName?: string },
): Promise<EssLeaveRequest> => {
  if (!PENDING_WORKFLOW_STATUSES.has(request.status)) return request;
  const requester = resolveEmployeeReference(employees, request.employeeId);
  if (!requester) return request;

  const lineManager = resolveLineManagerForEmployee(requester, employees);
  const managerCode = lineManager ? compact(lineManager.employee.employeeCode || lineManager.employee.employeeId) : '';
  const managerLabel = lineManager?.label || compact(request.lineManagerName) || managerOwnerFor(requester);
  const now = new Date().toISOString();
  const needsManagerAssignment = Boolean(managerCode) && !compact(request.lineManagerEmployeeId);
  const updated: EssLeaveRequest = needsManagerAssignment
    ? {
        ...request,
        lineManagerEmployeeId: managerCode,
        lineManagerName: managerLabel,
        updatedAt: now,
      }
    : request;

  const manager = lineManager?.employee
    || (compact(updated.lineManagerEmployeeId) ? resolveEmployeeReference(employees, updated.lineManagerEmployeeId!) : null)
    || resolveLeaveApproverEmployee(updated, requester, employees);

  if (manager && options?.notify && leaveRequestStillNeedsLineManagerEmail(updated) && !(await managerEmailDeliveryComplete(updated))) {
    try {
      await notifyLineManagerLeaveSubmitted({
        request: updated,
        requester,
        manager,
        actorName: options.actorName || 'Leave Workflow',
        baseUrl: options.baseUrl,
      });
    } catch {
      // Delivery trace records the failure; keep routing repair non-blocking.
    }
  }

  return updated;
};

export const loadWorkflowLeaveRequests = async (options?: {
  repair?: boolean;
  notifyMissingManagers?: boolean;
  baseUrl?: string | null;
  actorName?: string;
}) => {
  const { employees } = await readPayrollEmployees();
  const jsonRequests = await readAllEssRequests();
  const dbPending = await readPendingLeaveRequestsFromDb(employees);
  const merged = new Map<string, EssLeaveRequest>();
  for (const item of jsonRequests) merged.set(item.id, item);
  for (const item of dbPending) {
    const existing = merged.get(item.id);
    if (!existing) {
      merged.set(item.id, item);
      continue;
    }
    merged.set(item.id, {
      ...existing,
      ...item,
      employeeId: item.employeeId || existing.employeeId,
      status: item.status || existing.status,
      startDate: item.startDate || existing.startDate,
      endDate: item.endDate || existing.endDate,
      leaveType: item.leaveType || existing.leaveType,
      days: item.days || existing.days,
      selectedDates: item.selectedDates?.length ? item.selectedDates : existing.selectedDates,
      excludedHolidays: item.excludedHolidays?.length ? item.excludedHolidays : existing.excludedHolidays,
      comments: mergeLeaveComments(existing.comments, item.comments),
      workflow: item.workflow?.length ? item.workflow : existing.workflow,
      attachmentNames: existing.attachmentNames?.length ? existing.attachmentNames : item.attachmentNames,
    });
  }

  let requests = [...merged.values()]
    .filter((item) => !isLegacySageLeaveImport(item.id))
    .map((item) => {
    const startDate = normalizeLeaveDate(item.startDate);
    const endDate = normalizeLeaveDate(item.endDate);
    if ((!item.startDate || startDate === item.startDate) && (!item.endDate || endDate === item.endDate)) return item;
    return {
      ...item,
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
    };
  });
  const requestById = new Map(requests.map((item) => [item.id, item]));
  const jsonAfterDateRepair = jsonRequests.map((item) => requestById.get(item.id) || item);
  if (JSON.stringify(jsonRequests) !== JSON.stringify(jsonAfterDateRepair)) {
    await writeAllEssRequests(jsonAfterDateRepair).catch(() => undefined);
    invalidateEssPortalCache();
  }
  if (options?.repair) {
    const repaired = await Promise.all(requests.map((request) => repairLeaveRequestApproverRouting(request, employees, {
      notify: options.notifyMissingManagers,
      baseUrl: options.baseUrl,
      actorName: options.actorName,
    })));
    const changed = repaired.some((item, index) => JSON.stringify(item) !== JSON.stringify(requests[index]));
    requests = repaired;
    if (changed) {
      const repairedById = new Map(repaired.map((item) => [item.id, item]));
      const nextJson = jsonAfterDateRepair.map((item) => repairedById.get(item.id) || item);
      for (const item of repaired) {
        if (!jsonAfterDateRepair.some((existing) => existing.id === item.id)) nextJson.unshift(item);
      }
      await writeAllEssRequests(nextJson).catch(() => undefined);
      invalidateEssPortalCache();
    }
  }

  return requests;
};

const STALE_EXPIRY_STATUSES = ['Line Manager Review', 'HR Review', 'Submitted', 'Under Review'];

/**
 * Close a timed-out request in [hris].[LeaveApplications] and give its reserved days back.
 * Without this the SQL row stays "Under Review", is merged back as pending on the next load,
 * and the days stay locked in PendingBalance.
 */
const terminateStaleLeaveRequestInDb = async (item: EssLeaveRequest, employees: DleEmployeeDirectoryRow[]) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) return;
  const updated = await pool.request()
    .input('Id', sql.NVarChar(120), item.id)
    .input('WorkflowJson', sql.NVarChar(sql.MAX), JSON.stringify(item.workflow || []))
    .input('CommentsJson', sql.NVarChar(sql.MAX), JSON.stringify(item.comments || []))
    .query(`
UPDATE [hris].[LeaveApplications]
SET [StatusName]=N'Terminated',[WorkflowStage]=N'Closed',[ApprovalStatus]=N'Terminated',
    [WorkflowJson]=@WorkflowJson,[CommentsJson]=@CommentsJson,[UpdatedAt]=SYSUTCDATETIME()
OUTPUT deleted.[EmployeeId],deleted.[LeaveType],deleted.[BalanceImpact],deleted.[StartDate],deleted.[PolicyComplianceStatus]
WHERE [Id]=@Id AND [StatusName] IN (N'Submitted',N'Under Review',N'Line Manager Review',N'HR Review');`);
  const row = updated.recordset?.[0] as { EmployeeId?: string; LeaveType?: string } | undefined;
  if (!row) return;
  const requester = resolveEmployeeReference(employees, compact(row.EmployeeId) || item.employeeId);
  if (!requester) return;
  await reconcileLeavePendingBalance(requester, compact(row.LeaveType) || item.leaveType);
};

export const expireStaleLeaveRequests = async (requests: EssLeaveRequest[]) => {
  let changed = false;
  const now = new Date().toISOString();
  const terminated: EssLeaveRequest[] = [];
  const next = requests.map((item) => {
    if (!/leave/i.test(item.category) || !STALE_EXPIRY_STATUSES.includes(item.status)) return item;
    const slaAnchor = item.submittedAt || item.updatedAt;
    if (!slaAnchor || workingDaysSince(slaAnchor) <= workflowDeadlineDays) return item;
    changed = true;
    const expired: EssLeaveRequest = {
      ...item,
      status: 'Terminated' as EssLeaveRequestStatus,
      updatedAt: now,
      comments: [
        ...(item.comments || []),
        {
          at: now,
          actor: 'Leave Workflow Engine',
          comment: `Leave request automatically terminated because it was not approved within ${workflowDeadlineDays} working days.`,
        },
      ],
      workflow: (item.workflow || []).map((step) =>
        ['Pending', 'Current'].includes(step.status)
          ? { ...step, status: 'Terminated', actedAt: now, comment: `Auto-terminated after ${workflowDeadlineDays} working days.` }
          : step,
      ),
    };
    terminated.push(expired);
    return expired;
  });
  if (changed) await writeAllEssRequests(next).catch((error) => {
    console.warn('[leave-workflow] stale leave expiry could not persist ESS JSON', error);
  });
  if (terminated.length) {
    const { employees } = await readPayrollEmployees();
    for (const item of terminated) {
      await terminateStaleLeaveRequestInDb(item, employees).catch((error) => {
        console.warn('[leave-workflow] stale leave expiry could not update SQL', { id: item.id, error });
      });
    }
    invalidateEssPortalCache();
  }
  return next;
};

const normalizeLeaveStatus = (status: string): LeaveStatus => {
  const normalized = clean(status).toLowerCase();
  if (['approved', 'closed'].includes(normalized)) return normalized === 'closed' ? 'Completed' : 'Approved';
  if (['submitted', 'pending'].includes(normalized)) return 'Submitted';
  if (['line manager review', 'hr review', 'finance review'].includes(normalized)) return 'Under Review';
  if (['under review', 'review'].includes(normalized)) return 'Under Review';
  if (['rejected', 'declined'].includes(normalized)) return 'Rejected';
  if (['withdrawn'].includes(normalized)) return 'Withdrawn';
  if (['cancelled', 'canceled'].includes(normalized)) return 'Cancelled';
  if (['terminated', 'expired'].includes(normalized)) return 'Terminated';
  if (['completed'].includes(normalized)) return 'Completed';
  return 'Draft';
};

const dateOnly = (value: unknown) => normalizeLeaveDate(value);

export const normalizeLeaveDate = (value: unknown) => {
  const text = compact(value);
  if (!text) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const direct = new Date(text);
  if (!Number.isNaN(direct.getTime())) return direct.toISOString().slice(0, 10);
  const year = new Date().getFullYear();
  const withYear = new Date(`${text} ${year}`);
  if (!Number.isNaN(withYear.getTime())) return withYear.toISOString().slice(0, 10);
  return '';
};

export const managerOwnerFor = (employee: DleEmployeeDirectoryRow) =>
  compact(employee.managerName) || compact((employee as Record<string, unknown>).supervisor) || 'Line Manager / Lead / Supervisor';

export const leaveWorkflowFor = (
  employee: DleEmployeeDirectoryRow,
  relieverName: string,
  status: EssLeaveRequestStatus,
  now: string,
  lineManagerName?: string,
  hrApproverName?: string,
) => [
  { stage: 'Employee Request', owner: employee.fullName, status: 'Completed', actedAt: now, comment: 'Submitted from Employee Self-Service.' },
  {
    stage: 'Line Manager / Lead / Supervisor',
    owner: lineManagerName || managerOwnerFor(employee),
    status: status === 'Line Manager Review' ? 'Current' : status === 'HR Review' || status === 'Approved' ? 'Completed' : 'Pending',
    actedAt: status === 'Line Manager Review' ? null : status === 'HR Review' || status === 'Approved' ? now : null,
    comment: 'Approval validity: 5 working days.',
  },
  {
    stage: 'HR Manager / Head',
    owner: compact(hrApproverName) || 'HR Manager / Head',
    status: status === 'HR Review' ? 'Current' : status === 'Approved' ? 'Completed' : 'Pending',
    actedAt: status === 'Approved' ? now : null,
    comment: 'Final HR approval and leave balance confirmation.',
  },
  {
    stage: 'Requester Notification',
    owner: employee.fullName,
    status: status === 'Approved' ? 'Delivered' : 'Pending',
    actedAt: status === 'Approved' ? now : null,
    comment: 'Requester notified after final approval.',
  },
  {
    stage: 'Reliever Notification',
    owner: relieverName || 'Selected reliever',
    status: status === 'Approved' ? 'Delivered' : 'Pending',
    actedAt: status === 'Approved' ? now : null,
    comment: 'Reliever notified after final approval.',
  },
];

const employeeKeys = (employee: DleEmployeeDirectoryRow) => {
  const keys = new Set<string>();
  for (const raw of buildEssEmployeeLookupKeys(employee)) {
    const normalized = normalizePayrollMatchKey(raw);
    if (normalized) keys.add(normalized);
    const embeddedCode = employeeCodeFromReference(raw);
    if (embeddedCode) {
      const codeKey = normalizePayrollMatchKey(embeddedCode);
      if (codeKey) keys.add(codeKey);
    }
  }
  return [...keys];
};

const namesMatch = (left: string, right: string) => {
  const a = clean(left).toLowerCase();
  const b = clean(right).toLowerCase();
  if (!a || !b) return false;
  // Exact normalized match only — substring includes() caused false approver hits.
  return a === b;
};

/** Reliever names are stored in a different order from the directory. Approver routing stays exact. */
const relieverNamesMatch = (left: string, right: string) =>
  namesMatch(left, right) || personNamesLooselyMatch(left, right);

const employeeCodeFromReference = (reference: string) => {
  const value = clean(reference);
  if (!value) return '';
  const prefixed = value.match(/^([A-Z]{0,5}0*\d+)\s*-/i);
  if (prefixed?.[1]) return prefixed[1].toUpperCase();
  const embedded = value.match(/\b(P\d+|L\d+|NYSC\d+|C\d+)\b/i);
  return embedded?.[1]?.toUpperCase() || '';
};

const referenceMatchesEmployee = (employee: DleEmployeeDirectoryRow, reference: string) => {
  if (!reference) return false;
  if (employeeRequestMatches(employee, reference) || namesMatch(employee.fullName, reference)) return true;
  const embeddedCode = employeeCodeFromReference(reference);
  if (embeddedCode && employeeRequestMatches(employee, embeddedCode)) return true;
  const embeddedName = reference.includes(' - ') ? clean(reference.split(' - ').slice(1).join(' - ')) : '';
  return Boolean(embeddedName && namesMatch(employee.fullName, embeddedName));
};

export const employeeRequestMatches = (employee: DleEmployeeDirectoryRow, requestEmployeeId: string) => {
  const lookup = new Set(employeeKeys(employee));
  const candidates = [
    normalizePayrollMatchKey(requestEmployeeId),
    normalizePayrollMatchKey(employeeCodeFromReference(requestEmployeeId)),
  ].filter(Boolean);
  return candidates.some((key) => lookup.has(key));
};

export const resolveEmployeeReference = (employees: DleEmployeeDirectoryRow[], reference: string) =>
  employees.find((employee) => employeeRequestMatches(employee, reference)) || null;

export const employeeNotificationCode = (employee: DleEmployeeDirectoryRow) =>
  compact(employee.employeeCode) || compact(employee.employeeId);

const leaveSystemSession = (actor: string): SessionPayload => ({
  sub: 'system-leave-workflow',
  username: 'system-leave-workflow',
  fullName: actor || 'Leave Workflow',
  roles: ['System'],
  permissions: ['*'],
  status: 'Active',
  firstLoginRequired: false,
  passwordResetRequired: false,
  iat: Math.floor(Date.now() / 1000),
  exp: Math.floor(Date.now() / 1000) + 3600,
});

const resolveReliever = (request: EssLeaveRequest, employees: DleEmployeeDirectoryRow[]) => {
  const relieverName = compact(request.relieverName);
  if (request.relieverEmployeeId) {
    const byId = resolveEmployeeReference(employees, request.relieverEmployeeId);
    if (byId) return byId;
  }
  if (!relieverName) return null;
  return employees.find((employee) => relieverNamesMatch(employee.fullName, relieverName)) || null;
};

const safeLeaveNotification = async <T>(label: string, task: () => Promise<T>): Promise<T | null> => {
  try {
    return await task();
  } catch (error) {
    console.error(`[leave-workflow] ${label} failed`, error);
    return null;
  }
};

const deliverLeaveEmployeeNotification = async (input: {
  session: SessionPayload;
  employee: DleEmployeeDirectoryRow;
  title: string;
  body: string;
  severity?: 'info' | 'success' | 'warning' | 'critical';
  requestId: string;
  kind?: 'Approval' | 'Workflow' | 'Notification';
  sendEmail?: () => Promise<MailSendResult | unknown>;
  href?: string;
  emailStep?: string;
  actorName?: string;
  criticalEmail?: boolean;
}): Promise<LeaveNotificationDeliveryResult> => {
  const result: LeaveNotificationDeliveryResult = {
    inApp: { ok: false },
    email: { ok: false, skipped: !input.sendEmail },
  };
  const actor = input.actorName || input.session.fullName;
  const stepBase = input.emailStep || input.title.toLowerCase().replace(/\s+/g, '-');

  try {
    await runWorkflowDeliveryStep({
      requestId: input.requestId,
      module: 'leave',
      step: `${stepBase}-in-app`,
      channel: 'in-app',
      actor,
      recipientCode: employeeNotificationCode(input.employee),
      critical: false,
      task: async () => {
        await createEnterpriseNotification(input.session, {
          kind: input.kind || 'Workflow',
          module: 'Leave Management',
          title: input.title,
          body: input.body,
          severity: input.severity || 'info',
          recipientEmployeeCode: employeeNotificationCode(input.employee),
          href: input.href || '/workforce-portal?tab=leave',
          channels: ['In-App', 'Email'],
          metadata: { requestId: input.requestId },
          actor: input.session.fullName,
        });
      },
    });
    result.inApp.ok = true;
  } catch (error) {
    result.inApp.error = error instanceof Error ? error.message : 'In-app notification failed.';
  }

  if (!input.sendEmail) return result;

  const managerEmail = await resolveEmployeeMailbox(input.employee);
  const provider = resolveMailProvider() || 'not configured';
  if (!managerEmail) {
    const reason = `No email address found for ${input.employee.fullName} (${employeeNotificationCode(input.employee)}).`;
    result.email.reason = reason;
    await recordWorkflowDelivery({
      requestId: input.requestId,
      module: 'leave',
      step: input.emailStep || stepBase,
      channel: 'email',
      status: 'failed',
      actor,
      recipientCode: employeeNotificationCode(input.employee),
      provider,
      error: reason,
    }).catch(() => undefined);
    if (input.criticalEmail !== false) {
      throw new WorkflowDeliveryError({
        step: input.emailStep || stepBase,
        channel: 'email',
        requestId: input.requestId,
        reason,
      });
    }
    return result;
  }

  try {
    const emailResult = await runWorkflowDeliveryStep({
      requestId: input.requestId,
      module: 'leave',
      step: input.emailStep || stepBase,
      channel: 'email',
      actor,
      recipientCode: employeeNotificationCode(input.employee),
      recipientEmail: managerEmail,
      provider,
      critical: input.criticalEmail !== false,
      task: async () => {
        const sent = await input.sendEmail!();
        if (sent && typeof sent === 'object' && 'sent' in (sent as MailSendResult)) {
          return assertMailSendResult(sent as MailSendResult, input.emailStep || stepBase, input.requestId);
        }
        return { sent: true } as MailSendResult;
      },
    });
    result.email.ok = true;
    result.email.messageId = (emailResult as MailSendResult | undefined)?.messageId;
    result.email.provider = (emailResult as MailSendResult | undefined)?.provider || provider;
  } catch (error) {
    result.email.reason = error instanceof Error ? error.message : 'Email delivery failed.';
    if (input.criticalEmail !== false) throw error;
  }

  return result;
};

export const notifyLeaveFinalApproval = async (input: {
  request: EssLeaveRequest;
  requester: DleEmployeeDirectoryRow;
  actorName: string;
  baseUrl?: string | null;
}) => {
  const session = leaveSystemSession(input.actorName);
  const { employees } = await readPayrollEmployees();
  const requestLabel = input.request.title || `${input.request.leaveType} leave`;
  const requesterBody = `${requestLabel} (${input.request.startDate} to ${input.request.endDate}) has received final HR approval.`;

  const requesterDelivery = await safeLeaveNotification('requester final-approval notification', () =>
    deliverLeaveEmployeeNotification({
      session,
      employee: input.requester,
      title: 'Leave request approved',
      body: requesterBody,
      severity: 'success',
      requestId: input.request.id,
      href: '/workforce-portal?tab=leave&leaveSection=applications',
      sendEmail: () => sendLeaveWorkflowEmail({
        event: 'approved',
        request: input.request,
        requester: input.requester,
        recipient: input.requester,
        actorName: input.actorName,
        baseUrl: input.baseUrl,
      }),
    }));

  const reliever = resolveReliever(input.request, employees);
  if (!reliever) return { requester: requesterDelivery, reliever: null, relieverCode: '' };

  const relieverBody = `You have been assigned as reliever for ${input.requester.fullName}: ${requestLabel} (${input.request.startDate} to ${input.request.endDate}).`;
  const relieverDelivery = await safeLeaveNotification('reliever final-approval notification', () =>
    deliverLeaveEmployeeNotification({
      session,
      employee: reliever,
      title: 'Leave reliever assignment confirmed',
      body: relieverBody,
      severity: 'info',
      requestId: input.request.id,
      sendEmail: () => sendLeaveRelieverAssignmentEmail({
        request: input.request,
        requester: input.requester,
        reliever,
        actorName: input.actorName,
        baseUrl: input.baseUrl,
      }),
    }));
  return { requester: requesterDelivery, reliever: relieverDelivery, relieverCode: employeeNotificationCode(reliever) };
};

/** Send the final-approval emails again for one approved request. Reads the SQL application, not a stale JSON copy. */
export const deliverLeaveFinalApprovalNotice = async (requestId: string, baseUrl?: string | null) => {
  invalidatePayrollEmployeeCache();
  const { employees } = await readPayrollEmployees();
  const pool = await getDleEnterpriseDbPool();
  if (!pool) throw new Error('DLE_Enterprise database is not available.');
  const result = await pool.request()
    .input('Id', sql.NVarChar(120), requestId)
    .query(`
SELECT TOP 1 [Id],[EmployeeId],[FullName],[LeaveType],[StartDate],[EndDate],[Days],[StatusName],[WorkflowStage],[ActingOfficer],[ManagerName],[CreatedAt],[UpdatedAt]
FROM [hris].[LeaveApplications]
WHERE [Id]=@Id;`);
  const row = result.recordset?.[0] as Record<string, unknown> | undefined;
  const request = row ? essLeaveRequestFromDbRow(row, employees) : null;
  if (!request) throw new Error(`Leave request ${requestId} was not found.`);
  if (request.status !== 'Approved') throw new Error(`Leave request ${requestId} is ${request.status}, not Approved.`);
  const requester = resolveEmployeeReference(employees, request.employeeId);
  if (!requester) throw new Error(`Requester ${request.employeeId} could not be resolved.`);
  const delivery = await notifyLeaveFinalApproval({
    request,
    requester,
    actorName: 'Leave Workflow',
    baseUrl: baseUrl || 'https://dleconnect.dormanlongeng.com:1432',
  });
  return {
    requestId,
    requesterCode: employeeNotificationCode(requester),
    relieverCode: delivery?.relieverCode || request.relieverEmployeeId || '',
    relieverName: request.relieverName || '',
    requesterEmailSent: Boolean(delivery?.requester?.email?.ok),
    relieverEmailSent: Boolean(delivery?.reliever?.email?.ok),
    requesterEmailReason: delivery?.requester?.email?.reason || '',
    relieverEmailReason: delivery?.reliever?.email?.reason || '',
  };
};

export const notifyLeaveRejected = async (input: {
  request: EssLeaveRequest;
  requester: DleEmployeeDirectoryRow;
  actorName: string;
  reason?: string;
  baseUrl?: string | null;
}) => {
  const session = leaveSystemSession(input.actorName);
  const requestLabel = input.request.title || `${input.request.leaveType} leave`;
  const body = `${requestLabel} was rejected by ${input.actorName}.${input.reason ? ` Reason: ${input.reason}` : ''}`;

  await safeLeaveNotification('leave rejection notification', () =>
    deliverLeaveEmployeeNotification({
      session,
      employee: input.requester,
      title: 'Leave request rejected',
      body,
      severity: 'warning',
      requestId: input.request.id,
      kind: 'Approval',
      href: '/workforce-portal?tab=leave&leaveSection=applications',
      sendEmail: () => sendLeaveWorkflowEmail({
        event: 'rejected',
        request: input.request,
        requester: input.requester,
        recipient: input.requester,
        actorName: input.actorName,
        extra: input.reason,
        baseUrl: input.baseUrl,
      }),
    }));
};

export const notifyLeaveAwaitingHrApproval = async (input: {
  request: EssLeaveRequest;
  requester: DleEmployeeDirectoryRow;
  actorName: string;
  baseUrl?: string | null;
}) => {
  const session = leaveSystemSession(input.actorName);
  const requestLabel = input.request.title || `${input.request.leaveType} leave`;

  await safeLeaveNotification('requester manager-approved notification', () =>
    deliverLeaveEmployeeNotification({
      session,
      employee: input.requester,
      title: 'Leave request awaiting HR approval',
      body: `${requestLabel} has been approved by the line manager and is awaiting HR Manager / Head approval.`,
      severity: 'info',
      requestId: input.request.id,
      href: '/workforce-portal?tab=leave&leaveSection=applications',
      sendEmail: () => sendLeaveWorkflowEmail({
        event: 'manager-approved',
        request: input.request,
        requester: input.requester,
        recipient: input.requester,
        actorName: input.actorName,
        baseUrl: input.baseUrl,
      }),
    }));

  const hrRecipients = await resolveHrRecipients((await readPayrollEmployees()).employees || []);
  const hrManager = hrRecipients[0];
  const hrManagerCode = compact(hrManager?.employeeCode || hrManager?.employeeId);
  await safeLeaveNotification('hr approval queue notification', () =>
    createEnterpriseNotification(session, {
      kind: 'Approval',
      module: 'Leave Management',
      title: 'Leave request awaiting HR approval',
      body: `${requestLabel} has been approved by the line manager and is awaiting HR Manager / Head approval.`,
      severity: 'warning',
      recipientEmployeeCode: hrManagerCode || undefined,
      recipientRoles: hrManagerCode ? [] : ['HR Manager', 'HR Head', 'HR Director'],
      href: '/workforce-portal?tab=leave&leaveSection=Approvals',
      channels: ['In-App', 'Email'],
      metadata: { requestId: input.request.id },
      actor: input.actorName,
    }));

  await safeLeaveNotification('hr approver email', () =>
    emailLeaveApproversForRequest({ request: input.request, requester: input.requester, baseUrl: input.baseUrl }));
};

export const notifyLeaveWithdrawn = async (input: {
  request: EssLeaveRequest;
  requester: DleEmployeeDirectoryRow;
  actorName: string;
  reason?: string;
  baseUrl?: string | null;
  previousStatus: EssLeaveRequest['status'];
}) => {
  if (!['Line Manager Review', 'HR Review'].includes(input.previousStatus)) return;

  const { employees } = await readPayrollEmployees();
  const session = leaveSystemSession(input.actorName);
  const requestLabel = input.request.title || `${input.request.leaveType} leave`;
  const withdrawnRequest = { ...input.request, status: 'Cancelled' as EssLeaveRequest['status'] };
  const body = `${input.requester.fullName} withdrew ${requestLabel} (${input.request.startDate} to ${input.request.endDate}).${input.reason ? ` Note: ${input.reason}` : ''} No further approval action is required.`;

  const notifyApprover = async (approver: DleEmployeeDirectoryRow) => {
    await safeLeaveNotification('leave withdrawal approver notification', () =>
      deliverLeaveEmployeeNotification({
        session,
        employee: approver,
        title: 'Leave request withdrawn',
        body,
        severity: 'info',
        requestId: input.request.id,
        kind: 'Approval',
        href: '/workforce-portal?tab=leave&leaveSection=Approvals',
        sendEmail: () => sendLeaveWorkflowEmail({
          event: 'withdrawn',
          request: withdrawnRequest,
          requester: input.requester,
          recipient: approver,
          actorName: input.actorName,
          extra: input.reason,
          baseUrl: input.baseUrl,
        }),
      }));
  };

  if (input.previousStatus === 'Line Manager Review') {
    const manager = input.request.lineManagerEmployeeId
      ? resolveEmployeeReference(employees, input.request.lineManagerEmployeeId)
      : resolveLineManagerRecipient(input.requester, employees);
    if (manager) await notifyApprover(manager);
    return;
  }

  const hrRecipients = await resolveHrRecipients(employees);
  const notified = new Set<string>();
  for (const recipient of hrRecipients.slice(0, 5)) {
    const key = compact(recipient.employeeCode || recipient.employeeId);
    if (!key || notified.has(key)) continue;
    notified.add(key);
    await notifyApprover(recipient);
  }

  const withdrawnHr = hrRecipients[0];
  const withdrawnHrCode = compact(withdrawnHr?.employeeCode || withdrawnHr?.employeeId);
  await safeLeaveNotification('leave withdrawal hr in-app notification', () =>
    createEnterpriseNotification(session, {
      kind: 'Approval',
      module: 'Leave Management',
      title: 'Leave request withdrawn',
      body,
      severity: 'info',
      recipientEmployeeCode: withdrawnHrCode || undefined,
      recipientRoles: withdrawnHrCode ? [] : ['HR Manager', 'HR Head', 'HR Director'],
      href: '/workforce-portal?tab=leave&leaveSection=Approvals',
      channels: ['In-App'],
      metadata: { requestId: input.request.id },
      actor: input.actorName,
    }));
};

const essLeaveRequestFromDbRow = (row: Record<string, unknown>, employees: DleEmployeeDirectoryRow[]): EssLeaveRequest | null => {
  const id = compact(row.Id);
  const rawEmployeeId = compact(row.EmployeeId);
  if (!id || !rawEmployeeId) return null;
  const matchedEmployee = employees.find((employee) => employeeRequestMatches(employee, rawEmployeeId));
  const employeeId = compact(matchedEmployee?.employeeCode || matchedEmployee?.employeeId || rawEmployeeId);
  const actingOfficer = compact(row.ActingOfficer);
  const reliever = actingOfficer
    ? employees.find((employee) => relieverNamesMatch(employee.fullName, actingOfficer) || employeeRequestMatches(employee, actingOfficer))
    : null;
  const startDate = dateOnly(row.StartDate);
  const endDate = dateOnly(row.EndDate);
  const workflowStage = compact(row.WorkflowStage).toLowerCase();
  const statusName = compact(row.StatusName);
  const essStatus: EssLeaveRequestStatus = (() => {
    if (statusName === 'Line Manager Review' || statusName === 'HR Review') return statusName as EssLeaveRequestStatus;
    if (statusName === 'Under Review') {
      if (workflowStage === 'supervisor') return 'Line Manager Review';
      if (workflowStage === 'hr') return 'HR Review';
      return 'Line Manager Review';
    }
    return normalizeEssStatus(statusName);
  })();
  const managerName = compact(row.ManagerName);
  const manager = managerName
    ? employees.find((employee) => referenceMatchesEmployee(employee, managerName))
    : null;
  const exceptionPayload = decodeLeaveExceptionsPayload(row.ExceptionsJson);
  return {
    id,
    employeeId,
    category: 'Leave Application',
    title: `${compact(row.LeaveType) || 'Leave'} — ${compact(row.FullName) || employeeId}`,
    status: essStatus,
    priority: 'Normal',
    submittedAt: compact(row.CreatedAt) || new Date().toISOString(),
    updatedAt: compact(row.UpdatedAt) || new Date().toISOString(),
    approvers: ['Line Manager / Lead / Supervisor', 'HR Manager / Head'],
    comments: parseStoredLeaveComments(row.CommentsJson),
    leaveType: compact(row.LeaveType) || 'Annual Leave',
    startDate: startDate || undefined,
    endDate: endDate || undefined,
    selectedDates: exceptionPayload.selectedDates.length ? exceptionPayload.selectedDates : undefined,
    excludedHolidays: exceptionPayload.excludedHolidays.length ? exceptionPayload.excludedHolidays : undefined,
    days: Number(row.Days || 0) || undefined,
    relieverEmployeeId: reliever ? (reliever.employeeCode || reliever.employeeId) : undefined,
    relieverName: reliever?.fullName || actingOfficer || undefined,
    lineManagerEmployeeId: manager ? (manager.employeeCode || manager.employeeId) : undefined,
    lineManagerName: manager?.fullName || managerName || undefined,
    workflow: parseStoredLeaveWorkflow(row.WorkflowJson),
  };
};

const normalizeEssStatus = (status: string): EssLeaveRequestStatus => {
  if (status === 'Under Review') return 'Under Review';
  if (status === 'Completed') return 'Approved';
  if (status === 'Cancelled' || status === 'Withdrawn') return 'Rejected';
  if (['Approved', 'Rejected', 'Terminated', 'Submitted', 'Draft', 'Line Manager Review', 'HR Review', 'Finance Review', 'Closed'].includes(status)) {
    return status as EssLeaveRequestStatus;
  }
  return 'Submitted';
};

const loadLeaveRequestSnapshot = async (applicationId: string, employees: DleEmployeeDirectoryRow[]) => {
  const fromEss = (await readAllEssRequests()).find((item) => item.id === applicationId && /leave/i.test(item.category));
  if (fromEss) {
    const requester = resolveEmployeeReference(employees, fromEss.employeeId);
    if (requester) return { request: fromEss, requester };
  }
  const pool = await getDleEnterpriseDbPool();
  if (!pool) return null;
  const result = await pool.request()
    .input('Id', sql.NVarChar(120), applicationId)
    .query(`
SELECT TOP 1 [Id],[EmployeeId],[FullName],[LeaveType],[StartDate],[EndDate],[Days],[StatusName],[ActingOfficer],[CreatedAt],[UpdatedAt]
FROM [hris].[LeaveApplications]
WHERE [Id]=@Id;`);
  const request = essLeaveRequestFromDbRow(result.recordset[0] as Record<string, unknown>, employees);
  if (!request) return null;
  const requester = resolveEmployeeReference(employees, request.employeeId);
  if (!requester) return null;
  return { request, requester };
};

const resolveLineManagerRecipient = (requester: DleEmployeeDirectoryRow, employees: DleEmployeeDirectoryRow[]) =>
  resolveLineManagerForEmployee(requester, employees)?.employee || null;

export type ResolvedLineManager = {
  employee: DleEmployeeDirectoryRow;
  label: string;
  source: 'reporting-manager';
};

/**
 * Approval routing must never guess an approver. Only the HRIS reporting manager
 * (job information `reporting_manager`) is accepted; functional manager, department
 * head, departmental inference and hardcoded department overrides are deliberately
 * not used as fallbacks. Callers must surface an error when this returns null.
 */
export const resolveLineManagerForEmployee = (
  requester: DleEmployeeDirectoryRow,
  employees: DleEmployeeDirectoryRow[],
): ResolvedLineManager | null => {
  const reference = compact(requester.managerName);
  if (!reference) return null;

  const inactive = /inactive|terminated|resigned|retired|deceased|suspend/i;
  const isSelf = (candidate: DleEmployeeDirectoryRow) =>
    employeeRequestMatches(candidate, requester.employeeId)
    || (requester.employeeCode && employeeRequestMatches(candidate, requester.employeeCode));

  const found = employees.find((employee) =>
    !inactive.test(compact(employee.status))
    && !isSelf(employee)
    && referenceMatchesEmployee(employee, reference));

  return found ? { employee: found, label: found.fullName, source: 'reporting-manager' } : null;
};

/** Consistent, actionable message when an employee has no usable reporting manager. */
export const missingReportingManagerMessage = (requester: Pick<DleEmployeeDirectoryRow, 'fullName' | 'employeeCode' | 'employeeId' | 'managerName'>) => {
  const who = compact(requester.fullName)
    || compact(requester.employeeCode)
    || compact(requester.employeeId)
    || 'this employee';
  const code = compact(requester.employeeCode) || compact(requester.employeeId);
  const label = code ? `${who} (${code})` : who;
  return compact(requester.managerName)
    ? `The reporting manager recorded for ${label} ("${compact(requester.managerName)}") does not match an active employee in HRIS. Ask HR to correct the reporting manager before submitting.`
    : `No reporting manager is configured for ${label}. Ask HR to set the reporting manager in HRIS before submitting.`;
};

/** Strict resolver for workflows that must not route to a guessed approver. */
export const resolveLineManagerOrThrow = (
  requester: DleEmployeeDirectoryRow,
  employees: DleEmployeeDirectoryRow[],
): ResolvedLineManager => {
  const resolved = resolveLineManagerForEmployee(requester, employees);
  if (!resolved) throw new Error(missingReportingManagerMessage(requester));
  return resolved;
};

export const notifyLineManagerLeaveSubmitted = async (input: {
  request: EssLeaveRequest;
  requester: DleEmployeeDirectoryRow;
  manager: DleEmployeeDirectoryRow;
  actorName: string;
  baseUrl?: string | null;
}): Promise<LeaveNotificationDeliveryResult> => {
  const session = leaveSystemSession(input.actorName);
  const requestLabel = input.request.title || `${input.request.leaveType} leave`;
  const managerEmail = await resolveEmployeeMailbox(input.manager);
  const result = await deliverLeaveEmployeeNotification({
    session,
    employee: input.manager,
    title: 'Leave request awaiting your approval',
    body: `${input.requester.fullName} submitted ${requestLabel} (${input.request.startDate} to ${input.request.endDate}). Review in ESS Approvals within ${workflowDeadlineDays} working days.`,
    severity: 'warning',
    requestId: input.request.id,
    kind: 'Approval',
    href: '/workforce-portal?tab=leave&leaveSection=Approvals',
    emailStep: 'line-manager-approval-email',
    actorName: input.actorName,
    criticalEmail: true,
    sendEmail: async () => {
      const sent = await sendLeaveApprovalRequestEmail({
        request: input.request,
        requester: input.requester,
        recipient: input.manager,
        approverKind: 'line-manager',
        baseUrl: input.baseUrl,
      });
      if (sent?.sent) {
        await appendRequestDeliveryComment(
          input.request.id,
          input.actorName,
          `Line manager email delivered to ${input.manager.fullName} (${managerEmail}) via ${sent.provider || resolveMailProvider() || 'mail'}.`,
        ).catch((error) => {
          console.warn('[leave-workflow] delivery receipt was not stored after send', error);
        });
      }
      return sent;
    },
  });

  if (!result.email.ok) {
    throw new WorkflowDeliveryError({
      step: 'line-manager-approval-email',
      channel: 'email',
      requestId: input.request.id,
      reason: result.email.reason || `Unable to send approval email to ${managerEmail || input.manager.fullName}.`,
    });
  }

  await appendRequestDeliveryComment(
    input.request.id,
    input.actorName,
    `Line manager email delivered to ${input.manager.fullName} (${managerEmail}) via ${result.email.provider || resolveMailProvider() || 'mail'}.`,
  ).catch(() => undefined);

  return result;
};

export const retryLeaveManagerNotification = async (input: {
  requestId: string;
  actorName: string;
  baseUrl?: string | null;
}) => {
  invalidatePayrollEmployeeCache();
  const { employees } = await readPayrollEmployees();
  const request = (await loadWorkflowLeaveRequests()).find((item) => item.id === input.requestId);
  if (!request) throw new Error('Leave request not found.');
  // Manual retry must still work after the first successful send. Only block when the
  // line-manager stage is actually finished (routed to HR / closed).
  const status = compact(request.status);
  const hrAlreadyCurrent = (request.workflow || []).some((step) =>
    /hr manager|^hr$/i.test(compact(step.stage)) && /current|completed|approved/i.test(compact(step.status)));
  const managerStageDone = ['HR Review', 'Approved', 'Rejected', 'Terminated', 'Closed', 'Cancelled', 'Withdrawn', 'Completed'].includes(status)
    || (request.comments || []).some((entry) =>
      /line manager\s*\/\s*supervisor approval completed|routed to hr manager/i.test(compact(entry.comment)))
    || hrAlreadyCurrent;
  if (managerStageDone || !['Line Manager Review', 'Submitted', 'Under Review'].includes(status)) {
    throw new Error(`Leave request ${input.requestId} is not awaiting manager approval.`);
  }
  const requester = resolveEmployeeReference(employees, request.employeeId);
  if (!requester) throw new Error('Leave requester could not be resolved.');
  const manager = resolveLeaveApproverEmployee(request, requester, employees);
  if (!manager) throw new Error('Line manager could not be resolved for this request.');
  const managerDelivery = await notifyLineManagerLeaveSubmitted({
    request,
    requester,
    manager,
    actorName: input.actorName,
    baseUrl: input.baseUrl,
  });
  const session = leaveSystemSession(input.actorName);
  const requestLabel = request.title || `${request.leaveType} leave`;
  let applicant: LeaveNotificationDeliveryResult = {
    inApp: { ok: false },
    email: { ok: false },
  };
  try {
    await notifyLeaveWorkflow(session, {
      requestId: request.id,
      recipient: requester,
      title: 'Leave request submitted',
      body: `${requestLabel} has been submitted and routed to ${manager.fullName}. It must be approved within ${workflowDeadlineDays} working days.`,
      severity: 'success',
      request,
      requester,
      emailEvent: 'submitted',
      baseUrl: input.baseUrl,
    });
    applicant = { inApp: { ok: true }, email: { ok: true } };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Applicant confirmation email failed.';
    applicant = { inApp: { ok: false }, email: { ok: false, reason } };
    await appendRequestDeliveryComment(
      request.id,
      input.actorName,
      `Applicant confirmation email FAILED for ${requester.fullName}: ${reason}`,
    ).catch(() => undefined);
  }
  return { ...managerDelivery, applicant };
};

/** HR roles that receive HR-stage leave emails. */
const LEAVE_HR_NOTIFY_ROLES = new Set(['hr manager', 'hr head', 'hr director']);
/** HR roles that can action HR Review. Includes HR Administrator — production HR Manager is often assigned that role. */
const LEAVE_HR_ACTION_ROLES = new Set(['hr manager', 'hr head', 'hr director', 'hr officer', 'leave administrator', 'hr administrator']);
const LEAVE_HR_TITLE_PATTERN = /\bhr[\s._-]*(manager|head|director)\b/i;

export const isLeaveHrActor = (roles: string[] = [], jobTitle?: string | null, designation?: string | null) => {
  const roleText = roles.map((role) => role.toLowerCase().trim());
  if (roleText.some((role) => LEAVE_HR_ACTION_ROLES.has(role))) return true;
  return LEAVE_HR_TITLE_PATTERN.test(`${jobTitle || ''} ${designation || ''}`);
};

const isLeaveHrNotifyActor = (roles: string[] = [], jobTitle?: string | null, designation?: string | null) => {
  const roleText = roles.map((role) => role.toLowerCase().trim());
  if (roleText.some((role) => LEAVE_HR_NOTIFY_ROLES.has(role))) return true;
  return LEAVE_HR_TITLE_PATTERN.test(`${jobTitle || ''} ${designation || ''}`);
};

const actorMatchesLeaveReference = (actor: DleEmployeeDirectoryRow, reference?: string | null) => {
  const value = compact(reference);
  if (!value) return false;
  return employeeRequestMatches(actor, value)
    || referenceMatchesEmployee(actor, value)
    || supervisorCodesMatch(actor.employeeCode, value)
    || supervisorCodesMatch(actor.employeeId, value);
};

const resolveHrRecipients = async (employees: DleEmployeeDirectoryRow[]) => {
  const named = findNamedHrManager(employees);
  if (named) return [named];

  const users = await readUsers().catch(() => []);
  const byKey = new Map<string, DleEmployeeDirectoryRow>();

  for (const user of users) {
    if (user.status && user.status !== 'Active') continue;
    const roles = user.roles || [];
    if (!isLeaveHrNotifyActor(roles, user.jobTitle, user.jobTitle)) continue;

    const code = compact(user.employeeCode || user.employeeId || user.username).toUpperCase();
    if (!code) continue;

    const directoryEmployee = employees.find((employee) =>
      [employee.employeeCode, employee.employeeId, employee.sourceEmployeeId]
        .map((value) => compact(value).toUpperCase())
        .includes(code),
    );

    const key = directoryEmployee?.employeeId || code;
    if (byKey.has(key)) continue;

    byKey.set(key, directoryEmployee || ({
      id: code,
      employeeId: code,
      employeeCode: code,
      employeeDbId: 0,
      fullName: compact(user.fullName) || code,
      email: compact(user.email),
      officialEmail: compact(user.email),
      jobTitle: 'HR Manager',
      designation: 'HR Manager',
      department: 'Human Resources',
      status: 'Active',
    } as DleEmployeeDirectoryRow));
  }

  // Fallback: directory titles only when no auth HR Manager recipients exist.
  if (!byKey.size) {
    for (const employee of employees) {
      if (!LEAVE_HR_TITLE_PATTERN.test(`${employee.jobTitle || ''} ${employee.designation || ''}`)) continue;
      const key = employee.employeeId || employee.employeeCode;
      if (!key || byKey.has(key)) continue;
      byKey.set(key, employee);
    }
  }

  return Array.from(byKey.values());
};

export const emailLeaveApproversForRequest = async (input: {
  request: EssLeaveRequest;
  requester: DleEmployeeDirectoryRow;
  baseUrl?: string | null;
}) => {
  const { employees } = await readPayrollEmployees();
  if (input.request.status === 'Line Manager Review') {
    const recipient = resolveLeaveApproverEmployee(input.request, input.requester, employees);
    if (recipient) {
      await sendLeaveApprovalRequestEmail({
        request: input.request,
        requester: input.requester,
        recipient,
        approverKind: 'line-manager',
        baseUrl: input.baseUrl,
      });
    }
    return;
  }
  if (input.request.status === 'HR Review') {
    const recipients = await resolveHrRecipients(employees);
    for (const recipient of recipients.slice(0, 5)) {
      await sendLeaveApprovalRequestEmail({
        request: input.request,
        requester: input.requester,
        recipient,
        approverKind: 'hr',
        baseUrl: input.baseUrl,
      });
    }
  }
};

export type LeaveApproverKind = 'line-manager' | 'hr' | null;

/**
 * Leave approval is only Line Manager (assigned reporting manager) then HR.
 * Role membership alone must never unlock company-wide Line Manager Review queues.
 */
export const resolveLeaveApproverKind = (input: {
  actor: DleEmployeeDirectoryRow;
  requester: DleEmployeeDirectoryRow;
  request: EssLeaveRequest;
  roles?: string[];
  isGlobalAdmin?: boolean;
  employees?: DleEmployeeDirectoryRow[];
}): LeaveApproverKind => {
  const { actor, requester, request, roles = [], employees = [] } = input;
  if (!['Line Manager Review', 'HR Review', 'Under Review'].includes(request.status)) return null;

  const isHrActor = isLeaveHrActor(roles, actor.jobTitle, actor.designation);

  if (request.status === 'HR Review') {
    return isHrActor ? 'hr' : null;
  }

  // Line Manager Review — assigned reporting manager only (no manager-role / department-head fan-out).
  if (actorMatchesLeaveReference(actor, request.lineManagerEmployeeId) || actorMatchesLeaveReference(actor, request.lineManagerName)) {
    return 'line-manager';
  }
  if (employeeReportsToManager({ managerName: requester.managerName, functionalManager: '', departmentHead: '' }, actor)) {
    return 'line-manager';
  }
  const resolvedManager = employees.length ? resolveLineManagerForEmployee(requester, employees) : null;
  if (resolvedManager && (
    employeeRequestMatches(actor, resolvedManager.employee.employeeId)
    || actorMatchesLeaveReference(actor, resolvedManager.employee.employeeCode)
    || actorMatchesLeaveReference(actor, resolvedManager.employee.fullName)
  )) {
    return 'line-manager';
  }
  if (actorMatchesLeaveReference(actor, requester.managerName)) {
    return 'line-manager';
  }
  return null;
};

export const pendingLeaveApprovalsForActor = (
  actor: DleEmployeeDirectoryRow,
  requests: EssLeaveRequest[],
  employees: DleEmployeeDirectoryRow[],
  roles: string[] = [],
  isGlobalAdmin = false,
) => {
  const employeeById = new Map(employees.flatMap((employee) => [
    [employee.employeeId, employee],
    [employee.employeeCode || '', employee],
  ].filter(([key]) => Boolean(key)) as Array<[string, DleEmployeeDirectoryRow]>));

  const namedHr = findNamedHrManager(employees);
  const hrFallbackName = compact(namedHr?.fullName) || '';

  return requests
    .filter((request) => /leave/i.test(request.category))
    .filter((request) => ['Line Manager Review', 'HR Review', 'Under Review'].includes(request.status))
    .map((request) => {
      const requester = resolveEmployeeReference(employees, request.employeeId)
        || employeeById.get(request.employeeId)
        || ({
          id: request.employeeId,
          employeeId: request.employeeId,
          employeeCode: request.employeeId,
          employeeDbId: 0,
          fullName: request.title || request.employeeId,
          jobTitle: 'Employee',
          designation: 'Employee',
          department: 'Unassigned',
          status: 'Active',
          managerName: request.lineManagerName || '',
        } as DleEmployeeDirectoryRow);
      const approverKind = resolveLeaveApproverKind({ actor, requester, request, roles, isGlobalAdmin, employees });
      if (!approverKind) return null;
      const requesterAny = requester as DleEmployeeDirectoryRow & { designation?: string; jobTitle?: string; costCenter?: string; salaryGrade?: string };
      const elapsedWorkingDays = request.submittedAt ? workingDaysSince(request.submittedAt) : 0;
      const slaStatus = elapsedWorkingDays > workflowDeadlineDays
        ? 'Overdue'
        : elapsedWorkingDays >= Math.ceil(workflowDeadlineDays * 0.75)
          ? 'At Risk'
          : 'On Track';
      const stage = approverKind === 'line-manager' ? 'Line Manager Review' : 'HR Review';
      const pending = leavePendingInfo({
        status: stage,
        lineManagerName: request.lineManagerName || requester.managerName,
        hrApproverName: hrFallbackName,
        workflow: request.workflow,
      });
      return {
        id: request.id,
        requestId: request.id,
        title: request.title || `${request.leaveType || 'Leave'} Request`,
        employee: requester.fullName,
        employeeId: requester.employeeId,
        employeeCode: requesterAny.employeeCode || requester.employeeId,
        type: request.leaveType || 'Leave',
        days: request.days || 0,
        startDate: request.startDate || '',
        endDate: request.endDate || '',
        stage,
        status: request.status,
        approvalLabel: pending.label,
        pendingWith: pending.pendingWith || pending.role || '',
        lineManagerName: request.lineManagerName || requester.managerName || '',
        hrApproverName: hrFallbackName,
        reliever: request.relieverName || 'Not configured',
        handover: request.handover || '—',
        conflict: 'No conflict',
        approverKind,
        department: requesterAny.department || 'Unassigned',
        designation: requesterAny.jobTitle || requesterAny.designation || 'Employee',
        costCentre: requesterAny.costCenter || requesterAny.department || 'Unassigned',
        appliedOn: request.submittedAt || '',
        priority: request.priority || 'Normal',
        reason: request.reason || '',
        slaStatus,
        elapsedWorkingDays,
        slaWorkingDays: workflowDeadlineDays,
        attachmentNames: request.attachmentNames || [],
        comments: (request.comments || []).map((entry) => ({ at: entry.at, actor: entry.actor, comment: entry.comment })),
      };
    })
    .filter(Boolean) as Array<{
      id: string;
      requestId: string;
      title: string;
      employee: string;
      employeeId: string;
      employeeCode: string;
      type: string;
      days: number;
      startDate: string;
      endDate: string;
      stage: string;
      status: string;
      approvalLabel: string;
      pendingWith: string;
      lineManagerName: string;
      hrApproverName: string;
      reliever: string;
      handover: string;
      conflict: string;
      approverKind: LeaveApproverKind;
      department: string;
      designation: string;
      costCentre: string;
      appliedOn: string;
      priority: string;
      reason: string;
      slaStatus: string;
      elapsedWorkingDays: number;
      slaWorkingDays: number;
      attachmentNames: string[];
      comments: Array<{ at: string; actor: string; comment: string }>;
    }>;
};

export type LeaveApprovalHistoryEvent = {
  at: string;
  actor: string;
  action: string;
  comment: string;
};

export type LeaveApprovalHistoryRow = {
  id: string;
  employee: string;
  employeeCode: string;
  leaveType: string;
  type: string;
  from: string;
  to: string;
  startDate: string;
  endDate: string;
  days: number;
  year?: number;
  status: string;
  stage: string;
  approvalStage: string;
  approvalLabel: string;
  pendingWith?: string | null;
  submittedAt: string;
  updatedAt: string;
  lineManager: string;
  reliever: string;
  reason: string;
  events: LeaveApprovalHistoryEvent[];
};

const historyActionFromComment = (comment: string, status: string) => {
  const text = comment.toLowerCase();
  if (text.includes('rejected') || status === 'Rejected') return 'Rejected';
  if (text.includes('withdraw') || text.includes('cancelled')) return 'Withdrawn';
  if (text.includes('line manager') && text.includes('approval completed')) return 'Line manager approved';
  if (text.includes('hr manager') && text.includes('approval')) return 'HR approved';
  if (text.includes('submitted')) return 'Submitted';
  if (text.includes('email delivered')) return 'Manager notified';
  if (text.includes('email failed')) return 'Manager notification failed';
  return 'Update';
};

export const leaveRequestApprovalEvents = (request: EssLeaveRequest): LeaveApprovalHistoryEvent[] => {
  const fromWorkflow = (request.workflow || [])
    .filter((step) => step.actedAt || ['Completed', 'Approved', 'Rejected', 'Terminated'].includes(step.status))
    .map((step) => ({
      at: compact(step.actedAt) || request.updatedAt || request.submittedAt,
      actor: step.owner || 'Leave Workflow',
      action: step.status === 'Completed' ? `${step.stage} completed` : `${step.stage}: ${step.status}`,
      comment: compact(step.comment) || step.status,
    }));
  const fromComments = (request.comments || []).map((entry) => ({
    at: entry.at,
    actor: entry.actor,
    action: historyActionFromComment(entry.comment, request.status),
    comment: entry.comment,
  }));
  const combined = [...fromWorkflow, ...fromComments];
  if (!combined.length) {
    combined.push({
      at: request.submittedAt,
      actor: request.employeeId,
      action: 'Submitted',
      comment: `${request.leaveType || 'Leave'} submitted.`,
    });
  }
  return combined.sort((left, right) => Date.parse(left.at || '') - Date.parse(right.at || '') || 0);
};

const actorIsAssignedLeaveManager = (
  actor: DleEmployeeDirectoryRow,
  request: EssLeaveRequest,
  requester: DleEmployeeDirectoryRow | null,
  employees: DleEmployeeDirectoryRow[],
) => {
  if (actorMatchesLeaveReference(actor, request.lineManagerEmployeeId) || actorMatchesLeaveReference(actor, request.lineManagerName)) {
    return true;
  }
  if (requester && employeeReportsToManager({ managerName: requester.managerName, functionalManager: '', departmentHead: '' }, actor)) {
    return true;
  }
  const resolved = requester ? resolveLineManagerForEmployee(requester, employees) : null;
  return Boolean(resolved && (
    employeeRequestMatches(actor, resolved.employee.employeeId)
    || actorMatchesLeaveReference(actor, resolved.employee.employeeCode)
  ));
};

const historyRowFromRequest = (
  request: EssLeaveRequest,
  requester: DleEmployeeDirectoryRow | null,
): LeaveApprovalHistoryRow => {
  const startDate = request.startDate || '';
  const leaveType = request.leaveType || 'Leave';
  const stage = compact(request.workflow?.find((step) => ['Current', 'Pending'].includes(step.status))?.stage)
    || (request.status === 'HR Review' ? 'HR Review' : request.status === 'Line Manager Review' ? 'Line Manager Review' : request.status);
  const pending = leavePendingInfo({
    status: request.status,
    lineManagerName: request.lineManagerName || requester?.managerName,
    workflow: request.workflow,
  });
  return {
    id: request.id,
    employee: requester?.fullName || request.title || request.employeeId,
    employeeCode: requester?.employeeCode || requester?.employeeId || request.employeeId,
    leaveType,
    type: leaveType,
    from: startDate,
    to: request.endDate || '',
    startDate,
    endDate: request.endDate || '',
    days: Number(request.days || 0),
    year: startDate ? Number(startDate.slice(0, 4)) : undefined,
    status: request.status,
    stage,
    approvalStage: stage,
    approvalLabel: pending.label,
    pendingWith: pending.pendingWith,
    submittedAt: request.submittedAt,
    updatedAt: request.updatedAt,
    lineManager: request.lineManagerName || requester?.managerName || 'Unassigned',
    reliever: request.relieverName || 'Not configured',
    reason: request.reason || '',
    events: leaveRequestApprovalEvents(request),
  };
};

export const leaveHistoryForEmployee = (
  employee: DleEmployeeDirectoryRow,
  requests: EssLeaveRequest[],
) =>
  requests
    .filter((item) => /leave/i.test(item.category) && employeeRequestMatches(employee, item.employeeId))
    .sort((left, right) => Date.parse(right.updatedAt || right.submittedAt) - Date.parse(left.updatedAt || left.submittedAt))
    .map((item) => historyRowFromRequest(item, employee));

export const leaveApprovalHistoryForManager = (
  actor: DleEmployeeDirectoryRow,
  requests: EssLeaveRequest[],
  employees: DleEmployeeDirectoryRow[],
) => {
  const decided = new Set(['Approved', 'Rejected', 'Terminated', 'Closed', 'HR Review', 'Cancelled']);
  return requests
    .filter((item) => /leave/i.test(item.category) && item.startDate && item.endDate)
    .filter((item) => decided.has(item.status))
    .map((item) => {
      const requester = resolveEmployeeReference(employees, item.employeeId);
      if (!actorIsAssignedLeaveManager(actor, item, requester, employees)) return null;
      return historyRowFromRequest(item, requester);
    })
    .filter(Boolean)
    .sort((left, right) => Date.parse(right!.updatedAt || right!.submittedAt) - Date.parse(left!.updatedAt || left!.submittedAt)) as LeaveApprovalHistoryRow[];
};

export const listLiveLeaveApprovalNotifications = async (input: {
  actor: DleEmployeeDirectoryRow;
  employees: DleEmployeeDirectoryRow[];
  roles?: string[];
  isGlobalAdmin?: boolean;
}) => {
  const requests = await loadWorkflowLeaveRequests({ repair: false });
  const queue = pendingLeaveApprovalsForActor(
    input.actor,
    requests.filter((item) => /leave/i.test(item.category) && item.startDate && item.endDate),
    input.employees,
    input.roles || [],
    input.isGlobalAdmin,
  );
  return queue.map((item) => ({
    id: `live-leave-${item.id}`,
    kind: 'Approval' as const,
    module: 'Leave Management',
    title: `Leave approval required: ${item.employee}`,
    body: `${item.type} · ${item.startDate} to ${item.endDate} · ${item.days} day(s) · ${item.stage}`,
    severity: 'warning' as const,
    status: 'Unread' as const,
    href: '/workforce-portal?tab=leave&leaveSection=Approvals',
    createdAt: item.appliedOn || new Date().toISOString(),
    actor: 'Leave Workflow',
    channels: ['In-App'] as Array<'In-App' | 'Email' | 'SMS'>,
    metadata: { requestId: item.id, live: true },
  }));
};

export type LeaveCalendarConfig = {
  blockedPeriods: Array<{ id: string; label: string; startDate: string; endDate: string; reason: string }>;
  holidays: Array<{ id: string; label: string; date: string }>;
  holidayFeed?: { source?: string; sourceUrl?: string | null; syncedAt?: string };
};

const isLeaveCalendarHolidayEntry = (item: { id?: string; label?: string }) => {
  const id = String(item.id || '');
  if (id.startsWith('hr-')) return true;
  return isStatutoryNigeriaWorkHoliday(item.label);
};

export const readLeaveCalendarConfig = async (): Promise<LeaveCalendarConfig> => {
  try {
    const resolved = await resolveNigeriaPublicHolidays();
    const parsed = JSON.parse(await readFile(LEAVE_CALENDAR_CONFIG_PATH, 'utf8')) as LeaveCalendarConfig;
    const fileHolidays = (Array.isArray(parsed.holidays) ? parsed.holidays : []).filter(isLeaveCalendarHolidayEntry);
    const byDate = new Map<string, { id: string; label: string; date: string }>();
    // Resolved statutory feed last so stale Google observances in the on-disk file cannot reappear.
    for (const item of [
      ...fileHolidays,
      ...resolved.holidays.map((h) => ({ id: h.id, label: h.label, date: h.date })),
    ]) {
      const date = normalizeLeaveIsoDate(item.date);
      if (!date) continue;
      if (!isLeaveCalendarHolidayEntry(item)) continue;
      byDate.set(date, { id: String(item.id || `holiday-${date}`), label: String(item.label || 'Public Holiday'), date });
    }
    return {
      blockedPeriods: Array.isArray(parsed.blockedPeriods) ? parsed.blockedPeriods : [],
      holidays: Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date)),
      holidayFeed: {
        source: resolved.source,
        sourceUrl: resolved.sourceUrl || null,
        syncedAt: new Date().toISOString(),
      },
    };
  } catch {
    try {
      const resolved = await resolveNigeriaPublicHolidays();
      return {
        blockedPeriods: [],
        holidays: resolved.holidays.map((item) => ({ id: item.id, label: item.label, date: item.date })),
        holidayFeed: { source: resolved.source, sourceUrl: resolved.sourceUrl || null, syncedAt: new Date().toISOString() },
      };
    } catch {
      return { blockedPeriods: [], holidays: [] };
    }
  }
};

const overlapsBlockedPeriod = (startDate: string, endDate: string, config: LeaveCalendarConfig) =>
  config.blockedPeriods.some((period) => startDate <= period.endDate && endDate >= period.startDate);

const leaveDatesOverlap = (startDate: string, endDate: string, otherStart: string, otherEnd: string) =>
  startDate <= otherEnd && endDate >= otherStart;

const employeeLeaveLookupKeys = (employee: DleEmployeeDirectoryRow) =>
  new Set(
    buildEssEmployeeLookupKeys(employee)
      .flatMap((key) => [key, normalizePayrollMatchKey(key)])
      .map((key) => compact(key).toUpperCase())
      .filter(Boolean),
  );

const blockingLeaveStatuses = new Set([
  'Draft',
  'Submitted',
  'Under Review',
  'Approved',
  'Line Manager Review',
  'HR Review',
  'Finance Review',
]);

const formatConflictMessage = (input: {
  leaveType: string;
  startDate: string;
  endDate: string;
  status: string;
  source?: string;
  id?: string;
}) => {
  const reference = input.id ? ` (${input.id})` : '';
  const source = input.source ? ` from ${input.source}` : '';
  return `Overlapping leave request detected${reference}: ${input.leaveType} ${input.startDate} to ${input.endDate} is ${input.status}${source}. Check My Applications or ask HR to clear the existing record before applying again.`;
};

const blockingLeaveStatusSql = [...blockingLeaveStatuses]
  .map((status) => `N'${status.replace(/'/g, "''")}'`)
  .join(', ');

const OPEN_LEAVE_STATUS_SQL = `N'Submitted',N'Under Review',N'Line Manager Review',N'HR Review',N'Finance Review'`;

/**
 * Set PendingBalance to the days of applications that are still open.
 * Days reserved by requests that were terminated, rejected, cancelled or withdrawn are returned.
 */
export const reconcileLeavePendingBalance = async (employee: DleEmployeeDirectoryRow, leaveType?: string) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) return;
  const keys = [...employeeLeaveLookupKeys(employee)];
  if (!keys.length) return;
  const request = pool.request();
  keys.forEach((key, index) => request.input(`EmployeeKey${index}`, sql.NVarChar(120), key));
  const keySql = keys.map((_, index) => `@EmployeeKey${index}`).join(', ');
  const normalizedType = clean(leaveType) ? normalizeLeaveTypeName(clean(leaveType)) : '';
  if (normalizedType) request.input('LeaveType', sql.NVarChar(120), normalizedType);
  await request.query(`
UPDATE b
SET b.[PendingBalance] = ISNULL(open_leave.[Days], 0),
    b.[UpdatedAt] = SYSUTCDATETIME()
FROM [hris].[LeaveBalances] b
OUTER APPLY (
  SELECT SUM(la.[BalanceImpact]) AS [Days]
  FROM [hris].[LeaveApplications] la
  WHERE la.[EmployeeId] IN (${keySql})
    AND la.[LeaveType] = b.[LeaveType]
    AND la.[StatusName] IN (${OPEN_LEAVE_STATUS_SQL})
    AND la.[Id] NOT LIKE N'sage-leave-tx-%'
) open_leave
WHERE b.[EmployeeId] IN (${keySql})
  ${normalizedType ? 'AND b.[LeaveType] = @LeaveType' : ''}
  AND ISNULL(b.[PendingBalance], 0) <> ISNULL(open_leave.[Days], 0);`);
};

const readEmployeeLeaveBalanceForValidation = async (
  employee: DleEmployeeDirectoryRow,
  leaveType: string,
) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) return null;
  const keys = [...employeeLeaveLookupKeys(employee)];
  if (!keys.length) return null;
  await reconcileLeavePendingBalance(employee, leaveType).catch((error) => {
    console.warn('[leave-workflow] pending leave reconciliation skipped', error);
  });
  const request = pool.request();
  request.input('LeaveType', sql.NVarChar(120), normalizeLeaveTypeName(leaveType));
  keys.forEach((key, index) => request.input(`EmployeeKey${index}`, sql.NVarChar(120), key));
  const keySql = keys.map((_, index) => `@EmployeeKey${index}`).join(', ');
  const result = await request.query(`
SELECT TOP 1 [EmployeeId],[LeaveType],[CurrentBalance],[AccruedBalance],[PendingBalance],[ManualAnnualEntitlement]
FROM [hris].[LeaveBalances]
WHERE [EmployeeId] IN (${keySql})
  AND [LeaveType]=@LeaveType
ORDER BY [UpdatedAt] DESC;`);
  const row = result.recordset[0] as {
    EmployeeId?: string;
    LeaveType?: string;
    CurrentBalance?: number;
    AccruedBalance?: number;
    PendingBalance?: number;
    ManualAnnualEntitlement?: number | null;
  } | undefined;
  if (!row) return null;
  const currentBalance = Number(row.CurrentBalance ?? row.AccruedBalance ?? 0);
  const pendingBalance = Number(row.PendingBalance || 0);
  return {
    employeeId: String(row.EmployeeId || keys[0]),
    leaveType: String(row.LeaveType || leaveType),
    // Bookable days exclude pending/unapproved reservations without reducing stored CurrentBalance.
    currentBalance: Math.max(0, round2(currentBalance - pendingBalance)),
    pendingBalance,
    manualAnnualEntitlement: row.ManualAnnualEntitlement == null ? null : Number(row.ManualAnnualEntitlement),
  };
};

const readHrisLeaveConflictForEmployee = async (input: {
  employee: DleEmployeeDirectoryRow;
  startDate: string;
  endDate: string;
  excludeRequestId?: string;
}) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) return null;
  const keys = [...employeeLeaveLookupKeys(input.employee)];
  if (!keys.length) return null;
  const request = pool.request();
  request.input('StartDate', sql.Date, input.startDate);
  request.input('EndDate', sql.Date, input.endDate);
  keys.forEach((key, index) => request.input(`EmployeeKey${index}`, sql.NVarChar(120), key));
  const keySql = keys.map((_, index) => `@EmployeeKey${index}`).join(', ');
  const excludeSql = input.excludeRequestId ? 'AND [Id] <> @ExcludeId' : '';
  if (input.excludeRequestId) request.input('ExcludeId', sql.NVarChar(120), input.excludeRequestId);
  const result = await request.query(`
SELECT TOP 1 [Id],[EmployeeId],[LeaveType],[StartDate],[EndDate],[StatusName]
FROM [hris].[LeaveApplications]
WHERE [EmployeeId] IN (${keySql})
  AND [StatusName] IN (${blockingLeaveStatusSql})
  AND CAST([StartDate] AS date) <= @EndDate
  AND CAST([EndDate] AS date) >= @StartDate
  ${excludeSql};`);
  const row = result.recordset[0] as {
    Id?: string;
    LeaveType?: string;
    StartDate?: string | Date;
    EndDate?: string | Date;
    StatusName?: string;
  } | undefined;
  if (!row) return null;
  const startDate = normalizeLeaveDate(row.StartDate);
  const endDate = normalizeLeaveDate(row.EndDate);
  if (!startDate || !endDate || !leaveDatesOverlap(input.startDate, input.endDate, startDate, endDate)) return null;
  return {
    id: String(row.Id || ''),
    leaveType: String(row.LeaveType || 'Leave'),
    startDate,
    endDate,
    status: String(row.StatusName || 'Submitted'),
    source: 'HRIS',
  };
};

export const findConflictingLeaveApplication = async (input: {
  employee: DleEmployeeDirectoryRow;
  startDate: string;
  endDate: string;
  selectedDates?: string[];
  excludeRequestId?: string;
}) => {
  const hrisConflict = await readHrisLeaveConflictForEmployee(input);
  if (hrisConflict) {
    // When applicant has scattered days, only block if HRIS range truly overlaps those selected days.
    if (input.selectedDates?.length) {
      const overlapsSelected = input.selectedDates.some(
        (date) => date >= hrisConflict.startDate && date <= hrisConflict.endDate,
      );
      if (!overlapsSelected) {
        // continue to ESS check
      } else {
        return {
          ...hrisConflict,
          message: formatConflictMessage(hrisConflict),
        };
      }
    } else {
      return {
        ...hrisConflict,
        message: formatConflictMessage(hrisConflict),
      };
    }
  }

  const essConflict = (await readAllEssRequests()).find((item) =>
    /leave/i.test(item.category)
    && employeeRequestMatches(input.employee, item.employeeId)
    && item.id !== input.excludeRequestId
    && blockingLeaveStatuses.has(item.status)
    && item.startDate
    && item.endDate
    && leaveApplicationsConflict(
      {
        startDate: input.startDate,
        endDate: input.endDate,
        selectedDates: input.selectedDates,
      },
      {
        startDate: normalizeLeaveDate(item.startDate),
        endDate: normalizeLeaveDate(item.endDate),
        selectedDates: item.selectedDates,
      },
    ),
  );
  if (essConflict) {
    return {
      id: essConflict.id,
      leaveType: essConflict.leaveType || 'Leave',
      startDate: normalizeLeaveDate(essConflict.startDate) || input.startDate,
      endDate: normalizeLeaveDate(essConflict.endDate) || input.endDate,
      status: essConflict.status,
      source: 'ESS',
      message: formatConflictMessage({
        id: essConflict.id,
        leaveType: essConflict.leaveType || 'Leave',
        startDate: normalizeLeaveDate(essConflict.startDate) || input.startDate,
        endDate: normalizeLeaveDate(essConflict.endDate) || input.endDate,
        status: essConflict.status,
        source: 'ESS',
      }),
    };
  }

  return null;
};

export const validateEssLeaveApplication = async (input: {
  employee: DleEmployeeDirectoryRow;
  leaveType: string;
  startDate: string;
  endDate: string;
  days: number;
  selectedDates?: string[];
  acknowledgeHolidays?: boolean;
  relieverEmployeeId: string;
  excludeRequestId?: string;
}) => {
  try {
    const { employee, leaveType, startDate, endDate, relieverEmployeeId } = input;
  const employeeSource = await readPayrollEmployees();
  const reliever = employeeSource.employees.find((item) => item.employeeId === relieverEmployeeId || item.employeeCode === relieverEmployeeId);
  if (!reliever) return { ok: false as const, status: 400, message: 'A reliever must be selected.' };
  if (/inactive|terminated|resigned/i.test(compact(reliever.status))) {
    return { ok: false as const, status: 400, message: 'Reliever must be an active employee.' };
  }
  if ((reliever.employeeCode || reliever.employeeId) === (employee.employeeCode || employee.employeeId)) {
    return { ok: false as const, status: 400, message: 'Employee cannot be selected as own reliever.' };
  }

  const calendar = await readLeaveCalendarConfig();
  if (overlapsBlockedPeriod(startDate, endDate, calendar)) {
    return { ok: false as const, status: 409, message: 'Leave application falls within a blocked period.' };
  }

  if (essLeaveApplicationHasPastDates({ startDate, selectedDates: input.selectedDates }, leaveCalendarTodayIso())) {
    return { ok: false as const, status: 400, message: PAST_LEAVE_APPLICATION_MESSAGE };
  }

  const dayCalc = calculateLeaveDays({
    startDate,
    endDate,
    selectedDates: input.selectedDates,
    holidays: calendar.holidays,
  });
  if (dayCalc.holidayDatesInPeriod.length && !input.acknowledgeHolidays) {
    return {
      ok: false as const,
      status: 409,
      code: 'PUBLIC_HOLIDAY_OVERLAP' as const,
      message: `The leave period includes public holiday(s): ${dayCalc.holidayDatesInPeriod.map((item) => `${item.label} (${item.date})`).join(', ')}. Confirm to continue; holiday days will not be deducted from your leave balance.`,
      holidays: dayCalc.holidayDatesInPeriod,
      calculatedDays: dayCalc.days,
      selectedDates: dayCalc.selectedDates,
    };
  }

  const regularized = calculateLeaveDays({
    startDate,
    endDate,
    selectedDates: dayCalc.selectedDates,
    holidays: calendar.holidays,
  });
  if (regularized.days <= 0) {
    return { ok: false as const, status: 400, message: 'No chargeable leave days remain after excluding weekends and public holidays. Select at least one working day.' };
  }

  if (essLeaveApplicationHasPastDates({ startDate: regularized.startDate, selectedDates: regularized.selectedDates }, leaveCalendarTodayIso())) {
    return { ok: false as const, status: 400, message: PAST_LEAVE_APPLICATION_MESSAGE };
  }

  const conflict = await findConflictingLeaveApplication({
    employee,
    startDate,
    endDate,
    selectedDates: regularized.selectedDates,
    excludeRequestId: input.excludeRequestId,
  });
  if (conflict) return { ok: false as const, status: 409, message: conflict.message };

  if (!isLeaveTypeEligibleForEmployee(employee, leaveType)) {
    return { ok: false as const, status: 409, message: leaveTypeIneligibilityMessage(leaveType) };
  }

  const employeeBalance = await readEmployeeLeaveBalanceForValidation(employee, leaveType);
  const availableBalance = employeeBalance?.currentBalance
    ?? (leaveType === 'Annual Leave' ? annualLeaveEntitlementForEmployee(employee) : 0);
  const validationPayload = {
    balances: employeeBalance
      ? [{
          employeeId: employeeBalance.employeeId,
          leaveType: employeeBalance.leaveType,
          currentBalance: employeeBalance.currentBalance,
          pendingBalance: employeeBalance.pendingBalance,
          manualAnnualEntitlement: employeeBalance.manualAnnualEntitlement,
        }]
      : [],
    applications: [],
    summary: { pendingApplications: 0, pendingApprovals: 0 },
  } as unknown as LeavePayload;

  const validation = validateLeaveAction('apply', 'Employee', validationPayload, {
    employeeId: employee.employeeId,
    employeeCode: employee.employeeCode,
    employeeCategory: employee.employeeCategory || employee.employmentType,
    employmentType: employee.employmentType,
    staffCategory: employee.staffCategory,
    payrollGroup: employee.payrollGroup,
    salaryGrade: employee.salaryGrade,
    jobGrade: employee.jobGrade,
    employmentStatus: employee.status,
    gender: employee.gender,
    leaveType,
    days: regularized.days,
    startDate,
    endDate,
    confirmed: isConfirmedPermanent(employee) || hrSetAnnualLeaveRemovesConfirmationLock(employeeBalance?.manualAnnualEntitlement),
    usesCarryForward: /carry forward/i.test(leaveType),
    overlaps: false,
    blockedPeriod: false,
    availableBalance,
  });
  if (!validation.ok) return { ok: false as const, status: validation.status, message: validation.message };
  return {
    ok: true as const,
    days: regularized.days,
    selectedDates: regularized.selectedDates,
    excludedHolidays: dayCalc.holidayDatesInPeriod,
  };
  } catch (error) {
    return {
      ok: false as const,
      status: 500,
      message: error instanceof Error ? error.message : 'Unable to validate leave application.',
    };
  }
};

export const applyLeaveBalanceImpact = async (input: {
  employee: DleEmployeeDirectoryRow;
  leaveType?: string;
  days: number;
  mode: 'reserve-pending' | 'release-pending' | 'confirm-used';
  required?: boolean;
}) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) {
    if (input.required) throw new Error('Leave balance could not be updated because HRIS database is unavailable.');
    return;
  }
  const lookupKeys = [...new Set([
    ...buildEssEmployeeLookupKeys(input.employee),
    compact(input.employee.employeeCode),
    compact(input.employee.employeeId),
  ].map((key) => compact(key)).filter(Boolean))];
  const leaveType = normalizeLeaveTypeName(clean(input.leaveType) || 'Annual Leave');
  const days = round2(Math.max(0, Number(input.days || 0)));
  if (!lookupKeys.length || !leaveType || days <= 0) return;

  const resolveRequest = pool.request();
  lookupKeys.forEach((key, index) => resolveRequest.input(`EmployeeKey${index}`, sql.NVarChar(80), key));
  resolveRequest.input('LeaveType', sql.NVarChar(120), leaveType);
  const keySql = lookupKeys.map((_, index) => `@EmployeeKey${index}`).join(', ');
  const existing = await resolveRequest.query(`
SELECT TOP 1 [EmployeeId]
FROM [hris].[LeaveBalances]
WHERE [EmployeeId] IN (${keySql}) AND [LeaveType]=@LeaveType
ORDER BY [UpdatedAt] DESC;`);
  const employeeId = compact((existing.recordset[0] as { EmployeeId?: string } | undefined)?.EmployeeId)
    || compact(input.employee.employeeCode || input.employee.employeeId);
  if (!employeeId) {
    if (input.required) throw new Error('Leave balance could not be updated because employee leave record was not found.');
    return;
  }
  const entitlement = leaveType === 'Annual Leave' ? annualLeaveEntitlementForEmployee(input.employee) : days;

  if (input.mode === 'reserve-pending') {
    // Pending reservation must not reduce CurrentBalance; only Approved leave confirms usage.
    await pool.request()
      .input('EmployeeId', sql.NVarChar(80), employeeId)
      .input('LeaveType', sql.NVarChar(120), leaveType)
      .input('FullName', sql.NVarChar(220), input.employee.fullName)
      .input('Department', sql.NVarChar(180), input.employee.department || 'Unassigned')
      .input('Days', sql.Decimal(9, 2), days)
      .input('Entitlement', sql.Decimal(9, 2), round2(entitlement))
      .input('SourceSystem', sql.NVarChar(80), HRIS_LEAVE_SOURCE)
      .query(`
MERGE [hris].[LeaveBalances] AS target
USING (SELECT @EmployeeId AS [EmployeeId], @LeaveType AS [LeaveType]) AS source
ON target.[EmployeeId] = source.[EmployeeId] AND target.[LeaveType] = source.[LeaveType]
WHEN MATCHED THEN UPDATE SET
  [PendingBalance] = ISNULL(target.[PendingBalance], 0) + @Days,
  [SourceSystem] = CASE WHEN ISNULL(target.[PendingBalance], 0) + @Days > 0 THEN @SourceSystem ELSE target.[SourceSystem] END,
  [UpdatedAt] = SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT
  ([EmployeeId],[LeaveType],[FullName],[Department],[CurrentBalance],[AccruedBalance],[UsedBalance],[PendingBalance],[ForfeitedBalance],[CarryForwardBalance],[LiabilityValue],[StatusName],[ExceptionsJson],[SourceSystem])
VALUES
  (@EmployeeId,@LeaveType,@FullName,@Department,@Entitlement,@Entitlement,0,@Days,0,0,0,N'Healthy',N'[]',@SourceSystem);`);
    return;
  }

  if (input.mode === 'release-pending') {
    await pool.request()
      .input('EmployeeId', sql.NVarChar(80), employeeId)
      .input('LeaveType', sql.NVarChar(120), leaveType)
      .input('Days', sql.Decimal(9, 2), days)
      .query(`
UPDATE [hris].[LeaveBalances]
SET [PendingBalance] = CASE WHEN ISNULL([PendingBalance],0) - @Days < 0 THEN 0 ELSE ISNULL([PendingBalance],0) - @Days END,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [EmployeeId]=@EmployeeId AND [LeaveType]=@LeaveType;`);
    return;
  }

  await pool.request()
    .input('EmployeeId', sql.NVarChar(80), employeeId)
    .input('LeaveType', sql.NVarChar(120), leaveType)
    .input('Days', sql.Decimal(9, 2), days)
    .query(`
UPDATE [hris].[LeaveBalances]
SET [PendingBalance] = CASE WHEN ISNULL([PendingBalance],0) - @Days < 0 THEN 0 ELSE ISNULL([PendingBalance],0) - @Days END,
    [UsedBalance] = ISNULL([UsedBalance],0) + @Days,
    [CurrentBalance] = CASE WHEN ISNULL([CurrentBalance],0) - @Days < 0 THEN 0 ELSE ISNULL([CurrentBalance],0) - @Days END,
    [UpdatedAt] = SYSUTCDATETIME()
  WHERE [EmployeeId]=@EmployeeId AND [LeaveType]=@LeaveType;`);
};

/** HR Manager records leave already taken without an application and deducts the balance immediately. */
export const deductUnappliedLeave = async (input: {
  employeeCode: string;
  leaveType?: string;
  startDate: string;
  endDate: string;
  reason: string;
  actor: string;
}) => {
  const reason = compact(input.reason);
  if (reason.length < 5) throw new Error('Enter a reason for this deduction.');
  const code = compact(input.employeeCode);
  if (!code) throw new Error('Select the employee whose leave is being deducted.');
  const startDate = normalizeLeaveIsoDate(input.startDate);
  const endDate = normalizeLeaveIsoDate(input.endDate);
  if (!startDate || !endDate || endDate < startDate) {
    throw new Error('Enter a start date and an end date. The end date cannot be before the start date.');
  }
  const leaveType = normalizeLeaveTypeName(compact(input.leaveType) || 'Annual Leave');
  if (/casual leave|unpaid leave/i.test(leaveType)) throw new Error(`${leaveType} cannot be deducted this way.`);

  const { employees } = await readPayrollEmployees();
  const needle = code.toLowerCase();
  const employee = employees.find((item) =>
    compact(item.employeeCode).toLowerCase() === needle || compact(item.employeeId).toLowerCase() === needle);
  if (!employee) throw new Error('Employee was not found in the directory.');

  const calendar = await readLeaveCalendarConfig();
  const counted = calculateLeaveDays({ startDate, endDate, holidays: calendar.holidays });
  if (counted.days <= 0) {
    throw new Error('No chargeable leave days remain after excluding weekends and public holidays.');
  }

  const balance = await readEmployeeLeaveBalanceForValidation(employee, leaveType);
  const available = round2(balance?.currentBalance ?? 0);
  if (counted.days > available) {
    throw new Error(`Only ${available} day(s) remain on ${leaveType}. This period is ${counted.days} working day(s).`);
  }

  const pool = await getDleEnterpriseDbPool();
  if (!pool) throw new Error('Leave balance could not be updated because HRIS database is unavailable.');
  const keys = [...employeeLeaveLookupKeys(employee)];
  const employeeKey = compact(employee.employeeCode || employee.employeeId);
  const overlap = pool.request();
  keys.forEach((key, index) => overlap.input(`Key${index}`, sql.NVarChar(80), key));
  overlap.input('Start', sql.Date, startDate).input('End', sql.Date, endDate);
  const keySql = keys.map((_, index) => `@Key${index}`).join(', ');
  const clash = await overlap.query(`
SELECT TOP 1 [Id], [LeaveType], CONVERT(varchar(10), [StartDate], 23) AS [StartDate], CONVERT(varchar(10), [EndDate], 23) AS [EndDate], [StatusName]
FROM [hris].[LeaveApplications]
WHERE [EmployeeId] IN (${keySql})
  AND [StatusName] IN (N'Approved', N'Completed', N'Submitted', N'Under Review', N'Line Manager Review', N'HR Review')
  AND [StartDate] <= @End AND [EndDate] >= @Start`);
  const clashRow = clash.recordset?.[0] as { Id?: string; LeaveType?: string; StartDate?: string; EndDate?: string; StatusName?: string } | undefined;
  if (clashRow) {
    throw new Error(`This employee already has ${compact(clashRow.StatusName)} ${compact(clashRow.LeaveType)} from ${compact(clashRow.StartDate)} to ${compact(clashRow.EndDate)} (${compact(clashRow.Id)}).`);
  }

  const id = `LV-HR-${Date.now()}`;
  const before = available;
  const after = round2(before - counted.days);
  const now = new Date().toISOString();
  const actor = compact(input.actor) || 'HR Manager';
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    await new sql.Request(transaction)
      .input('Id', sql.NVarChar(120), id)
      .input('SourceSystem', sql.NVarChar(80), 'HR Direct Deduction')
      .input('EmployeeId', sql.NVarChar(80), employeeKey)
      .input('FullName', sql.NVarChar(220), employee.fullName)
      .input('Department', sql.NVarChar(180), employee.department || 'Unassigned')
      .input('ManagerName', sql.NVarChar(180), employee.managerName || 'Unassigned')
      .input('Location', sql.NVarChar(180), employee.location || employee.workLocation || 'Unassigned')
      .input('EmployeeCategory', sql.NVarChar(120), employee.employeeCategory || employee.employmentType || 'Unassigned')
      .input('LeaveType', sql.NVarChar(120), leaveType)
      .input('StartDate', sql.Date, startDate)
      .input('EndDate', sql.Date, endDate)
      .input('Days', sql.Decimal(9, 2), counted.days)
      .input('AvailableBalance', sql.Decimal(9, 2), after)
      .input('ExceptionsJson', sql.NVarChar(sql.MAX), encodeLeaveExceptionsPayload({
        messages: [`Deducted by ${actor} without an employee application. ${reason}`],
        selectedDates: counted.selectedDates,
        excludedHolidays: counted.holidayDatesInPeriod,
      }))
      .input('WorkflowJson', sql.NVarChar(sql.MAX), JSON.stringify([{
        stage: 'HR Manager',
        owner: actor,
        status: 'Completed',
        actedAt: now,
        comment: reason,
      }]))
      .input('CommentsJson', sql.NVarChar(sql.MAX), JSON.stringify([{ at: now, actor, comment: reason }]))
      .query(`
INSERT INTO [hris].[LeaveApplications]
  ([Id],[SourceSystem],[EmployeeId],[FullName],[Department],[ManagerName],[Location],[EmployeeCategory],[LeaveType],[StartDate],[EndDate],
   [Days],[StatusName],[WorkflowStage],[ApprovalStatus],[PolicyComplianceStatus],[BalanceImpact],[AvailableBalance],[ActingOfficer],[SupportingDocuments],[ExceptionsJson],[WorkflowJson],[CommentsJson])
VALUES
  (@Id,@SourceSystem,@EmployeeId,@FullName,@Department,@ManagerName,@Location,@EmployeeCategory,@LeaveType,@StartDate,@EndDate,
   @Days,N'Approved',N'Approved',N'Approved',N'Compliant',@Days,@AvailableBalance,N'Not required',0,@ExceptionsJson,@WorkflowJson,@CommentsJson)`);

    const updated = await new sql.Request(transaction)
      .input('EmployeeId', sql.NVarChar(80), balance?.employeeId || employeeKey)
      .input('LeaveType', sql.NVarChar(120), leaveType)
      .input('Days', sql.Decimal(9, 2), counted.days)
      .query(`
UPDATE [hris].[LeaveBalances]
SET [UsedBalance] = ISNULL([UsedBalance], 0) + @Days,
    [CurrentBalance] = ISNULL([CurrentBalance], 0) - @Days,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [EmployeeId]=@EmployeeId AND [LeaveType]=@LeaveType
  AND ISNULL([CurrentBalance], 0) - ISNULL([PendingBalance], 0) >= @Days`);
    if (!updated.rowsAffected?.[0]) {
      throw new Error('The remaining balance changed before this deduction was saved. Refresh and try again.');
    }
    await transaction.commit();
  } catch (error) {
    await transaction.rollback().catch(() => undefined);
    throw error;
  }

  await syncApprovedLeaveToCCodeTimesheet({
    request: { id, employeeId: employeeKey, leaveType, startDate, endDate },
    requester: employee,
    mode: 'apply',
  });

  return {
    id,
    employeeCode: employeeKey,
    fullName: employee.fullName,
    leaveType,
    startDate,
    endDate,
    days: counted.days,
    balanceBefore: before,
    balanceAfter: after,
    reason,
  };
};

const ESS_PENDING_LEAVE_STATUSES = new Set(['Submitted', 'Draft', 'Line Manager Review', 'HR Review']);

export const adjustLeavePolicyCardsForEssPending = (
  policyCards: Array<Record<string, string | number>>,
  requests: EssLeaveRequest[],
) => {
  const pendingByType = new Map<string, number>();
  for (const request of requests) {
    if (!/leave/i.test(request.category)) continue;
    if (!ESS_PENDING_LEAVE_STATUSES.has(request.status)) continue;
    const leaveType = normalizeLeaveTypeName(request.leaveType || 'Annual Leave');
    pendingByType.set(leaveType, round2((pendingByType.get(leaveType) || 0) + Number(request.days || 0)));
  }
  return policyCards.map((card) => {
    const leaveType = normalizeLeaveTypeName(String(card.type || ''));
    if (!leaveType) return card;
    const pendingFromEss = pendingByType.get(leaveType) || 0;
    const currentPending = Number(card.pending || 0);
    const currentBalance = Number(card.balance ?? card.entitlement ?? 0);
    if (pendingFromEss <= currentPending) return card;
    const extraPending = round2(pendingFromEss - currentPending);
    return {
      ...card,
      pending: round2(currentPending + extraPending),
      // Keep available balance unchanged for unapproved leave; pending is informational only here.
      balance: currentBalance,
    };
  });
};

export const upsertEssLeaveRequestToDb = async (item: EssLeaveRequest, employees: DleEmployeeDirectoryRow[]) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) return;
  const employeeById = new Map(employees.flatMap((employee) => [
    [employee.employeeId, employee],
    [employee.employeeCode, employee],
  ].filter(([key]) => Boolean(key)) as Array<[string, DleEmployeeDirectoryRow]>));
  const employee = employeeById.get(item.employeeId) || resolveEmployeeReference(employees, item.employeeId);
  const employeeKey = compact(employee?.employeeCode || employee?.employeeId || item.employeeId);
  const rawStatus = item.status;
  const normalizedStatus = normalizeLeaveStatus(rawStatus);
  const status = (() => {
    if (rawStatus === 'Line Manager Review' || rawStatus === 'HR Review') return rawStatus;
    if (['Submitted', 'Under Review'].includes(normalizedStatus)
      && workingDaysSince(item.updatedAt || item.submittedAt || new Date().toISOString()) > workflowDeadlineDays) {
      return 'Terminated';
    }
    return normalizedStatus;
  })();
  const leaveType = clean(item.leaveType) || 'Annual Leave';
  const startDate = normalizeLeaveDate(item.startDate);
  const endDate = normalizeLeaveDate(item.endDate);
  if (!startDate || !endDate) {
    throw new Error(`Leave request ${item.id} has invalid dates (${String(item.startDate || '')} to ${String(item.endDate || '')}).`);
  }
  const days = Number(item.days || 0);
  const hrSetAnnualLeave = await readHrSetAnnualLeaveKeys(pool);
  const hrSetThisEmployee = [employee?.employeeId, employee?.employeeCode, employeeKey, item.employeeId]
    .some((value) => hrSetAnnualLeave.has(String(value || '').trim().toUpperCase()));
  const exceptionMessages = [
    ...(days <= 0 ? ['Leave request has no calculated duration'] : []),
    ...(!employee ? ['Employee record not found in HRIS employee master'] : []),
    ...(leaveType === 'Annual Leave' && employee && !isFourteenDayPaidLeaveEmployee(employee) && !isConfirmedPermanent(employee) && !hrSetThisEmployee ? ['Annual Leave locked pending confirmation of appointment'] : []),
  ];
  const blocked = exceptionMessages.some((entry) => entry.includes('not found') || entry.includes('locked'));
  let selectedDates = item.selectedDates || [];
  let excludedHolidays = item.excludedHolidays || [];
  if (!selectedDates.length) {
    try {
      const existingSelection = await pool.request()
        .input('ExistingId', sql.NVarChar(120), item.id)
        .query(`SELECT [ExceptionsJson] FROM [hris].[LeaveApplications] WHERE [Id]=@ExistingId`);
      const stored = decodeLeaveExceptionsPayload(existingSelection.recordset?.[0]?.ExceptionsJson);
      if (stored.selectedDates.length) {
        selectedDates = stored.selectedDates;
        if (!excludedHolidays.length) excludedHolidays = stored.excludedHolidays;
      }
    } catch {
      // A missing selection must not block the status update.
    }
  }
  const requester = employee || resolveEmployeeReference(employees, item.employeeId);
  const resolvedManager = requester ? resolveLineManagerForEmployee(requester, employees) : null;
  const managerName = compact(item.lineManagerName)
    || (resolvedManager ? `${compact(resolvedManager.employee.employeeCode || resolvedManager.employee.employeeId)} - ${resolvedManager.label}` : '')
    || compact(employee?.managerName)
    || compact(employee?.departmentHead)
    || 'Unassigned';
  await pool.request()
    .input('Id', sql.NVarChar(120), item.id)
    .input('SourceSystem', sql.NVarChar(80), 'ESS Leave Request')
    .input('EmployeeId', sql.NVarChar(80), employeeKey)
    .input('FullName', sql.NVarChar(220), employee?.fullName || item.employeeId)
    .input('Department', sql.NVarChar(180), employee?.department || 'Unassigned')
    .input('ManagerName', sql.NVarChar(180), managerName)
    .input('Location', sql.NVarChar(180), employee?.location || employee?.workLocation || 'Unassigned')
    .input('EmployeeCategory', sql.NVarChar(120), employee?.employeeCategory || employee?.employmentType || 'Unassigned')
    .input('LeaveType', sql.NVarChar(120), leaveType)
    .input('StartDate', sql.Date, startDate)
    .input('EndDate', sql.Date, endDate)
    .input('Days', sql.Decimal(9, 2), round2(days))
    .input('StatusName', sql.NVarChar(40), status)
    .input('WorkflowStage', sql.NVarChar(40), workflowStageForEssStatus(rawStatus, normalizedStatus))
    .input('ApprovalStatus', sql.NVarChar(60), approvalStatusForEss(normalizedStatus, rawStatus))
    .input('PolicyComplianceStatus', sql.NVarChar(40), blocked ? 'Blocked' : exceptionMessages.length ? 'Attention Required' : 'Compliant')
    .input('BalanceImpact', sql.Decimal(9, 2), leaveType === 'Unpaid Leave' ? 0 : round2(days))
    .input('AvailableBalance', sql.Decimal(9, 2), 0)
    .input('ActingOfficer', sql.NVarChar(180), clean(item.relieverName) || clean(item.relieverEmployeeId) || 'Not configured')
    .input('SupportingDocuments', sql.Int, Number(item.attachmentNames?.length || 0))
    .input('ExceptionsJson', sql.NVarChar(sql.MAX), encodeLeaveExceptionsPayload({
      messages: exceptionMessages,
      selectedDates,
      excludedHolidays,
    }))
    .input('WorkflowJson', sql.NVarChar(sql.MAX), JSON.stringify(item.workflow || []))
    .input('CommentsJson', sql.NVarChar(sql.MAX), JSON.stringify(item.comments || []))
    .query(`
MERGE [hris].[LeaveApplications] AS target
USING (SELECT @Id AS [Id]) AS source
ON target.[Id] = source.[Id]
WHEN MATCHED AND target.[StatusName] NOT IN (N'Cancelled', N'Rejected', N'Terminated', N'Completed', N'Withdrawn') THEN UPDATE SET
  [SourceSystem]=@SourceSystem,[EmployeeId]=@EmployeeId,[FullName]=@FullName,[Department]=@Department,[ManagerName]=@ManagerName,
  [Location]=@Location,[EmployeeCategory]=@EmployeeCategory,[LeaveType]=@LeaveType,[StartDate]=@StartDate,[EndDate]=@EndDate,
  [Days]=@Days,[StatusName]=@StatusName,[WorkflowStage]=@WorkflowStage,[ApprovalStatus]=@ApprovalStatus,
  [PolicyComplianceStatus]=@PolicyComplianceStatus,[BalanceImpact]=@BalanceImpact,[ActingOfficer]=@ActingOfficer,
  [SupportingDocuments]=@SupportingDocuments,[ExceptionsJson]=@ExceptionsJson,[WorkflowJson]=@WorkflowJson,[CommentsJson]=@CommentsJson,[UpdatedAt]=SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT
  ([Id],[SourceSystem],[EmployeeId],[FullName],[Department],[ManagerName],[Location],[EmployeeCategory],[LeaveType],[StartDate],[EndDate],
   [Days],[StatusName],[WorkflowStage],[ApprovalStatus],[PolicyComplianceStatus],[BalanceImpact],[AvailableBalance],[ActingOfficer],[SupportingDocuments],[ExceptionsJson],[WorkflowJson],[CommentsJson])
VALUES
  (@Id,@SourceSystem,@EmployeeId,@FullName,@Department,@ManagerName,@Location,@EmployeeCategory,@LeaveType,@StartDate,@EndDate,
   @Days,@StatusName,@WorkflowStage,@ApprovalStatus,@PolicyComplianceStatus,@BalanceImpact,@AvailableBalance,@ActingOfficer,@SupportingDocuments,@ExceptionsJson,@WorkflowJson,@CommentsJson);`);
};

export const cancelEssLeaveRequest = async (input: {
  requestId: string;
  actorName: string;
  reason?: string;
  employee?: DleEmployeeDirectoryRow;
  baseUrl?: string | null;
}) => {
  const requests = await readAllEssRequests();
  const found = requests.find((item) => item.id === input.requestId && /leave/i.test(item.category));
  const previousStatus = found?.status;
  if (!found) {
    const pool = await getDleEnterpriseDbPool();
    if (!pool) throw new Error('Leave request not found.');
    const existing = await pool.request()
      .input('Id', sql.NVarChar(120), input.requestId)
      .query(`SELECT TOP 1 [Id],[EmployeeId] FROM [hris].[LeaveApplications] WHERE [Id]=@Id;`);
    if (!existing.recordset[0]) throw new Error('Leave request not found.');
    if (input.employee) {
      const employeeId = String(existing.recordset[0].EmployeeId || '');
      if (!employeeRequestMatches(input.employee, employeeId)) {
        throw new Error('You can only withdraw your own leave request.');
      }
    }
  } else if (input.employee && !employeeRequestMatches(input.employee, found.employeeId)) {
    throw new Error('You can only withdraw your own leave request.');
  }

  const now = new Date().toISOString();
  if (found) {
    await writeAllEssRequests(requests.map((item) => item.id === input.requestId
      ? {
          ...item,
          status: 'Rejected',
          updatedAt: now,
          comments: [
            ...(item.comments || []),
            {
              at: now,
              actor: input.actorName,
              comment: input.reason || 'Leave request withdrawn to allow re-application.',
            },
          ],
        }
      : item));
    invalidateEssPortalCache();
    const { employees } = await readPayrollEmployees();
    const requester = input.employee || resolveEmployeeReference(employees, found.employeeId);
    if (requester) {
      try {
        await applyLeaveBalanceImpact({
          employee: requester,
          leaveType: found.leaveType,
          days: Number(found.days || 0),
          mode: 'release-pending',
        });
      } catch (error) {
        console.error('[leave-workflow] failed to release pending leave balance on cancel', error);
      }
      if (previousStatus && ['Line Manager Review', 'HR Review'].includes(previousStatus)) {
        try {
          await notifyLeaveWithdrawn({
            request: found,
            requester,
            actorName: input.actorName,
            reason: input.reason,
            baseUrl: input.baseUrl,
            previousStatus,
          });
        } catch (error) {
          console.error('[leave-workflow] failed to notify approver after leave withdrawal', error);
        }
      }
    }
  }

  const pool = await getDleEnterpriseDbPool();
  if (pool) {
    await pool.request()
      .input('Id', sql.NVarChar(120), input.requestId)
      .query(`
UPDATE [hris].[LeaveApplications]
SET [StatusName]=N'Cancelled',
    [WorkflowStage]=N'Closed',
    [ApprovalStatus]=N'Cancelled',
    [UpdatedAt]=SYSUTCDATETIME()
WHERE [Id]=@Id;`);
    if (input.employee) {
      await reconcileLeavePendingBalance(input.employee, found?.leaveType).catch((error) => {
        console.error('[leave-workflow] failed to reconcile pending leave on cancel', error);
      });
    }
  }
  invalidateEssPortalCache();
  return { requestId: input.requestId, status: 'Cancelled' as const };
};

export const syncEssLeaveRequestById = async (requestId: string, fallback?: EssLeaveRequest) => {
  const item = (await readAllEssRequests()).find((request) => request.id === requestId) || fallback;
  if (!item) return;
  await persistEssLeaveRequest(item);
};

export const saveLeaveAttachment = async (requestId: string, fileName: string, bytes: Buffer) => {
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  const directory = path.join(LEAVE_ATTACHMENTS_ROOT, requestId);
  await mkdir(directory, { recursive: true });
  const target = path.join(directory, safeName);
  await writeFile(target, bytes);
  return safeName;
};

export const listLeaveAttachments = async (requestId: string) => {
  try {
    const directory = path.join(LEAVE_ATTACHMENTS_ROOT, requestId);
    const { readdir } = await import('node:fs/promises');
    return await readdir(directory);
  } catch {
    return [];
  }
};

export const transitionEssLeaveRequest = async (input: {
  requestId: string;
  action: 'approve' | 'reject';
  actorName: string;
  actor: DleEmployeeDirectoryRow;
  roles?: string[];
  isGlobalAdmin?: boolean;
  comment?: string;
  baseUrl?: string | null;
  emailAction?: boolean;
  approverKind?: LeaveApproverKind;
}) => {
  const requests = await expireStaleLeaveRequests(await loadWorkflowLeaveRequests());
  const found = requests.find((item) => item.id === input.requestId && /leave/i.test(item.category));
  if (!found) throw new Error('Leave request not found.');
  if (['Approved', 'Rejected', 'Terminated', 'Closed'].includes(found.status)) {
    throw new Error(`Leave request is already ${found.status}.`);
  }

  const { employees } = await readPayrollEmployees();
  const requester = employees.find((employee) => employeeRequestMatches(employee, found.employeeId));
  if (!requester) throw new Error('Requester employee record not found.');

  const approverKind = input.emailAction
    ? input.approverKind || null
    : resolveLeaveApproverKind({
      actor: input.actor,
      requester,
      request: found,
      roles: input.roles,
      isGlobalAdmin: input.isGlobalAdmin,
      employees,
    });
  if (!approverKind) throw new Error('You are not authorized to action this leave request.');
  if (input.action === 'approve' && approverKind === 'line-manager' && found.status !== 'Line Manager Review') {
    throw new Error('This request is not awaiting line manager approval.');
  }
  if (input.action === 'approve' && approverKind === 'hr' && found.status !== 'HR Review') {
    throw new Error('This request is not awaiting HR approval.');
  }

  const now = new Date().toISOString();
  const approved = input.action === 'approve';
  const nextStatus: EssLeaveRequestStatus = !approved
    ? 'Rejected'
    : found.status === 'Line Manager Review'
      ? 'HR Review'
      : 'Approved';
  const hrOwnerName = nextStatus === 'HR Review' || nextStatus === 'Approved'
    ? compact((await resolveHrRecipients(employees))[0]?.fullName)
      || compact(findNamedHrManager(employees)?.fullName)
      || ''
    : '';

  const nextRequests = requests.map((item) =>
    item.id === input.requestId
      ? {
          ...item,
          status: nextStatus,
          updatedAt: now,
          workflow: leaveWorkflowFor(
            requester,
            item.relieverName || 'Selected reliever',
            nextStatus,
            now,
            item.lineManagerName || managerOwnerFor(requester),
            hrOwnerName || undefined,
          ),
          comments: [
            ...(item.comments || []),
            {
              at: now,
              actor: input.actorName,
              comment: !approved
                ? input.comment || 'Leave request rejected.'
                : nextStatus === 'HR Review'
                  ? `Line manager / supervisor approval completed. Routed to ${hrOwnerName || 'HR Manager / Head'}.`
                  : 'HR Manager / Head final approval completed.',
            },
          ],
        }
      : item,
  );
  await writeAllEssRequests(nextRequests);
  invalidateEssPortalCache();

  const updated = nextRequests.find((item) => item.id === input.requestId)!;
  try {
    await upsertEssLeaveRequestToDb(updated, employees);
  } catch (error) {
    console.error('[leave-workflow] failed to sync approved leave request to database', error);
  }
  try {
    if (!approved) {
      await applyLeaveBalanceImpact({
        employee: requester,
        leaveType: found.leaveType,
        days: Number(found.days || 0),
        mode: 'release-pending',
      });
    } else if (nextStatus === 'Approved') {
      await applyLeaveBalanceImpact({
        employee: requester,
        leaveType: found.leaveType,
        days: Number(found.days || 0),
        mode: 'confirm-used',
      });
    }
  } catch (error) {
    console.error('[leave-workflow] failed to update leave balance after approval action', error);
  }
  if (approved && nextStatus === 'Approved') {
    void syncApprovedLeaveToCCodeTimesheet({ request: found, requester, mode: 'apply' });
  } else if (!approved) {
    void syncApprovedLeaveToCCodeTimesheet({ request: found, requester, mode: 'remove' });
  }
  await auditLeaveAction({
    user: input.actorName,
    role: (approverKind === 'hr' ? 'HR Manager' : 'Supervisor') as LeaveRole,
    action: approved ? 'approve' : 'reject',
    record: input.requestId,
    oldValue: found.status,
    newValue: nextStatus,
    comments: input.comment || undefined,
    reason: input.comment || undefined,
  }).catch(() => undefined);

  let allowanceMessage: string | undefined;
  if (approved && nextStatus === 'Approved'
    && found.leaveType === 'Annual Leave'
    && Number(found.days || 0) >= dormantLongPolicy.allowanceMinimumAnnualDays
    && found.startDate) {
    try {
      const applications = await readLeaveApplicationsForReconciliation({ syncEss: false });
      const result = await postLeaveAllowanceOnAnnualLeaveApproval({
        employee: requester,
        applications,
        leaveType: found.leaveType,
        days: Number(found.days || 0),
        startDate: normalizeLeaveDate(found.startDate),
        period: normalizeLeaveDate(found.startDate).slice(0, 7),
        requestId: found.id,
        source: 'ESS Leave Approval',
        actor: input.actorName,
      });
      if (result.posted) allowanceMessage = result.message;
    } catch (error) {
      console.error('[leave-workflow] leave allowance posting failed after approval', error);
    }
  }

  const result = { request: updated, allowanceMessage };
  try {
    await runLeaveApprovalFollowUp({
      approved,
      nextStatus,
      updated,
      requester,
      actorName: input.actorName,
      reason: input.comment,
      baseUrl: input.baseUrl,
    });
  } catch (error) {
    console.error('[leave-workflow] post-approval follow-up failed', error);
  }

  return result;
};

const runLeaveApprovalFollowUp = async (input: {
  approved: boolean;
  nextStatus: EssLeaveRequestStatus;
  updated: EssLeaveRequest;
  requester: DleEmployeeDirectoryRow;
  actorName: string;
  reason?: string;
  baseUrl?: string | null;
}) => {
  if (!input.approved) {
    await notifyLeaveRejected({
      request: input.updated,
      requester: input.requester,
      actorName: input.actorName,
      reason: input.reason,
      baseUrl: input.baseUrl,
    });
    return;
  }
  if (input.nextStatus === 'HR Review') {
    await notifyLeaveAwaitingHrApproval({
      request: input.updated,
      requester: input.requester,
      actorName: input.actorName,
      baseUrl: input.baseUrl,
    });
    return;
  }
  if (input.nextStatus === 'Approved') {
    await notifyLeaveFinalApproval({
      request: input.updated,
      requester: input.requester,
      actorName: input.actorName,
      baseUrl: input.baseUrl,
    });
  }
};

const syncApprovedLeaveToCCodeTimesheet = async (input: {
  request: Pick<EssLeaveRequest, 'id' | 'employeeId' | 'leaveType' | 'startDate' | 'endDate'>;
  requester?: DleEmployeeDirectoryRow | null;
  mode: 'apply' | 'remove';
}) => {
  const startDate = compact(input.request.startDate);
  const endDate = compact(input.request.endDate);
  if (!startDate || !endDate) return;
  try {
    await syncCCodeLeaveToTimesheet({
      employeeId: input.request.employeeId,
      employeeCode: input.requester?.employeeCode || input.request.employeeId,
      employeeName: input.requester?.fullName || null,
      leaveType: input.request.leaveType,
      startDate,
      endDate,
      requestId: input.request.id,
      mode: input.mode,
    });
  } catch (error) {
    console.error('[leave-workflow] failed to sync leave to C-code timesheet', error);
  }
};

const mapHrisActionToEssStatus = (action: LeaveActionId, currentRaw?: string): EssLeaveRequestStatus | null => {
  if (['approve', 'bulk-approve'].includes(action)) {
    if (currentRaw === 'Line Manager Review') return 'HR Review';
    return 'Approved';
  }
  if (['reject', 'bulk-reject'].includes(action)) return 'Rejected';
  if (action === 'cancel') return 'Rejected';
  if (action === 'withdraw') return 'Rejected';
  if (action === 'recall') return 'Submitted';
  return null;
};

export const applyHrisLeaveWorkflowAction = async (input: {
  action: LeaveActionId;
  applicationId: string;
  actor: string;
  role: LeaveRole;
  reason?: string;
}) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) throw new Error('DLE_Enterprise database is not available.');

  const requests = await readAllEssRequests();
  const essRequest = requests.find((item) => item.id === input.applicationId);
  const currentRaw = essRequest?.status;
  const nextEssStatus = mapHrisActionToEssStatus(input.action, currentRaw);

  const statusMap: Record<string, LeaveStatus> = {
    Approved: 'Approved',
    'HR Review': 'Under Review',
    'Line Manager Review': 'Under Review',
    Rejected: 'Rejected',
    Submitted: 'Submitted',
    Terminated: 'Terminated',
    Cancelled: 'Cancelled',
    Withdrawn: 'Withdrawn',
  };

  const hrisStatus: LeaveStatus = nextEssStatus
    ? statusMap[nextEssStatus] || normalizeLeaveStatus(nextEssStatus)
    : input.action === 'approve' || input.action === 'bulk-approve'
      ? 'Approved'
      : input.action === 'reject' || input.action === 'bulk-reject'
        ? 'Rejected'
        : 'Under Review';

  await pool.request()
    .input('Id', sql.NVarChar(120), input.applicationId)
    .input('StatusName', sql.NVarChar(40), hrisStatus)
    .input('WorkflowStage', sql.NVarChar(40), nextEssStatus ? workflowStageForEssStatus(nextEssStatus, hrisStatus) : 'HR')
    .input('ApprovalStatus', sql.NVarChar(60), nextEssStatus ? approvalStatusForEss(hrisStatus, nextEssStatus) : approvalStatusForEss(hrisStatus, hrisStatus))
    .query(`
UPDATE [hris].[LeaveApplications]
SET [StatusName]=@StatusName,[WorkflowStage]=@WorkflowStage,[ApprovalStatus]=@ApprovalStatus,[UpdatedAt]=SYSUTCDATETIME()
WHERE [Id]=@Id;`);

  await auditLeaveAction({
    user: input.actor,
    role: input.role,
    action: input.action,
    record: input.applicationId,
    oldValue: currentRaw || null,
    newValue: nextEssStatus || hrisStatus,
    comments: input.reason || undefined,
    reason: input.reason || undefined,
  }).catch(() => undefined);

  const { employees } = await readPayrollEmployees();

  if (essRequest && nextEssStatus) {
    const now = new Date().toISOString();
    const requester = resolveEmployeeReference(employees, essRequest.employeeId);
    const hrOwnerName = nextEssStatus === 'HR Review' || nextEssStatus === 'Approved'
      ? compact((await resolveHrRecipients(employees))[0]?.fullName)
        || compact(findNamedHrManager(employees)?.fullName)
        || ''
      : '';
    const next = requests.map((item) => item.id === input.applicationId
      ? {
          ...item,
          status: nextEssStatus,
          updatedAt: now,
          workflow: requester
            ? leaveWorkflowFor(
              requester,
              item.relieverName || 'Selected reliever',
              nextEssStatus,
              now,
              item.lineManagerName || managerOwnerFor(requester),
              hrOwnerName || undefined,
            )
            : item.workflow,
          comments: [
            ...(item.comments || []),
            { at: now, actor: input.actor, comment: input.reason || `${input.action} recorded from HRIS Leave Management.` },
          ],
        }
      : item);
    await writeAllEssRequests(next);
    invalidateEssPortalCache();
  }

  const synced = (await readEssLeaveRequests()).find((item) => item.id === input.applicationId);
  if (synced) await upsertEssLeaveRequestToDb(synced, employees);

  const snapshot = await loadLeaveRequestSnapshot(input.applicationId, employees);
  if (snapshot?.requester) {
    await reconcileLeavePendingBalance(snapshot.requester, snapshot.request.leaveType).catch((error) => {
      console.error('[leave-workflow] failed to reconcile pending leave after HRIS action', error);
    });
  }
  if (snapshot) {
    const refreshedRequest = (await readAllEssRequests()).find((item) => item.id === input.applicationId) || snapshot.request;
    if (nextEssStatus === 'Approved') {
      void syncApprovedLeaveToCCodeTimesheet({
        request: refreshedRequest,
        requester: snapshot.requester,
        mode: 'apply',
      });
      await notifyLeaveFinalApproval({
        request: { ...refreshedRequest, status: 'Approved' },
        requester: snapshot.requester,
        actorName: input.actor,
      });
    } else if (nextEssStatus === 'Rejected') {
      void syncApprovedLeaveToCCodeTimesheet({
        request: refreshedRequest,
        requester: snapshot.requester,
        mode: 'remove',
      });
      await notifyLeaveRejected({
        request: { ...refreshedRequest, status: 'Rejected' },
        requester: snapshot.requester,
        actorName: input.actor,
        reason: input.reason,
      });
    } else if (nextEssStatus === 'HR Review') {
      await notifyLeaveAwaitingHrApproval({
        request: { ...refreshedRequest, status: 'HR Review' },
        requester: snapshot.requester,
        actorName: input.actor,
      });
    }
  }

  return { applicationId: input.applicationId, status: hrisStatus, essStatus: nextEssStatus };
};

export const processLeaveAccrualRun = async (actor: string) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) throw new Error('DLE_Enterprise database is not available.');
  const { employees } = await readPayrollEmployees();
  let updated = 0;
  for (const employee of employees) {
    const entitlement = employee.employeeCategory?.toLowerCase().includes('junior') ? 25 : 30;
    await pool.request()
      .input('EmployeeId', sql.NVarChar(80), employee.employeeId)
      .input('FullName', sql.NVarChar(220), employee.fullName)
      .input('Department', sql.NVarChar(180), employee.department || 'Unassigned')
      .input('LeaveType', sql.NVarChar(120), 'Annual Leave')
      .input('Accrued', sql.Decimal(9, 2), entitlement / 12)
      .query(`
MERGE [hris].[LeaveBalances] AS target
USING (SELECT @EmployeeId AS EmployeeId, @LeaveType AS LeaveType) AS source
ON target.EmployeeId = source.EmployeeId AND target.LeaveType = source.LeaveType
WHEN MATCHED THEN UPDATE SET
  [AccruedBalance] = ISNULL(target.[AccruedBalance],0) + @Accrued,
  [CurrentBalance] = ISNULL(target.[CurrentBalance],0) + @Accrued,
  [UpdatedAt] = SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT
  ([EmployeeId],[FullName],[Department],[LeaveType],[SourceSystem],[AccruedBalance],[UsedBalance],[PendingBalance],[CurrentBalance],[CarryForwardBalance],[ForfeitedBalance],[LiabilityValue],[StatusName])
VALUES
  (@EmployeeId,@FullName,@Department,@LeaveType,N'Accrual Engine',@Accrued,0,0,@Accrued,0,0,0,N'Healthy');`);
    updated += 1;
  }
  return { actor, updated, message: `Monthly accrual processed for ${updated} employees.` };
};

export const processLeaveCarryForwardRun = async (actor: string) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) throw new Error('DLE_Enterprise database is not available.');
  const cap = dormantLongPolicy.carryForwardCap;
  // Only cap/forfeit amounts already posted as Carry Forward.
  // Never copy CurrentBalance into CarryForwardBalance — that parked available
  // days under CF and left the Balance column at 0 in Leave Balance reports.
  const result = await pool.request()
    .input('Cap', sql.Decimal(9, 2), cap)
    .query(`
UPDATE [hris].[LeaveBalances]
SET [ForfeitedBalance] = ISNULL([ForfeitedBalance], 0)
      + CASE WHEN [CarryForwardBalance] > @Cap THEN [CarryForwardBalance] - @Cap ELSE 0 END,
    [CarryForwardBalance] = CASE WHEN [CarryForwardBalance] > @Cap THEN @Cap ELSE [CarryForwardBalance] END,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [LeaveType] = N'Annual Leave';`);
  return { actor, rows: result.rowsAffected?.[0] || 0, message: `Carry-forward capped at ${cap} days.` };
};

export const closeLeaveYearRun = async (actor: string) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) throw new Error('DLE_Enterprise database is not available.');
  const cap = dormantLongPolicy.carryForwardCap;
  // Year close: unused available days become next-year opening CF (max 7); excess is forfeited.
  // Accrued/Current temporarily equal opening CF until syncLeaveBalances grants new-year entitlement.
  await pool.request()
    .input('Cap', sql.Decimal(9, 2), cap)
    .query(`
UPDATE [hris].[LeaveBalances]
SET
  [ForfeitedBalance] = CASE
    WHEN [CurrentBalance] > @Cap THEN [CurrentBalance] - @Cap
    ELSE ISNULL([ForfeitedBalance], 0)
  END,
  [CarryForwardBalance] = CASE
    WHEN [CurrentBalance] > @Cap THEN @Cap
    WHEN [CurrentBalance] > 0 THEN [CurrentBalance]
    ELSE 0
  END,
  [UsedBalance] = 0,
  [PendingBalance] = 0,
  [AccruedBalance] = CASE
    WHEN [CurrentBalance] > @Cap THEN @Cap
    WHEN [CurrentBalance] > 0 THEN [CurrentBalance]
    ELSE 0
  END,
  [CurrentBalance] = CASE
    WHEN [CurrentBalance] > @Cap THEN @Cap
    WHEN [CurrentBalance] > 0 THEN [CurrentBalance]
    ELSE 0
  END,
  [UpdatedAt] = SYSUTCDATETIME()
WHERE [LeaveType] = N'Annual Leave';`);
  return { actor, message: 'Leave year closed. Carry-forward posted (max 7 days); unused excess forfeited.' };
};

export const notifyLeaveWorkflow = async (
  session: SessionPayload,
  input: {
    title: string;
    body: string;
    severity?: 'info' | 'success' | 'warning' | 'critical';
    recipientEmployeeCode?: string;
    recipient?: DleEmployeeDirectoryRow;
    recipientRoles?: string[];
    requestId: string;
    request?: EssLeaveRequest;
    requester?: DleEmployeeDirectoryRow;
    emailEvent?: 'submitted' | 'manager-approved' | 'approved' | 'rejected';
    sendEmail?: boolean;
    baseUrl?: string | null;
  },
  createNotification: typeof createEnterpriseNotification = createEnterpriseNotification,
) => {
  const recipientCode = input.recipient
    ? employeeNotificationCode(input.recipient)
    : input.recipientEmployeeCode;

  await createNotification(session, {
    kind: 'Approval',
    module: 'Leave Management',
    title: input.title,
    body: input.body,
    severity: input.severity || 'info',
    recipientEmployeeCode: recipientCode,
    recipientRoles: input.recipientRoles || [],
    href: `/workforce-portal?tab=leave`,
    channels: ['In-App', 'Email'],
    metadata: { requestId: input.requestId },
  });

  const shouldEmail = input.sendEmail ?? Boolean(input.recipient || input.emailEvent);
  if (!shouldEmail || !input.request || !input.requester) return;

  const emailRecipient = input.recipient || input.requester;
  const emailEvent = input.emailEvent
    || (input.title.toLowerCase().includes('reject') ? 'rejected'
      : input.title.toLowerCase().includes('approved') ? 'approved'
        : input.title.toLowerCase().includes('awaiting hr') ? 'manager-approved'
          : 'submitted');
  const emailStep = emailEvent === 'submitted' ? 'applicant-confirmation-email' : `applicant-${emailEvent}-email`;
  const actor = session.fullName || session.username;
  const recipientEmail = await resolveEmployeeMailbox(emailRecipient);
  const provider = resolveMailProvider() || 'not configured';

  if (!recipientEmail) {
    const reason = `No email address found for ${emailRecipient.fullName} (${employeeNotificationCode(emailRecipient)}).`;
    await recordWorkflowDelivery({
      requestId: input.requestId,
      module: 'leave',
      step: emailStep,
      channel: 'email',
      status: 'failed',
      actor,
      recipientCode: employeeNotificationCode(emailRecipient),
      provider,
      error: reason,
    }).catch(() => undefined);
    if (emailEvent === 'submitted') {
      throw new WorkflowDeliveryError({
        step: emailStep,
        channel: 'email',
        requestId: input.requestId,
        reason,
      });
    }
    return;
  }

  await runWorkflowDeliveryStep({
    requestId: input.requestId,
    module: 'leave',
    step: emailStep,
    channel: 'email',
    actor,
    recipientCode: employeeNotificationCode(emailRecipient),
    recipientEmail,
    provider,
    critical: emailEvent === 'submitted',
    task: async () => {
      const sent = await sendLeaveWorkflowEmail({
        event: emailEvent,
        request: input.request!,
        requester: input.requester!,
        recipient: emailRecipient,
        actorName: actor,
        extra: input.body,
        baseUrl: input.baseUrl,
      });
      return assertMailSendResult(sent, emailStep, input.requestId);
    },
  });
};
