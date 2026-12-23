import type { DleEmployeeDirectoryRow } from '@/lib/dle-enterprise-db';
import { buildDleEmail, formatEmailDate, formatEmailDateTime, moneyNgn, resolveEmailLogoUrl } from '@/lib/email-templates';
import {
  createLeaveEmailActionToken,
  leaveAuthorizePageUrl,
  leavePortalUrl,
  type LeaveEmailApproverKind,
} from '@/lib/leave-email-action-token';
import {
  PAYROLL_STAGE_ACCENT_COLORS,
  type PayrollApprovalStageId,
} from '@/lib/payroll-approval-workflow';
import type { EssLeaveRequest } from '@/lib/leave-workflow-service';

export type LeaveEmailEvent = 'submitted' | 'manager-approved' | 'approved' | 'rejected' | 'withdrawn' | 'approval-request';

type BrandedInput = Parameters<typeof buildDleEmail>[0];

const withBrand = (input: BrandedInput, baseUrl?: string | null) =>
  buildDleEmail({ logoUrl: resolveEmailLogoUrl(baseUrl), ...input });

const isUsdPayrollRun = (run: { id?: string; scheduleId?: string | null; periodLabel?: string }) =>
  run.scheduleId === 'dle-usd'
  || /-usd$/i.test(String(run.id || ''))
  || /\bUSD\b/i.test(String(run.periodLabel || ''));

const payrollRunMoney = (amount: number, usd: boolean) => (
  usd
    ? `$${Number(amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : moneyNgn(amount)
);

const payrollRunDetails = (run: {
  id?: string;
  scheduleId?: string | null;
  periodLabel: string;
  grossPay: number;
  netPay: number;
  employeeCount: number;
}) => {
  const usd = isUsdPayrollRun(run);
  return [
    { label: 'Payroll period', value: run.periodLabel },
    { label: 'Employees', value: String(run.employeeCount) },
    { label: 'Gross pay', value: payrollRunMoney(run.grossPay, usd) },
    { label: 'Net pay', value: payrollRunMoney(run.netPay, usd) },
  ];
};

const leaveDetails = (request: EssLeaveRequest) => [
  { label: 'Reference', value: String(request.id || '—') },
  { label: 'Leave type', value: String(request.leaveType || '') },
  { label: 'Period', value: `${formatEmailDate(request.startDate)} to ${formatEmailDate(request.endDate)}` },
  { label: 'Working days', value: String(request.days) },
  ...(request.relieverName ? [{ label: 'Reliever', value: String(request.relieverName) }] : []),
  ...(request.handover ? [{ label: 'Handover notes', value: String(request.handover) }] : []),
];

const leaveActionLabel: Record<LeaveEmailEvent, string> = {
  submitted: 'Track Application',
  'manager-approved': 'View Pending Approval',
  approved: 'View Approved Leave',
  rejected: 'Review Leave Record',
  withdrawn: 'Open Leave Workspace',
  'approval-request': 'Open Leave Workspace',
};

const leaveFooterNote: Record<LeaveEmailEvent, string> = {
  submitted: 'You will receive email updates as each approval stage is completed.',
  'manager-approved': 'HR will complete final approval before leave is confirmed in payroll.',
  approved: 'Your approved leave is now recorded. Coordinate handover with your reliever before your start date.',
  rejected: 'You may submit a revised leave application from the workforce portal if appropriate.',
  withdrawn: 'No further approval action is required for this request.',
  'approval-request': 'Approval links expire after 7 days. Sign in with your designated approver account.',
};

const leaveHeadline: Record<LeaveEmailEvent, string> = {
  submitted: 'Leave application submitted',
  'manager-approved': 'Manager approval received',
  approved: 'Leave approved',
  rejected: 'Leave application rejected',
  withdrawn: 'Leave request withdrawn',
  'approval-request': 'Leave approval required',
};

export const buildLeaveWorkflowEmail = (input: {
  event: LeaveEmailEvent;
  request: EssLeaveRequest;
  recipientName: string;
  actorName?: string;
  extra?: string;
  portalLink: string;
  baseUrl?: string | null;
}) => {
  const subjectMap: Record<LeaveEmailEvent, string> = {
    submitted: `Leave submitted — ${input.request.leaveType}`,
    'manager-approved': `Leave awaiting HR approval — ${input.request.leaveType}`,
    approved: `Leave approved — ${input.request.leaveType}`,
    rejected: `Leave rejected — ${input.request.leaveType}`,
    withdrawn: `Leave withdrawn — ${input.request.leaveType}`,
    'approval-request': `Leave approval required — ${input.request.leaveType}`,
  };
  const introMap: Record<LeaveEmailEvent, string> = {
    submitted: 'Your leave request has been submitted and routed for line manager approval.',
    'manager-approved': 'Your line manager has approved this request. It is now awaiting HR final approval.',
    approved: 'Your leave request has been fully approved and recorded in DLE Connect.',
    rejected: 'Your leave request has been rejected. Review the details below.',
    withdrawn: 'This leave request has been withdrawn by the employee and removed from your approval queue.',
    'approval-request': 'A leave request is waiting for your review and approval.',
  };
  const toneMap: Record<LeaveEmailEvent, 'info' | 'success' | 'warning' | 'danger'> = {
    submitted: 'info',
    'manager-approved': 'warning',
    approved: 'success',
    rejected: 'danger',
    withdrawn: 'info',
    'approval-request': 'warning',
  };

  const showActor = Boolean(input.actorName)
    && input.actorName!.trim().toLowerCase() !== input.recipientName.trim().toLowerCase();

  return withBrand({
    recipientName: input.recipientName,
    subject: subjectMap[input.event],
    module: 'Leave Management',
    headline: leaveHeadline[input.event],
    intro: introMap[input.event],
    tone: toneMap[input.event],
    statusBadge: input.request.status || undefined,
    preheader: introMap[input.event],
    details: [
      ...leaveDetails(input.request),
      ...(showActor && input.actorName ? [{ label: 'Actioned by', value: String(input.actorName) }] : []),
    ],
    note: input.extra,
    actions: [{ href: input.portalLink, label: leaveActionLabel[input.event], tone: input.event === 'approved' ? 'success' : 'primary' }],
    footerNote: leaveFooterNote[input.event],
  }, input.baseUrl);
};

export const buildLeaveRelieverEmail = (input: {
  request: EssLeaveRequest;
  requesterName: string;
  recipientName: string;
  actorName?: string;
  portalLink: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Reliever assignment — ${input.requesterName}`,
  module: 'Leave Management',
  headline: 'You have been assigned as reliever',
  intro: `You have been assigned as reliever for ${input.requesterName}. Please coordinate handover before their leave begins.`,
  tone: 'info',
  details: [
    { label: 'Employee', value: input.requesterName },
    ...leaveDetails(input.request),
    ...(input.request.handover ? [{ label: 'Handover notes', value: String(input.request.handover) }] : []),
    ...(input.actorName ? [{ label: 'Approved by', value: String(input.actorName) }] : []),
  ],
  actions: [{ href: input.portalLink, label: 'Open Leave Workspace', tone: 'primary' }],
}, input.baseUrl);

export const buildLeaveApprovalRequestEmail = (input: {
  request: EssLeaveRequest;
  requesterName: string;
  recipientName: string;
  approverKind: LeaveEmailApproverKind;
  approveLink: string;
  rejectLink: string;
  portalLink: string;
  baseUrl?: string | null;
}) => {
  const stageLabel = input.approverKind === 'hr' ? 'HR Manager / Head' : 'Line Manager / Supervisor';
  const accent = input.approverKind === 'hr' ? '#7C3AED' : '#059669';
  return withBrand({
    recipientName: input.recipientName,
    subject: `Leave approval required — ${input.requesterName}`,
    module: 'Leave Management',
    headline: 'Leave approval required',
    intro: `A leave request is waiting for your approval as ${stageLabel}.`,
    tone: 'warning',
    accentColor: accent,
    details: [
      { label: 'Reference', value: String(input.request.id || '—') },
      { label: 'Employee', value: input.requesterName },
      { label: 'Leave type', value: String(input.request.leaveType || '') },
      { label: 'Period', value: `${formatEmailDate(input.request.startDate)} to ${formatEmailDate(input.request.endDate)}` },
      { label: 'Working days', value: String(input.request.days) },
      { label: 'Reliever', value: input.request.relieverName || 'Not configured' },
      { label: 'Approval stage', value: stageLabel },
    ],
    note: 'Authentication required: sign in with your approver account before completing this action.',
    actions: [
      { href: input.approveLink, label: 'Sign In & Approve', tone: 'success' },
      { href: input.rejectLink, label: 'Sign In & Reject', tone: 'danger' },
      { href: input.portalLink, label: 'Open Leave Workspace', tone: 'primary' },
    ],
    footerNote: 'Approval links expire after 7 days. Your login session must match the designated approver account.',
  }, input.baseUrl);
};

export const buildPayrollApprovalRequestEmail = (input: {
  recipientName: string;
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  stageTitle: string;
  stageId: PayrollApprovalStageId;
  approveUrl: string;
  rejectUrl: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Payroll approval required — ${input.run.periodLabel}`,
  module: 'Payroll Management',
  headline: `${input.stageTitle} approval required`,
  intro: `A payroll run requires your sign-off as ${input.stageTitle}. Please review the summary below and approve or reject in DLE Connect.`,
  tone: 'warning',
  accentColor: PAYROLL_STAGE_ACCENT_COLORS[input.stageId],
  details: [
    ...payrollRunDetails(input.run),
    { label: 'Approval stage', value: input.stageTitle },
  ],
  note: 'Authentication required: sign in with your approver account before completing this action.',
  actions: [
    { href: input.approveUrl, label: 'Sign In & Approve', tone: 'success' },
    { href: input.rejectUrl, label: 'Sign In & Reject', tone: 'danger' },
    { href: input.workspaceUrl, label: 'Open Approval Workspace', tone: 'primary' },
  ],
  footerNote: 'Approval links expire after 7 days. Your login session must match the designated approver account.',
}, input.baseUrl);

export const buildPayrollSubmittedEmail = (input: {
  recipientName: string;
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  actorName?: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Payroll submitted for approval — ${input.run.periodLabel}`,
  module: 'Payroll Management',
  headline: 'Payroll submitted for approval',
  intro: 'The payroll run has been submitted and routed to HR Manager for the first approval stage.',
  tone: 'info',
  accentColor: PAYROLL_STAGE_ACCENT_COLORS['payroll-officer'],
  details: [
    ...payrollRunDetails(input.run),
    ...(input.actorName ? [{ label: 'Submitted by', value: input.actorName }] : []),
    { label: 'Next stage', value: 'HR Manager approval' },
  ],
  actions: [{ href: input.workspaceUrl, label: 'Open Payroll Approval', tone: 'primary' }],
}, input.baseUrl);

export const buildPayrollStageApprovedEmail = (input: {
  recipientName: string;
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  completedStage: string;
  nextStage: string;
  actorName: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Payroll stage approved — ${input.run.periodLabel}`,
  module: 'Payroll Management',
  headline: `${input.completedStage} sign-off recorded`,
  intro: `${input.actorName} approved the ${input.completedStage} stage. The payroll is now awaiting ${input.nextStage}.`,
  tone: 'info',
  details: [
    ...payrollRunDetails(input.run),
    { label: 'Completed stage', value: input.completedStage },
    { label: 'Next stage', value: input.nextStage },
    { label: 'Approved by', value: input.actorName },
  ],
  actions: [{ href: input.workspaceUrl, label: 'View Approval Progress', tone: 'primary' }],
}, input.baseUrl);

export const buildPayrollFullyApprovedEmail = (input: {
  recipientName: string;
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  actorName: string;
  workspaceUrl: string;
  bankFinanceUrl: string;
  bankScheduleDownloadUrl: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Payroll fully approved — ${input.run.periodLabel}`,
  module: 'Payroll Management',
  headline: 'MD / CEO final approval complete',
  intro: 'All approval stages are complete. Finance and HR can now access the bank payment schedule for this payroll period.',
  tone: 'success',
  accentColor: PAYROLL_STAGE_ACCENT_COLORS['md-ceo'],
  details: [
    ...payrollRunDetails(input.run),
    { label: 'Final approver', value: input.actorName },
    { label: 'Status', value: 'Approved — bank schedule available' },
  ],
  actions: [
    { href: input.bankScheduleDownloadUrl, label: 'Download Bank Schedule', tone: 'success' },
    { href: input.bankFinanceUrl, label: 'Open Bank & Finance', tone: 'primary' },
    { href: input.workspaceUrl, label: 'Open Payroll Management', tone: 'primary' },
  ],
  footerNote: 'Release payroll when ready to finalize payslips, statutory outputs, and journal posting.',
}, input.baseUrl);

export const buildPayrollRejectedEmail = (input: {
  recipientName: string;
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  actorName?: string;
  reason?: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Payroll rejected — ${input.run.periodLabel}`,
  module: 'Payroll Management',
  headline: 'Payroll approval rejected',
  intro: 'A payroll approver has rejected this payroll run. Review the reason and correct the run before resubmitting.',
  tone: 'danger',
  details: [
    ...payrollRunDetails(input.run),
    ...(input.actorName ? [{ label: 'Rejected by', value: input.actorName }] : []),
    ...(input.reason ? [{ label: 'Reason', value: input.reason }] : []),
  ],
  actions: [{ href: input.workspaceUrl, label: 'Open Payroll Workspace', tone: 'primary' }],
}, input.baseUrl);

export const buildPayrollRevisionRequestedEmail = (input: {
  recipientName: string;
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  actorName?: string;
  reason?: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Payroll returned for revision — ${input.run.periodLabel}`,
  module: 'Payroll Management',
  headline: 'Payroll returned for revision',
  intro: 'An approver has returned this payroll run for revision. Update the payroll and resubmit when ready.',
  tone: 'warning',
  details: [
    ...payrollRunDetails(input.run),
    ...(input.actorName ? [{ label: 'Returned by', value: input.actorName }] : []),
    ...(input.reason ? [{ label: 'Comment', value: input.reason }] : []),
  ],
  actions: [{ href: input.workspaceUrl, label: 'Revise Payroll Run', tone: 'primary' }],
}, input.baseUrl);

export const buildPayrollApprovalsResetEmail = (input: {
  recipientName: string;
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  actorName: string;
  reason: string;
  previousStatus: string;
  clearedSignoffs: string[];
  workspaceUrl: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Payroll re-run — approvals cleared — ${input.run.periodLabel}`,
  module: 'Payroll Management',
  headline: 'Payroll re-run: approvals cleared',
  intro: 'This payroll pack was re-run while it was in approval, so every approval on it has been cleared. Payroll will resubmit it, and you will receive a new approval request when it reaches your stage.',
  tone: 'warning',
  details: [
    ...payrollRunDetails(input.run),
    { label: 'Re-run by', value: input.actorName },
    { label: 'Status before re-run', value: input.previousStatus },
    ...(input.clearedSignoffs.length ? [{ label: 'Approvals cleared', value: input.clearedSignoffs.join('; ') }] : []),
    { label: 'Reason', value: input.reason },
  ],
  actions: [{ href: input.workspaceUrl, label: 'Open Payroll Approval', tone: 'primary' }],
}, input.baseUrl);

export const buildPayrollReleasedEmail = (input: {
  recipientName: string;
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  actorName: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Payroll released — ${input.run.periodLabel}`,
  module: 'Payroll Management',
  headline: 'Payroll released',
  intro: 'The approved payroll has been released. You may now generate payslips, bank schedules, and statutory filings.',
  tone: 'success',
  details: [
    ...payrollRunDetails(input.run),
    { label: 'Released by', value: input.actorName },
    { label: 'Status', value: 'Released' },
  ],
  actions: [{ href: input.workspaceUrl, label: 'Open Payroll Outputs', tone: 'primary' }],
}, input.baseUrl);

export const buildOvertimeApprovalRequestEmail = (input: {
  recipientName: string;
  role: string;
  request: {
    projectCode: string;
    projectName: string;
    workDate: string;
    supervisorName: string;
    requestedHours: number;
    reason: string;
  };
  approveLink: string;
  rejectLink: string;
  workspaceLink: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Overtime approval required — ${input.request.projectCode}`,
  module: 'Overtime Management',
  headline: 'Overtime authorization required',
  intro: `An overtime authorization request requires your approval as ${input.role}.`,
  tone: 'warning',
  accentColor: '#D97706',
  details: [
    { label: 'Project', value: `${input.request.projectCode} — ${input.request.projectName}` },
    { label: 'Work date', value: input.request.workDate },
    { label: 'Supervisor', value: input.request.supervisorName },
    { label: 'Requested hours', value: String(input.request.requestedHours) },
    { label: 'Reason', value: input.request.reason },
    { label: 'Approval stage', value: input.role },
  ],
  note: 'Authentication required: sign in with your approver account before completing this action.',
  actions: [
    { href: input.approveLink, label: 'Sign In & Approve', tone: 'success' },
    { href: input.rejectLink, label: 'Sign In & Reject', tone: 'danger' },
    { href: input.workspaceLink, label: 'Open Overtime Workspace', tone: 'primary' },
  ],
  footerNote: 'Approval links expire after 7 days. Your login session must match the designated approver account.',
}, input.baseUrl);

export const buildTimesheetApprovalRequestEmail = (input: {
  recipientName: string;
  stage: string;
  periodLabel: string;
  timesheetDate?: string | null;
  supervisorName?: string | null;
  workCenterName?: string | null;
  actorName: string;
  workspaceLink: string;
  intro?: string | null;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Timesheet approval required — ${input.stage}`,
  module: 'Timesheet Approval',
  headline: `${input.stage} review required`,
  intro: input.intro || `${input.actorName} moved a timesheet into your approval stage. Open the workspace to start the review.`,
  tone: 'warning',
  details: [
    { label: 'Period', value: input.periodLabel },
    ...(input.timesheetDate ? [{ label: 'Timesheet date', value: input.timesheetDate }] : []),
    ...(input.supervisorName ? [{ label: 'Supervisor', value: input.supervisorName }] : []),
    ...(input.workCenterName ? [{ label: 'Work centre', value: input.workCenterName }] : []),
    { label: 'Stage', value: input.stage },
  ],
  actions: [{ href: input.workspaceLink, label: 'Open Timesheet Approval', tone: 'primary' }],
}, input.baseUrl);

export const buildCrewRemovalApprovalEmail = (input: {
  recipientName: string;
  lines: Array<{ employeeCode: string; employeeName: string; supervisor: string; requestedBy: string }>;
  workspaceLink: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Crew removal awaiting your approval — ${input.lines.length} employee${input.lines.length === 1 ? '' : 's'}`,
  module: 'Timesheet Management',
  headline: 'Crew removal approval required',
  intro: `${input.lines.length} employee${input.lines.length === 1 ? ' is' : 's are'} waiting for you to approve removal from a supervisor crew. Each person stays on the crew until you confirm or reject the request.`,
  tone: 'warning',
  details: input.lines.map((line) => ({
    label: line.employeeCode,
    value: `${line.employeeName} · ${line.supervisor} · requested by ${line.requestedBy}`,
  })),
  note: 'The button opens Removal Requests, where you confirm or reject each employee.',
  actions: [{ href: input.workspaceLink, label: 'Open Timesheet Management', tone: 'primary' }],
  footerNote: 'This message was sent because crew removal requests are approved by you.',
}, input.baseUrl);

export const buildTelephoneAllowanceWorkflowEmail = (input: {
  recipientName: string;
  title: string;
  body: string;
  actorName?: string;
  workspaceLink: string;
  actionLabel?: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: input.title,
  module: 'Telephone Allowance',
  headline: 'Telephone allowance action required',
  intro: input.body,
  tone: 'warning',
  details: [
    ...(input.actorName ? [{ label: 'From', value: input.actorName }] : []),
  ],
  note: input.workspaceLink.includes('/approvals')
    ? 'The button opens this cycle’s approval section so you can approve, authorize, or return it.'
    : 'Sign in with your DLE Connect account to open the cycle and complete your step.',
  actions: [{ href: input.workspaceLink, label: input.actionLabel || 'Open Telephone Allowance', tone: 'primary' }],
  footerNote: 'This message was sent because your role owns the next telephone allowance step.',
}, input.baseUrl);

export const buildFinalSettlementApprovalEmail = (input: {
  recipientName: string;
  employeeName: string;
  employeeCode: string;
  department?: string;
  periodLabel: string;
  exitType?: string;
  lastWorkingDay?: string | null;
  netPayLabel: string;
  actorName?: string;
  workspaceLink: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Final payroll settlement awaiting your approval — ${input.employeeName}`,
  module: 'Final Payroll Settlement',
  headline: 'HR Manager approval required',
  intro: `${input.actorName || 'Payroll'} submitted a final payroll settlement for ${input.employeeName}. Approve it to post this as the employee’s salary for ${input.periodLabel} and deactivate them from later payroll runs.`,
  tone: 'warning',
  details: [
    { label: 'Employee', value: `${input.employeeName} (${input.employeeCode})` },
    ...(input.department ? [{ label: 'Department', value: input.department }] : []),
    { label: 'Settlement period', value: input.periodLabel },
    ...(input.exitType ? [{ label: 'Exit type', value: input.exitType }] : []),
    ...(input.lastWorkingDay ? [{ label: 'Last working day', value: formatEmailDate(input.lastWorkingDay) }] : []),
    { label: 'Net settlement', value: input.netPayLabel },
  ],
  actions: [{ href: input.workspaceLink, label: 'Open settlement for approval', tone: 'primary' }],
  footerNote: 'Only the HR Manager can approve. Approval posts this amount as the employee’s payroll for the settlement month and marks them inactive for later periods.',
}, input.baseUrl);

export const buildInternshipReviewTaskEmail = (input: {
  recipientName: string;
  internName: string;
  internCode: string;
  internDepartment?: string;
  reviewId: string;
  dueDate?: string;
  stage?: string;
  intro: string;
  workspaceLink: string;
  actionLabel?: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Internship review assigned — ${input.internName}`,
  module: 'Internship Performance Review',
  headline: 'Internship evaluation required',
  intro: input.intro,
  tone: 'warning',
  details: [
    { label: 'Intern', value: `${input.internName} (${input.internCode})` },
    ...(input.internDepartment ? [{ label: 'Department', value: input.internDepartment }] : []),
    { label: 'Review', value: input.reviewId },
    ...(input.dueDate ? [{ label: 'Due date', value: input.dueDate }] : []),
    ...(input.stage ? [{ label: 'Stage', value: input.stage }] : []),
  ],
  actions: [{ href: input.workspaceLink, label: input.actionLabel || 'Open ESS Internship Review', tone: 'primary' }],
  footerNote: 'Complete the evaluation in the Employee Self-Service portal. This task stays on your Internship Performance Review workspace until you submit it.',
}, input.baseUrl);

export const buildOvertimeApprovedEmail = (input: {
  recipientName: string;
  projectCode: string;
  workDate: string;
  requestedHours: number;
  timesheetLink: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Overtime approved — ${input.projectCode}`,
  module: 'Overtime Management',
  headline: 'Overtime authorization approved',
  intro: 'Your overtime authorization has been fully approved. You can now book the approved hours on the timesheet.',
  tone: 'success',
  details: [
    { label: 'Project', value: input.projectCode },
    { label: 'Work date', value: input.workDate },
    { label: 'Approved hours', value: String(input.requestedHours) },
  ],
  actions: [{ href: input.timesheetLink, label: 'Open Timesheet Entry', tone: 'primary' }],
}, input.baseUrl);

export const buildOvertimeRejectedEmail = (input: {
  recipientName: string;
  projectCode: string;
  projectName: string;
  workDate: string;
  actorName?: string;
  reason?: string;
  workspaceLink: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Overtime rejected — ${input.projectCode}`,
  module: 'Overtime Management',
  headline: 'Overtime authorization rejected',
  intro: 'An overtime authorization request has been rejected.',
  tone: 'danger',
  details: [
    { label: 'Project', value: `${input.projectCode} — ${input.projectName}` },
    { label: 'Work date', value: input.workDate },
    ...(input.actorName ? [{ label: 'Rejected by', value: input.actorName }] : []),
    ...(input.reason ? [{ label: 'Reason', value: input.reason }] : []),
  ],
  actions: [{ href: input.workspaceLink, label: 'Open Overtime Workspace', tone: 'primary' }],
}, input.baseUrl);

export const buildProfileUpdateApprovalRequestEmail = (input: {
  recipientName: string;
  requesterName: string;
  requestTitle: string;
  sectionLabel: string;
  changeSummary: string;
  workspaceLink: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Profile update approval required — ${input.requesterName}`,
  module: 'Employee Self-Service',
  headline: 'Profile update awaiting HR approval',
  intro: `${input.requesterName} submitted a profile change that requires HR Manager review before it is applied to HRIS.`,
  tone: 'warning',
  accentColor: '#D97706',
  details: [
    { label: 'Employee', value: input.requesterName },
    { label: 'Update', value: input.requestTitle },
    { label: 'Section', value: input.sectionLabel },
    { label: 'Changes', value: input.changeSummary },
  ],
  note: 'Sign in with your HR approver account to review and approve or reject this request.',
  actions: [{ href: input.workspaceLink, label: 'Review Profile Update', tone: 'primary' }],
  footerNote: 'Only HR Manager / HR Officer accounts can approve profile updates. The requester cannot approve their own request.',
}, input.baseUrl);

export const buildProfileUpdateDecisionEmail = (input: {
  recipientName: string;
  requestTitle: string;
  sectionLabel: string;
  decision: 'approved' | 'rejected';
  actorName?: string;
  reason?: string;
  workspaceLink: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: input.decision === 'approved'
    ? `Profile update approved — ${input.requestTitle}`
    : `Profile update rejected — ${input.requestTitle}`,
  module: 'Employee Self-Service',
  headline: input.decision === 'approved' ? 'Profile update approved' : 'Profile update rejected',
  intro: input.decision === 'approved'
    ? 'Your profile update has been approved by HR and applied to HRIS.'
    : 'Your profile update was rejected by HR. Review the comments and resubmit if needed.',
  tone: input.decision === 'approved' ? 'success' : 'danger',
  details: [
    { label: 'Update', value: input.requestTitle },
    { label: 'Section', value: input.sectionLabel },
    ...(input.actorName ? [{ label: input.decision === 'approved' ? 'Approved by' : 'Rejected by', value: input.actorName }] : []),
    ...(input.reason ? [{ label: 'Comment', value: input.reason }] : []),
  ],
  actions: [{ href: input.workspaceLink, label: 'Open My Profile', tone: 'primary' }],
}, input.baseUrl);

type FleetTripEmailTrip = {
  requestNo: string;
  requester: string;
  origin: string;
  destination: string;
  purpose: string;
  startDate?: string;
  endDate?: string;
  projectCode?: string;
  costCenter?: string;
  vehicleLabel?: string;
  driverLabel?: string;
  allocationStatus?: string;
  vehicleAssetCode?: string;
  vehiclePlate?: string;
  vehicleType?: string;
  vehicleMakeModel?: string;
  driverName?: string;
  driverEmployeeCode?: string;
  driverPhone?: string;
  driverCategory?: string;
  allocatedBy?: string;
  allocatedAt?: string;
};

const fleetTripDetails = (trip: FleetTripEmailTrip) => [
  { label: 'Request', value: trip.requestNo },
  ...(trip.allocationStatus ? [{ label: 'Allocation status', value: trip.allocationStatus }] : []),
  { label: 'Requester', value: trip.requester },
  { label: 'Destination', value: trip.destination || '—' },
  { label: 'Origin', value: trip.origin || '—' },
  { label: 'Route', value: `${trip.origin} → ${trip.destination}` },
  { label: 'Purpose', value: trip.purpose || '—' },
  ...(trip.startDate || trip.endDate
    ? [{ label: 'Travel dates', value: `${formatEmailDate(trip.startDate || '')} to ${formatEmailDate(trip.endDate || '')}` }]
    : []),
  ...(trip.projectCode ? [{ label: 'Project', value: trip.projectCode }] : []),
  ...(trip.costCenter ? [{ label: 'Cost centre', value: trip.costCenter }] : []),
  ...(trip.vehicleAssetCode || trip.vehiclePlate || trip.vehicleLabel
    ? [{
      label: 'Vehicle',
      value: [
        trip.vehicleAssetCode,
        trip.vehiclePlate,
        trip.vehicleType,
        trip.vehicleMakeModel,
      ].filter(Boolean).join(' · ') || String(trip.vehicleLabel || ''),
    }]
    : []),
  ...(trip.driverName || trip.driverLabel
    ? [{
      label: 'Driver',
      value: [
        trip.driverName || trip.driverLabel,
        trip.driverEmployeeCode ? `(${trip.driverEmployeeCode})` : '',
        trip.driverCategory,
        trip.driverPhone ? `Tel: ${trip.driverPhone}` : '',
      ].filter(Boolean).join(' · '),
    }]
    : []),
  ...(trip.allocatedBy ? [{ label: 'Allocated by', value: trip.allocatedBy }] : []),
  ...(trip.allocatedAt ? [{ label: 'Allocated at', value: formatEmailDateTime(trip.allocatedAt) }] : []),
];

export const buildFleetTripAllocationEmail = (input: {
  recipientName: string;
  trip: FleetTripEmailTrip;
  actorName?: string;
  workspaceLink: string;
  fleetHomeLink?: string;
  audience: 'requester' | 'driver' | 'dispatcher';
  baseUrl?: string | null;
}) => {
  const isRequester = input.audience === 'requester';
  const isDriver = input.audience === 'driver';
  return withBrand({
    recipientName: input.recipientName,
    subject: isRequester
      ? `Trip allocated — ${input.trip.requestNo} to ${input.trip.destination}`
      : isDriver
        ? `You are allocated — ${input.trip.requestNo}`
        : `Trip ready to dispatch — ${input.trip.requestNo}`,
    module: 'Logistics & Fleet',
    headline: isRequester
      ? 'Your trip has been allocated'
      : isDriver
        ? 'Trip allocation assigned to you'
        : 'Trip ready for dispatch',
    intro: isRequester
      ? `Your trip request has been approved and allocated. Review the destination, vehicle, and driver details below.`
      : isDriver
        ? `You have been allocated to trip ${input.trip.requestNo}. Review the destination and vehicle details below.`
        : `Trip ${input.trip.requestNo} is allocated and ready for dispatch.`,
    tone: 'success',
    accentColor: '#11A0E6',
    statusBadge: input.trip.allocationStatus || 'Allocated',
    details: fleetTripDetails({
      ...input.trip,
      allocationStatus: input.trip.allocationStatus || 'Approved & Allocated — Ready to Dispatch',
    }),
    note: isRequester
      ? 'Keep this allocation summary for your journey. Contact Logistics & Fleet if details need to change before dispatch.'
      : 'Sign in to DLE Connect to continue the trip workflow.',
    actions: [
      {
        href: input.workspaceLink,
        label: isRequester ? 'View my trip allocation' : isDriver ? 'Open allocated trip' : 'Open Dispatch queue',
        tone: 'primary',
      },
      ...(input.fleetHomeLink ? [{ href: input.fleetHomeLink, label: 'Logistics & Fleet Home', tone: 'neutral' as const }] : []),
    ],
    footerNote: 'This allocation notification was sent by DLE Connect Logistics & Fleet.',
  }, input.baseUrl);
};

export const buildFleetTripSupervisorRequestEmail = (input: {
  recipientName: string;
  trip: FleetTripEmailTrip;
  actorName?: string;
  workspaceLink: string;
  tripsLink?: string;
  fleetHomeLink?: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Trip approval & allocation required — ${input.trip.requestNo}`,
  module: 'Logistics & Fleet',
  headline: 'Driver Supervisor action required',
  intro: 'A trip request needs your approval. Sign in to DLE Connect to approve and allocate a vehicle and driver in one step.',
  tone: 'warning',
  accentColor: '#11A0E6',
  statusBadge: 'Action required',
  details: [
    ...fleetTripDetails(input.trip),
    ...(input.actorName ? [{ label: 'Submitted by', value: input.actorName }] : []),
    { label: 'Next step', value: 'Approve & allocate vehicle and driver' },
  ],
  note: 'Sign in with your Driver Supervisor account. Vehicle and driver selection runs compliance checks in the portal before dispatch.',
  actions: [
    { href: input.workspaceLink, label: 'Approve & Allocate in Portal', tone: 'success' },
    ...(input.tripsLink ? [{ href: input.tripsLink, label: 'Open Trips & Dispatch', tone: 'primary' as const }] : []),
    ...(input.fleetHomeLink ? [{ href: input.fleetHomeLink, label: 'Logistics & Fleet Home', tone: 'neutral' as const }] : []),
  ],
  footerNote: 'This message was sent by DLE Connect Logistics & Fleet. Links open the secured enterprise portal.',
}, input.baseUrl);

export const buildFleetTripStatusEmail = (input: {
  recipientName: string;
  subject: string;
  headline: string;
  intro: string;
  tone?: 'info' | 'success' | 'warning' | 'danger' | 'neutral';
  trip: FleetTripEmailTrip;
  actorName?: string;
  reason?: string;
  workspaceLink: string;
  actionLabel: string;
  secondaryLink?: string;
  secondaryLabel?: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: input.subject,
  module: 'Logistics & Fleet',
  headline: input.headline,
  intro: input.intro,
  tone: input.tone || 'info',
  accentColor: input.tone === 'danger' ? '#DC2626' : input.tone === 'success' ? '#059669' : '#11A0E6',
  statusBadge: input.tone === 'danger' ? 'Rejected' : input.tone === 'warning' ? 'Attention' : input.tone === 'success' ? 'Updated' : 'Update',
  details: [
    ...fleetTripDetails(input.trip),
    ...(input.actorName ? [{ label: 'Updated by', value: input.actorName }] : []),
    ...(input.reason ? [{ label: 'Reason', value: input.reason }] : []),
  ],
  note: 'Sign in to DLE Connect to continue this workflow. Your portal session must match your employee account.',
  actions: [
    { href: input.workspaceLink, label: input.actionLabel, tone: 'primary' },
    ...(input.secondaryLink && input.secondaryLabel
      ? [{ href: input.secondaryLink, label: input.secondaryLabel, tone: 'neutral' as const }]
      : []),
  ],
  footerNote: 'This message was sent by DLE Connect Logistics & Fleet.',
}, input.baseUrl);

export const buildDleTestEmail = (input: {
  recipientName: string;
  employeeCode: string;
  appUrl: string;
  provider: string;
  fleetLink?: string;
  tripsLink?: string;
  notificationsLink?: string;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `DLE Connect email delivery test — ${input.employeeCode}`,
  module: 'Logistics & Fleet',
  headline: 'Email delivery confirmed',
  intro: 'This branded test confirms that DLE Connect can send professionally formatted workflow emails with secure portal links.',
  tone: 'success',
  accentColor: '#11A0E6',
  statusBadge: 'Test delivered',
  details: [
    { label: 'Employee code', value: input.employeeCode },
    { label: 'Mail provider', value: input.provider },
    { label: 'Sent at', value: formatEmailDateTime(new Date()) },
  ],
  note: 'Use the buttons below to open DLE Connect. Logistics & Fleet trip approvals will use this same email design.',
  actions: [
    { href: input.appUrl, label: 'Open DLE Connect', tone: 'primary' },
    ...(input.fleetLink ? [{ href: input.fleetLink, label: 'Open Logistics & Fleet', tone: 'success' as const }] : []),
    ...(input.tripsLink ? [{ href: input.tripsLink, label: 'Open Trip Workflow', tone: 'neutral' as const }] : []),
    ...(input.notificationsLink ? [{ href: input.notificationsLink, label: 'Open Notifications', tone: 'neutral' as const }] : []),
  ],
  footerNote: 'If you received this email, portal and workflow notifications for Logistics & Fleet are ready.',
}, input.appUrl);

/** Password reset notice — never include the default password value in the email body. */
export const buildPasswordResetEmail = (input: {
  recipientName: string;
  username: string;
  employeeCode?: string;
  changePasswordLink: string;
  actorName?: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: 'Your DLE Connect password was reset',
  module: 'Security',
  headline: 'Password reset complete',
  intro: 'Your DLE Connect account password has been reset by IT Support. Use your default password to sign in and create a new password before continuing.',
  tone: 'warning',
  accentColor: '#D97706',
  statusBadge: 'Action required',
  preheader: 'Your password was reset. Use your default password to continue.',
  details: [
    { label: 'Username', value: input.username },
    ...(input.employeeCode ? [{ label: 'Employee code', value: input.employeeCode }] : []),
    ...(input.actorName ? [{ label: 'Reset by', value: input.actorName }] : []),
    { label: 'Reset at', value: formatEmailDateTime(new Date()) },
  ],
  note: 'For security, this email does not include your default password. Enter your default password on the change-password page, then choose a new password that meets DLE policy.',
  actions: [
    { href: input.changePasswordLink, label: 'Continue with default password', tone: 'primary' },
  ],
  footerNote: 'If you did not expect this reset, contact IT Support immediately. Do not share your password with anyone.',
}, input.baseUrl);

export const leaveApprovalLinks = (input: {
  request: EssLeaveRequest;
  recipientEmail: string;
  recipientUsername: string;
  approverKind: LeaveEmailApproverKind;
  baseUrl?: string | null;
}) => {
  const approveToken = createLeaveEmailActionToken({
    requestId: input.request.id,
    decision: 'approve',
    recipientEmail: input.recipientEmail,
    recipientUsername: input.recipientUsername,
    approverKind: input.approverKind,
  });
  const rejectToken = createLeaveEmailActionToken({
    requestId: input.request.id,
    decision: 'reject',
    recipientEmail: input.recipientEmail,
    recipientUsername: input.recipientUsername,
    approverKind: input.approverKind,
  });
  return {
    approveLink: leaveAuthorizePageUrl(approveToken, input.baseUrl),
    rejectLink: leaveAuthorizePageUrl(rejectToken, input.baseUrl),
    portalLink: leavePortalUrl(input.baseUrl),
  };
};

export const employeeDisplayName = (employee?: DleEmployeeDirectoryRow | null, fallback = 'Colleague') =>
  String(employee?.fullName || fallback).trim() || fallback;

type PaymentEmailRequest = {
  requestId: string;
  requestNumber: string;
  paymentType: string;
  title: string;
  requesterName: string;
  beneficiaryName: string;
  netAmount: number;
  currencyCode: string;
  department?: string;
  projectCode?: string;
  paymentSiteName?: string;
  currentStage?: string;
  status?: string;
};

const paymentDetails = (request: PaymentEmailRequest) => [
  { label: 'Request number', value: request.requestNumber || request.requestId },
  { label: 'Payment type', value: request.paymentType },
  { label: 'Title', value: request.title },
  { label: 'Requester', value: request.requesterName },
  { label: 'Beneficiary', value: request.beneficiaryName },
  { label: 'Net amount', value: `${request.currencyCode || 'NGN'} ${Number(request.netAmount || 0).toLocaleString('en-NG')}` },
  ...(request.department ? [{ label: 'Department', value: request.department }] : []),
  ...(request.projectCode ? [{ label: 'Project', value: request.projectCode }] : []),
  ...(request.paymentSiteName ? [{ label: 'Payment site', value: request.paymentSiteName }] : []),
];

export const buildPaymentApprovalRequestEmail = (input: {
  recipientName: string;
  request: PaymentEmailRequest;
  stage: string;
  approveUrl: string;
  rejectUrl: string;
  detailUrl: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Payment approval required — ${input.request.requestNumber}`,
  module: 'Finance Approvals',
  headline: 'Payment approval required',
  intro: `A payment request is waiting for your review as ${input.stage}.`,
  tone: 'warning',
  accentColor: '#008FD5',
  details: [
    ...paymentDetails(input.request),
    { label: 'Approval stage', value: input.stage },
  ],
  note: 'Sign in with your approver account, then use Approve or Reject on the payment detail page.',
  actions: [
    { href: input.approveUrl, label: 'Review & Approve', tone: 'success' },
    { href: input.rejectUrl, label: 'Review & Reject', tone: 'danger' },
    { href: input.detailUrl, label: 'Open Payment Details', tone: 'primary' },
  ],
  footerNote: 'Links open the payment detail page in DLE Connect Finance Approvals.',
}, input.baseUrl);

export const buildPaymentDecisionEmail = (input: {
  recipientName: string;
  request: PaymentEmailRequest;
  event: 'approved' | 'rejected' | 'returned' | 'cancelled' | 'stage-advanced' | 'paid' | 'partial-paid' | 'posted';
  actorName?: string;
  stage?: string;
  nextStage?: string;
  reason?: string;
  detailUrl: string;
  baseUrl?: string | null;
}) => {
  const subjectMap = {
    approved: `Payment approved — ${input.request.requestNumber}`,
    rejected: `Payment rejected — ${input.request.requestNumber}`,
    returned: `Payment returned — ${input.request.requestNumber}`,
    cancelled: `Payment will not be paid — ${input.request.requestNumber}`,
    'stage-advanced': `Payment progressed — ${input.request.requestNumber}`,
    paid: `Payment disbursed — ${input.request.requestNumber}`,
    'partial-paid': `Partial payment recorded — ${input.request.requestNumber}`,
    posted: `Payment marked posted — ${input.request.requestNumber}`,
  } as const;
  const headlineMap = {
    approved: 'Payment request approved',
    rejected: 'Payment request rejected',
    returned: 'Payment request returned',
    cancelled: 'Payment will not be paid',
    'stage-advanced': 'Payment approval progressed',
    paid: 'Payment disbursed by Treasury',
    'partial-paid': 'Partial payment recorded',
    posted: 'Payment marked posted',
  } as const;
  const introMap = {
    approved: 'Your payment request has been fully approved and can proceed to treasury.',
    rejected: 'Your payment request has been rejected. Review the details below.',
    returned: 'Your payment request was returned for correction.',
    cancelled: 'Treasury will not pay this request. It has been closed on the audit trail. Do not reuse this request number — raise a new request if payment is still required.',
    'stage-advanced': `Your payment request cleared ${input.stage || 'a stage'} and is now awaiting ${input.nextStage || 'the next approver'}.`,
    paid: 'Treasury has marked your payment as paid. See the payment reference below.',
    'partial-paid': 'Treasury recorded a partial payment. The request stays with Treasury until the balance is paid. The amount and remaining balance are in the note below.',
    posted: 'Finance has marked this payment as posted. It is cleared from the Finance Posting Desk.',
  } as const;
  const toneMap = {
    approved: 'success',
    rejected: 'danger',
    returned: 'warning',
    cancelled: 'warning',
    'stage-advanced': 'info',
    paid: 'success',
    'partial-paid': 'info',
    posted: 'info',
  } as const;

  return withBrand({
    recipientName: input.recipientName,
    subject: subjectMap[input.event],
    module: 'Finance Approvals',
    headline: headlineMap[input.event],
    intro: introMap[input.event],
    tone: toneMap[input.event],
    accentColor: '#008FD5',
    details: [
      ...paymentDetails(input.request),
      ...(input.actorName ? [{ label: 'Actioned by', value: input.actorName }] : []),
      ...(input.stage ? [{ label: 'Completed stage', value: input.stage }] : []),
      ...(input.nextStage ? [{ label: 'Next stage', value: input.nextStage }] : []),
      ...(input.reason ? [{ label: 'Reason', value: input.reason }] : []),
    ],
    actions: [{ href: input.detailUrl, label: 'Open Payment Details', tone: 'primary' }],
  }, input.baseUrl);
};

export const buildTreasuryPaymentReadyEmail = (input: {
  recipientName: string;
  request: PaymentEmailRequest;
  actorName?: string;
  detailUrl: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Ready for Treasury — ${input.request.requestNumber}`,
  module: 'Finance Approvals',
  headline: 'Payment ready for Treasury',
  intro: 'A payment request has completed final approval and is ready for disbursement.',
  tone: 'warning',
  accentColor: '#008FD5',
  details: [
    ...paymentDetails(input.request),
    ...(input.actorName ? [{ label: 'Final approved by', value: input.actorName }] : []),
  ],
  note: 'Open Treasury Operations to review and mark the payment as paid with evidence.',
  actions: [
    { href: input.detailUrl, label: 'Open Payment Details', tone: 'primary' },
  ],
  footerNote: 'This notification is sent to Treasury when the last approver clears the payment.',
}, input.baseUrl);

export const buildExitClearanceApprovalRequestEmail = (input: {
  recipientName: string;
  sectionTitle: string;
  assigneeRole: string;
  employeeName: string;
  employeeCode: string;
  department: string;
  dateOfExit: string;
  reference: string;
  requestedBy: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Exit clearance approval required — ${input.sectionTitle} (${input.employeeCode})`,
  module: 'HRIS',
  headline: 'Department clearance approval required',
  intro: `${input.requestedBy} has requested your sign-off on the Exit Clearance form (DL-HRD-F-030) as ${input.assigneeRole}.`,
  tone: 'warning',
  statusBadge: 'Action required',
  details: [
    { label: 'Employee', value: `${input.employeeName} (${input.employeeCode})` },
    { label: 'Department', value: input.department || '—' },
    { label: 'Date of exit', value: formatEmailDate(input.dateOfExit) },
    { label: 'Clearance section', value: input.sectionTitle },
    { label: 'Your role', value: input.assigneeRole },
    { label: 'Reference', value: input.reference || '—' },
  ],
  note: 'Please review the checklist items for your section, mark outcomes, and approve or reject with your authorized signature.',
  actions: [
    { href: input.workspaceUrl, label: 'Open Clearance Form', tone: 'primary' },
  ],
  footerNote: 'This message was sent by DLE Connect Offboarding / Exit Clearance.',
}, input.baseUrl);

export const buildExitClearanceSectionDecisionEmail = (input: {
  recipientName: string;
  decision: 'Approved' | 'Rejected';
  sectionTitle: string;
  employeeName: string;
  employeeCode: string;
  actorName: string;
  reason?: string | null;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Exit clearance ${input.decision.toLowerCase()} — ${input.sectionTitle} (${input.employeeCode})`,
  module: 'HRIS',
  headline: `Section ${input.decision.toLowerCase()}`,
  intro: `${input.actorName} ${input.decision === 'Approved' ? 'approved' : 'rejected'} the ${input.sectionTitle} section for ${input.employeeName}.`,
  tone: input.decision === 'Approved' ? 'success' : 'danger',
  statusBadge: input.decision,
  details: [
    { label: 'Employee', value: `${input.employeeName} (${input.employeeCode})` },
    { label: 'Section', value: input.sectionTitle },
    { label: 'Decision by', value: input.actorName },
    ...(input.reason ? [{ label: 'Reason', value: input.reason }] : []),
  ],
  actions: [
    { href: input.workspaceUrl, label: 'Open Clearance Form', tone: 'primary' },
  ],
  footerNote: 'This message was sent by DLE Connect Offboarding / Exit Clearance.',
}, input.baseUrl);

export const buildExitClearanceFinalReadyEmail = (input: {
  recipientName: string;
  employeeName: string;
  employeeCode: string;
  reference: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => withBrand({
  recipientName: input.recipientName,
  subject: `Exit clearance ready for final HR/Finance sign-off — ${input.employeeCode}`,
  module: 'HRIS',
  headline: 'Department clearances complete',
  intro: `All department sections for ${input.employeeName} are cleared. HR and Finance final authorization is now required on DL-HRD-F-030.`,
  tone: 'info',
  statusBadge: 'Final sign-off',
  details: [
    { label: 'Employee', value: `${input.employeeName} (${input.employeeCode})` },
    { label: 'Reference', value: input.reference || '—' },
  ],
  actions: [
    { href: input.workspaceUrl, label: 'Complete Final Authorization', tone: 'primary' },
  ],
  footerNote: 'Final Payroll remains locked until HR and Finance signatures are recorded.',
}, input.baseUrl);

export type PurchaseRequisitionEmailEvent =
  | 'submitted'
  | 'line-manager-approved'
  | 'procurement-acknowledged'
  | 'assigned-buyer'
  | 'returned'
  | 'rejected'
  | 'reminder';

type PurchaseRequisitionEmailPr = {
  prId: string;
  title: string;
  status?: string | null;
  requesterName?: string | null;
  department?: string | null;
  project?: string | null;
  site?: string | null;
  location?: string | null;
  currency?: string | null;
  estimatedAmount?: number | null;
  requiredDate?: string | null;
  currentWith?: string | null;
  assignedBuyer?: string | null;
  lineManagerName?: string | null;
};

const purchaseRequisitionDetails = (pr: PurchaseRequisitionEmailPr) => {
  const amount = pr.estimatedAmount == null
    ? null
    : pr.currency && !/^ngn$/i.test(String(pr.currency))
      ? `${String(pr.currency).toUpperCase()} ${Number(pr.estimatedAmount).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`
      : moneyNgn(Number(pr.estimatedAmount));
  return [
    { label: 'PR number', value: pr.prId },
    { label: 'Title', value: pr.title || '—' },
    ...(pr.requesterName ? [{ label: 'Requester', value: pr.requesterName }] : []),
    ...(pr.department ? [{ label: 'Department', value: pr.department }] : []),
    ...(pr.project ? [{ label: 'Project', value: pr.project }] : []),
    ...(pr.site || pr.location ? [{ label: 'Site / location', value: [pr.site, pr.location].filter(Boolean).join(' · ') }] : []),
    ...(amount ? [{ label: 'Estimate', value: amount }] : []),
    ...(pr.requiredDate ? [{ label: 'Required by', value: formatEmailDate(pr.requiredDate) }] : []),
    ...(pr.assignedBuyer ? [{ label: 'Assigned buyer', value: pr.assignedBuyer }] : []),
    ...(pr.currentWith ? [{ label: 'Current with', value: pr.currentWith }] : []),
    ...(pr.lineManagerName ? [{ label: 'Line manager', value: pr.lineManagerName }] : []),
  ];
};

export const purchaseRequisitionPortalUrl = (prId: string, baseUrl?: string | null) =>
  `${String(baseUrl || '').replace(/\/$/, '')}/procurement/purchase-requisitions?prId=${encodeURIComponent(prId)}`;

export const buildPurchaseRequisitionWorkflowEmail = (input: {
  event: PurchaseRequisitionEmailEvent;
  pr: PurchaseRequisitionEmailPr;
  recipientName: string;
  actorName?: string;
  intro: string;
  subject: string;
  headline: string;
  statusBadge?: string;
  note?: string;
  comment?: string;
  portalLink: string;
  baseUrl?: string | null;
}) => {
  const toneByEvent: Record<PurchaseRequisitionEmailEvent, 'info' | 'success' | 'warning' | 'danger'> = {
    submitted: 'warning',
    'line-manager-approved': 'success',
    'procurement-acknowledged': 'success',
    'assigned-buyer': 'info',
    returned: 'warning',
    rejected: 'danger',
    reminder: 'warning',
  };
  const actionLabelByEvent: Record<PurchaseRequisitionEmailEvent, string> = {
    submitted: 'Review purchase requisition',
    'line-manager-approved': 'Open purchase requisition',
    'procurement-acknowledged': 'Open purchase requisition',
    'assigned-buyer': 'Open assigned requisition',
    returned: 'Revise purchase requisition',
    rejected: 'Open purchase requisition',
    reminder: 'Approve purchase requisition',
  };
  const tone = toneByEvent[input.event];
  return withBrand({
    recipientName: input.recipientName,
    subject: input.subject,
    module: 'Procurement',
    headline: input.headline,
    intro: input.intro,
    tone,
    statusBadge: input.statusBadge || input.pr.status || undefined,
    details: [
      ...purchaseRequisitionDetails(input.pr),
      ...(input.actorName ? [{ label: 'Action by', value: input.actorName }] : []),
      ...(input.comment ? [{ label: 'Comment', value: input.comment }] : []),
    ],
    note: input.note,
    actions: [{
      href: input.portalLink,
      label: actionLabelByEvent[input.event],
      tone: tone === 'danger' ? 'danger' : tone === 'success' ? 'success' : 'primary',
    }],
    footerNote: 'Sign in to DLE Connect to review the full requisition, attachments, and approval history.',
  }, input.baseUrl);
};

export type SingleSourceJustificationEmailEvent =
  | 'submitted'
  | 'checked'
  | 'awaiting-md'
  | 'approved'
  | 'returned'
  | 'rejected'
  | 'reopened';

type SingleSourceJustificationEmailSsj = {
  ssjId: string;
  title: string;
  status?: string | null;
  prId?: string | null;
  requesterName?: string | null;
  department?: string | null;
  project?: string | null;
  site?: string | null;
  supplierName?: string | null;
  reasonCategory?: string | null;
  currency?: string | null;
  estimatedAmount?: number | null;
  currentWith?: string | null;
  lineManagerName?: string | null;
  mdName?: string | null;
};

const singleSourceJustificationDetails = (ssj: SingleSourceJustificationEmailSsj) => {
  const amount = ssj.estimatedAmount == null
    ? null
    : ssj.currency && !/^ngn$/i.test(String(ssj.currency))
      ? `${String(ssj.currency).toUpperCase()} ${Number(ssj.estimatedAmount).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`
      : moneyNgn(Number(ssj.estimatedAmount));
  return [
    { label: 'SSJ number', value: ssj.ssjId },
    { label: 'Title', value: ssj.title || '—' },
    ...(ssj.prId ? [{ label: 'Linked PR', value: ssj.prId }] : []),
    ...(ssj.requesterName ? [{ label: 'Requester', value: ssj.requesterName }] : []),
    ...(ssj.department ? [{ label: 'Department', value: ssj.department }] : []),
    ...(ssj.project ? [{ label: 'Project', value: ssj.project }] : []),
    ...(ssj.site ? [{ label: 'Site', value: ssj.site }] : []),
    ...(ssj.supplierName ? [{ label: 'Proposed supplier', value: ssj.supplierName }] : []),
    ...(ssj.reasonCategory ? [{ label: 'Reason', value: ssj.reasonCategory }] : []),
    ...(amount ? [{ label: 'Estimate', value: amount }] : []),
    ...(ssj.lineManagerName ? [{ label: 'Line manager', value: ssj.lineManagerName }] : []),
    ...(ssj.mdName ? [{ label: 'Managing Director', value: ssj.mdName }] : []),
    ...(ssj.currentWith ? [{ label: 'Current with', value: ssj.currentWith }] : []),
  ];
};

export const singleSourceJustificationPortalUrl = (ssjId: string, baseUrl?: string | null) =>
  `${String(baseUrl || '').replace(/\/$/, '')}/procurement/purchase-requisitions/single-sourced-justification?id=${encodeURIComponent(ssjId)}`;

export const buildSingleSourceJustificationWorkflowEmail = (input: {
  event: SingleSourceJustificationEmailEvent;
  ssj: SingleSourceJustificationEmailSsj;
  recipientName: string;
  actorName?: string;
  intro: string;
  subject: string;
  headline: string;
  statusBadge?: string;
  note?: string;
  comment?: string;
  portalLink: string;
  baseUrl?: string | null;
}) => {
  const toneByEvent: Record<SingleSourceJustificationEmailEvent, 'info' | 'success' | 'warning' | 'danger'> = {
    submitted: 'warning',
    checked: 'success',
    'awaiting-md': 'warning',
    approved: 'success',
    returned: 'warning',
    rejected: 'danger',
    reopened: 'warning',
  };
  const actionLabelByEvent: Record<SingleSourceJustificationEmailEvent, string> = {
    submitted: 'Check single sourced justification',
    checked: 'Open single sourced justification',
    'awaiting-md': 'Approve single sourced justification',
    approved: 'Open single sourced justification',
    returned: 'Revise single sourced justification',
    rejected: 'Open single sourced justification',
    reopened: 'Approve single sourced justification',
  };
  const tone = toneByEvent[input.event];
  return withBrand({
    recipientName: input.recipientName,
    subject: input.subject,
    module: 'Procurement',
    headline: input.headline,
    intro: input.intro,
    tone,
    statusBadge: input.statusBadge || input.ssj.status || undefined,
    details: [
      ...singleSourceJustificationDetails(input.ssj),
      ...(input.actorName ? [{ label: 'Action by', value: input.actorName }] : []),
      ...(input.comment ? [{ label: 'Comment', value: input.comment }] : []),
    ],
    note: input.note,
    actions: [{
      href: input.portalLink,
      label: actionLabelByEvent[input.event],
      tone: tone === 'danger' ? 'danger' : tone === 'success' ? 'success' : 'primary',
    }],
    footerNote: 'Sign in to DLE Connect to review the full justification, linked requisition, and approval history.',
  }, input.baseUrl);
};

export type CompetitiveBidEvaluationEmailEvent =
  | 'submitted'
  | 'awaiting-approval'
  | 'approved'
  | 'rejected';

type CompetitiveBidEvaluationEmailCbe = {
  cbeId: string;
  title: string;
  status?: string | null;
  prId?: string | null;
  project?: string | null;
  department?: string | null;
  buyerName?: string | null;
  currency?: string | null;
  recommendedName?: string | null;
  currentWith?: string | null;
};

const competitiveBidEvaluationDetails = (cbe: CompetitiveBidEvaluationEmailCbe) => [
  { label: 'CBE number', value: cbe.cbeId },
  { label: 'Title', value: cbe.title || '—' },
  ...(cbe.prId ? [{ label: 'Linked PR', value: cbe.prId }] : []),
  ...(cbe.department ? [{ label: 'Department', value: cbe.department }] : []),
  ...(cbe.project ? [{ label: 'Project', value: cbe.project }] : []),
  ...(cbe.buyerName ? [{ label: 'Buyer', value: cbe.buyerName }] : []),
  ...(cbe.recommendedName ? [{ label: 'Recommended supplier', value: cbe.recommendedName }] : []),
  ...(cbe.currency ? [{ label: 'Currency', value: String(cbe.currency).toUpperCase() }] : []),
  ...(cbe.currentWith ? [{ label: 'Current with', value: cbe.currentWith }] : []),
];

export const competitiveBidEvaluationPortalUrl = (cbeId: string, baseUrl?: string | null) =>
  `${String(baseUrl || '').replace(/\/$/, '')}/procurement/cbe/${encodeURIComponent(cbeId)}`;

export const buildCompetitiveBidEvaluationWorkflowEmail = (input: {
  event: CompetitiveBidEvaluationEmailEvent;
  cbe: CompetitiveBidEvaluationEmailCbe;
  recipientName: string;
  actorName?: string;
  intro: string;
  subject: string;
  headline: string;
  statusBadge?: string;
  note?: string;
  comment?: string;
  portalLink: string;
  baseUrl?: string | null;
}) => {
  const toneByEvent: Record<CompetitiveBidEvaluationEmailEvent, 'info' | 'success' | 'warning' | 'danger'> = {
    submitted: 'info',
    'awaiting-approval': 'warning',
    approved: 'success',
    rejected: 'danger',
  };
  const actionLabelByEvent: Record<CompetitiveBidEvaluationEmailEvent, string> = {
    submitted: 'Open competitive bid evaluation',
    'awaiting-approval': 'Review competitive bid evaluation',
    approved: 'Open competitive bid evaluation',
    rejected: 'Open competitive bid evaluation',
  };
  const tone = toneByEvent[input.event];
  return withBrand({
    recipientName: input.recipientName,
    subject: input.subject,
    module: 'Procurement',
    headline: input.headline,
    intro: input.intro,
    tone,
    statusBadge: input.statusBadge || input.cbe.status || undefined,
    details: [
      ...competitiveBidEvaluationDetails(input.cbe),
      ...(input.actorName ? [{ label: 'Action by', value: input.actorName }] : []),
      ...(input.comment ? [{ label: 'Comment', value: input.comment }] : []),
    ],
    note: input.note,
    actions: [{
      href: input.portalLink,
      label: actionLabelByEvent[input.event],
      tone: tone === 'danger' ? 'danger' : tone === 'success' ? 'success' : 'primary',
    }],
    footerNote: 'Sign in to DLE Connect to review the bid comparison, technical evaluation, and approval history.',
  }, input.baseUrl);
};
