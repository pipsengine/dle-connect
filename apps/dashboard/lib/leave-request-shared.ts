const clean = (value: unknown) => String(value || '').trim();

export type LeaveWorkflowStage = 'Employee' | 'Supervisor' | 'HR' | 'Final Approval' | 'Closed';

export type LeaveNormalizedStatus =
  | 'Draft'
  | 'Submitted'
  | 'Under Review'
  | 'Approved'
  | 'Rejected'
  | 'Withdrawn'
  | 'Cancelled'
  | 'Terminated'
  | 'Completed';

export const isLeaveEssRequest = (item: {
  category?: string;
  startDate?: string | null;
  endDate?: string | null;
}) => /leave/i.test(clean(item.category)) && Boolean(item.startDate && item.endDate);

export const isTerminalLeaveStatus = (status: string) =>
  ['Approved', 'Rejected', 'Terminated', 'Closed', 'Completed', 'Cancelled', 'Withdrawn'].includes(status);

export const isPendingLeaveStatus = (status: string) => !isTerminalLeaveStatus(status);

const LINE_MANAGER_EMAIL_SENT = /line manager email delivered/i;
const LINE_MANAGER_STAGE_DONE = /line manager\s*\/\s*supervisor approval completed|routed to hr manager/i;

/**
 * True once the line manager has approved, or the approval email was already sent.
 * The portal repair job must not send another line-manager approval email after this.
 */
export const lineManagerApprovalAlreadyRecorded = (request: {
  status?: string | null;
  comments?: Array<{ comment?: string | null }> | null;
  workflow?: Array<{ stage?: string | null; status?: string | null }> | null;
}) => {
  const status = clean(request.status);
  if (['HR Review', 'Approved', 'Rejected', 'Terminated', 'Closed', 'Cancelled', 'Withdrawn', 'Completed'].includes(status)) {
    return true;
  }
  if ((request.comments || []).some((entry) => {
    const comment = clean(entry?.comment);
    return LINE_MANAGER_EMAIL_SENT.test(comment) || LINE_MANAGER_STAGE_DONE.test(comment);
  })) {
    return true;
  }
  return (request.workflow || []).some((step) =>
    /line manager|supervisor/i.test(clean(step?.stage))
    && /completed|approved/i.test(clean(step?.status)));
};

/** Repair may send the line-manager approval email only while that stage is still open. */
export const leaveRequestStillNeedsLineManagerEmail = (request: {
  category?: string | null;
  status?: string | null;
  comments?: Array<{ comment?: string | null }> | null;
  workflow?: Array<{ stage?: string | null; status?: string | null }> | null;
}) => {
  if (clean(request.category) && !/leave/i.test(clean(request.category))) return false;
  if (lineManagerApprovalAlreadyRecorded(request)) return false;
  const status = clean(request.status);
  if (status === 'Line Manager Review' || status === 'Submitted') return true;
  if (status !== 'Under Review') return false;
  const hrIsCurrent = (request.workflow || []).some((step) =>
    /hr manager|^hr$/i.test(clean(step?.stage)) && /current/i.test(clean(step?.status)));
  return !hrIsCurrent;
};

export const workflowStageForEssStatus = (
  rawStatus: string,
  normalized: LeaveNormalizedStatus,
): LeaveWorkflowStage => {
  const lower = clean(rawStatus).toLowerCase();
  if (lower === 'line manager review') return 'Supervisor';
  if (lower === 'hr review') return 'HR';
  if (normalized === 'Draft') return 'Employee';
  if (normalized === 'Submitted') return 'Supervisor';
  if (normalized === 'Under Review') return 'HR';
  if (normalized === 'Approved' || normalized === 'Completed') return 'Final Approval';
  return 'Closed';
};

export const approvalStatusForEss = (normalized: LeaveNormalizedStatus, rawStatus: string) => {
  const lower = clean(rawStatus).toLowerCase();
  if (lower === 'line manager review') return 'Awaiting Line Manager';
  if (lower === 'hr review') return 'Awaiting HR';
  if (['Approved', 'Completed'].includes(normalized)) return 'Approved';
  if (normalized === 'Rejected') return 'Rejected';
  if (['Cancelled', 'Withdrawn', 'Terminated'].includes(normalized)) return normalized;
  return 'Pending';
};

/** Strip trailing "(P0xxx)" / job-title suffixes for compact status chips. */
export const leaveDisplayPersonName = (value?: string | null) => {
  const text = clean(value);
  if (!text) return '';
  if (/^hr manager(\s*\/\s*head)?$/i.test(text)) return '';
  if (/^line manager(\s*\/\s*lead\s*\/\s*supervisor)?$/i.test(text)) return '';
  if (/^selected reliever$/i.test(text)) return '';
  return text.replace(/\s*[—–-]\s*[A-Z0-9].*$/, '').replace(/\s*\([^)]*\)\s*$/, '').trim() || text;
};

export type LeavePendingInfo = {
  /** At-a-glance label, e.g. "Awaiting Line Manager – Jane Doe". */
  label: string;
  role: 'Line Manager' | 'HR' | null;
  pendingWith: string | null;
  isPending: boolean;
};

/**
 * Explicit leave approval pending state for UI chips/tables.
 * Prefer this over raw ESS statuses like "Line Manager Review" / "HR Review".
 */
export const leavePendingInfo = (input: {
  status?: string | null;
  stage?: string | null;
  lineManagerName?: string | null;
  managerName?: string | null;
  hrApproverName?: string | null;
  workflow?: Array<{ stage?: string | null; owner?: string | null; status?: string | null }> | null;
}): LeavePendingInfo => {
  const status = clean(input.status);
  const lower = status.toLowerCase();
  const stage = clean(input.stage).toLowerCase();
  const workflow = input.workflow || [];
  const currentStep = workflow.find((step) => /current/i.test(clean(step.status)));
  const hrStep = workflow.find((step) => /hr/i.test(clean(step.stage)));
  const lmStep = workflow.find((step) => /line manager|supervisor/i.test(clean(step.stage)));

  const lmName = leaveDisplayPersonName(
    input.lineManagerName
    || input.managerName
    || (currentStep && /line manager|supervisor/i.test(clean(currentStep.stage)) ? currentStep.owner : '')
    || lmStep?.owner
    || '',
  );
  const hrName = leaveDisplayPersonName(
    input.hrApproverName
    || (currentStep && /hr/i.test(clean(currentStep.stage)) ? currentStep.owner : '')
    || hrStep?.owner
    || '',
  );

  const awaiting = (role: 'Line Manager' | 'HR', person: string | null): LeavePendingInfo => ({
    label: person ? `Awaiting ${role} – ${person}` : `Awaiting ${role}`,
    role,
    pendingWith: person || null,
    isPending: true,
  });

  if (['approved', 'completed', 'closed'].includes(lower)) {
    return { label: 'Approved', role: null, pendingWith: null, isPending: false };
  }
  if (lower === 'rejected') {
    return { label: 'Rejected', role: null, pendingWith: null, isPending: false };
  }
  if (['cancelled', 'canceled', 'withdrawn', 'terminated'].includes(lower)) {
    return { label: status || 'Closed', role: null, pendingWith: null, isPending: false };
  }
  if (lower === 'draft') {
    return { label: 'Draft', role: null, pendingWith: null, isPending: false };
  }

  if (lower === 'hr review' || stage === 'hr' || (currentStep && /hr/i.test(clean(currentStep.stage)))) {
    return awaiting('HR', hrName || null);
  }
  if (
    lower === 'line manager review'
    || lower === 'submitted'
    || stage === 'supervisor'
    || stage === 'manager'
    || (currentStep && /line manager|supervisor/i.test(clean(currentStep.stage)))
  ) {
    return awaiting('Line Manager', lmName || null);
  }
  if (lower === 'under review') {
    if (stage === 'hr' || (hrStep && /current/i.test(clean(hrStep.status)))) {
      return awaiting('HR', hrName || null);
    }
    return awaiting('Line Manager', lmName || null);
  }

  return {
    label: status || 'Pending',
    role: null,
    pendingWith: null,
    isPending: !['approved', 'rejected', 'completed', 'closed', 'cancelled', 'withdrawn', 'terminated'].includes(lower),
  };
};
