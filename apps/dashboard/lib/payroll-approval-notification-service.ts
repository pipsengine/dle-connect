import { readUsers, syncPortalMailboxForEmployee } from '@/lib/auth/auth-store';
import type { SessionPayload } from '@/lib/auth/session';
import { createEnterpriseNotification } from '@/lib/enterprise-notifications-store';
import {
  resolveEmployeeMailbox,
  sendPayrollApprovalRequestEmail,
  sendPayrollApprovalsResetEmail,
  sendPayrollFullyApprovedEmail,
  sendPayrollRejectedEmail,
  sendPayrollReleasedEmail,
  sendPayrollRevisionRequestedEmail,
  sendPayrollStageApprovedEmail,
  sendPayrollSubmittedEmail,
} from '@/lib/mail-service';
import {
  createPayrollEmailActionToken,
  payrollApprovalWorkspaceUrl,
  payrollAuthorizePageUrl,
  payrollBankFinanceWorkspaceUrl,
  payrollBankScheduleDownloadUrl,
} from '@/lib/payroll-email-action-token';
import {
  getCurrentPayrollApprovalStage,
  PAYROLL_APPROVAL_STAGES,
  type PayrollApprovalSignoff,
  type PayrollApprovalStageId,
} from '@/lib/payroll-approval-workflow';
import {
  PAYROLL_ACTING_FINANCE_MANAGER_CODES,
  PAYROLL_NAMED_CFO_CODES,
  PAYROLL_NAMED_HR_MANAGER_CODES,
  PAYROLL_NAMED_MD_CEO_CODES,
  findNamedHrManager,
  isNamedHrManagerIdentity,
} from '@/lib/payroll-acting-approvers';
import { isProtectedGlobalSuperAdminIdentity } from '@/lib/auth/protected-global-admin';
import type { UnifiedPayrollRun } from '@/lib/payroll-run-store';
import type { PayrollSessionRole } from '@/lib/payroll-session';

const compact = (value: unknown) => String(value || '').trim();
const lower = (value: unknown) => compact(value).toLowerCase();

const STAGE_ROLE_PATTERNS: Record<Exclude<PayrollApprovalStageId, 'payroll-officer'>, RegExp[]> = {
  'hr-manager': [/hr manager/i, /hr director/i],
  'finance-manager': [/finance manager/i, /finance controller/i, /finance payroll reviewer/i],
  cfo: [/\bcfo\b/i, /chief financial/i],
  'md-ceo': [/\bmanaging director\b/i, /\bchief executive officer\b/i],
};

const STAGE_JOB_TITLE_PATTERNS: Partial<Record<Exclude<PayrollApprovalStageId, 'payroll-officer'>, RegExp[]>> = {
  'hr-manager': [/hr manager/i, /head of human resources/i, /head of hr\b/i],
  'finance-manager': [/finance manager/i, /financial controller/i],
  cfo: [/\bcfo\b/i, /chief financial officer/i],
  // Avoid matching "PA to MD/CEO", Executive Director as a bundled admin role, and similar titles.
  'md-ceo': [/managing director/i, /chief executive officer/i],
};

const PLATFORM_ADMIN_ROLE = /super administrator|system administrator|application administrator/i;

const STAGE_NAMED_CODES: Partial<Record<Exclude<PayrollApprovalStageId, 'payroll-officer'>, readonly string[]>> = {
  'hr-manager': PAYROLL_NAMED_HR_MANAGER_CODES,
  'finance-manager': PAYROLL_ACTING_FINANCE_MANAGER_CODES,
  cfo: PAYROLL_NAMED_CFO_CODES,
  'md-ceo': PAYROLL_NAMED_MD_CEO_CODES,
};

const NEXT_STAGE_LABEL: Partial<Record<PayrollApprovalStageId, string>> = {
  'payroll-officer': 'HR Manager approval',
  'hr-manager': 'Finance Manager approval',
  'finance-manager': 'CFO approval',
  cfo: 'MD / CEO approval',
};

type ApproverRecipient = {
  id: string;
  username: string;
  fullName: string;
  email: string;
  roles: string[];
};

const runSummary = (run: UnifiedPayrollRun) => ({
  periodLabel: run.periodLabel,
  grossPay: run.grossPay,
  netPay: run.netPay,
  employeeCount: run.employeeCount,
});

const systemSessionFor = (recipient: ApproverRecipient): SessionPayload => ({
  sub: recipient.id,
  username: recipient.username,
  fullName: recipient.fullName,
  employeeCode: recipient.username,
  roles: recipient.roles,
  permissions: [],
  status: 'Active',
  firstLoginRequired: false,
  passwordResetRequired: false,
  iat: Math.floor(Date.now() / 1000),
  exp: Math.floor(Date.now() / 1000) + 3600,
});

export const userMatchesPayrollApproverStage = (
  user: { id?: string; username?: string; employeeCode?: string; employeeId?: string; fullName?: string; roles?: string[]; jobTitle?: string; status?: string; isGlobalAdmin?: boolean },
  stageId: PayrollApprovalStageId,
) => {
  if (stageId === 'payroll-officer') return false;
  if (compact(user.status) && compact(user.status) !== 'Active') return false;
  if (stageId === 'hr-manager') {
    return isNamedHrManagerIdentity({
      employeeCode: user.employeeCode,
      employeeId: user.employeeId,
      username: user.username,
      fullName: user.fullName,
    });
  }
  const code = compact(user.employeeCode || user.employeeId || user.username).toUpperCase();
  const namedCodes = STAGE_NAMED_CODES[stageId] || [];
  if (code && namedCodes.some((item) => item === code)) return true;

  const jobTitle = compact(user.jobTitle);
  const jobPatterns = STAGE_JOB_TITLE_PATTERNS[stageId] || [];
  if (jobTitle && jobPatterns.some((pattern) => pattern.test(jobTitle))) return true;

  if (user.isGlobalAdmin || isProtectedGlobalSuperAdminIdentity(user) || (user.roles || []).some((role) => PLATFORM_ADMIN_ROLE.test(role))) {
    return false;
  }

  const roleText = (user.roles || []).join(' ');
  return (STAGE_ROLE_PATTERNS[stageId] || []).some((pattern) => pattern.test(roleText));
};

export const resolvePayrollApproverRecipients = async (stageId: PayrollApprovalStageId): Promise<ApproverRecipient[]> => {
  if (stageId === 'payroll-officer') return [];
  const users = await readUsers();
  let matches = users.filter((user) => userMatchesPayrollApproverStage(user, stageId));
  if (stageId === 'hr-manager' && !matches.length) {
    const { readDirectoryEmployees } = await import('@/lib/payroll-employee-source');
    const directory = await readDirectoryEmployees().catch(() => ({ employees: [] }));
    const named = findNamedHrManager(directory.employees || []);
    const code = compact(named?.employeeCode || named?.employeeId);
    if (named && code) {
      const email = await resolveEmployeeMailbox({
        employeeCode: code,
        employeeId: named.employeeId || code,
        fullName: named.fullName,
        officialEmail: named.officialEmail,
        email: named.email,
      } as never);
      if (email) {
        return [{
          id: code,
          username: code,
          fullName: compact(named.fullName) || 'HR Manager',
          email,
          roles: ['HR Manager'],
        }];
      }
    }
  }
  const withEmail = [];
  for (const user of matches) {
    let email = compact(user.email);
    if (!email) {
      const employeeCode = compact(user.employeeCode || user.username);
      email = await resolveEmployeeMailbox({
        employeeCode,
        employeeId: user.employeeId || employeeCode,
        fullName: user.fullName,
        officialEmail: user.email,
      } as never);
      if (email && employeeCode) {
        await syncPortalMailboxForEmployee(employeeCode, email).catch(() => undefined);
      }
    }
    if (!email) continue;
    withEmail.push({
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      email,
      roles: user.roles,
    });
  }

  // Deduplicate by email.
  const seen = new Set<string>();
  const unique = withEmail.filter((user) => {
    const key = lower(user.email);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  if (unique.length) return unique;

  const fallbackRole: Record<Exclude<PayrollApprovalStageId, 'payroll-officer'>, PayrollSessionRole> = {
    'hr-manager': 'HR Manager',
    'finance-manager': 'Finance Manager',
    cfo: 'CFO',
    'md-ceo': 'Executive Director',
  };
  return [{
    id: `role-${stageId}`,
    username: fallbackRole[stageId],
    fullName: fallbackRole[stageId],
    email: compact(process.env[`PAYROLL_${stageId.toUpperCase().replace(/-/g, '_')}_EMAIL`] || process.env.PAYROLL_APPROVAL_FALLBACK_EMAIL || ''),
    roles: [fallbackRole[stageId]],
  }].filter((item) => item.email);
};

export const resolvePayrollOfficerRecipients = async (run: UnifiedPayrollRun): Promise<ApproverRecipient[]> => {
  const users = await readUsers();
  const officers = users
    .filter((user) => user.roles.some((role) => /payroll officer|payroll supervisor/i.test(role)) && compact(user.email))
    .map((user) => ({
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      email: compact(user.email),
      roles: user.roles,
    }));
  if (officers.length) return officers;

  const submitter = users.find((user) =>
    lower(user.fullName) === lower(run.submittedBy)
    || lower(user.username) === lower(run.submittedBy)
    || lower(user.fullName) === lower(run.createdBy),
  );
  if (submitter?.email) {
    return [{
      id: submitter.id,
      username: submitter.username,
      fullName: submitter.fullName,
      email: compact(submitter.email),
      roles: submitter.roles,
    }];
  }

  const fallback = compact(process.env.PAYROLL_APPROVAL_FALLBACK_EMAIL);
  return fallback ? [{
    id: 'payroll-officer-fallback',
    username: 'Payroll Officer',
    fullName: 'Payroll Officer',
    email: fallback,
    roles: ['Payroll Officer'],
  }] : [];
};

const FINANCE_HR_ROLE_PATTERNS = [
  /finance manager/i,
  /finance controller/i,
  /finance payroll reviewer/i,
  /\bcfo\b/i,
  /chief financial/i,
  /treasury/i,
  /accountant/i,
  /hr manager/i,
  /hr director/i,
  /payroll officer/i,
  /payroll supervisor/i,
];

export const resolvePayrollFinanceHrRecipients = async (): Promise<ApproverRecipient[]> => {
  const users = await readUsers();
  const seen = new Set<string>();
  const recipients = users
    .filter((user) => user.roles.some((role) => FINANCE_HR_ROLE_PATTERNS.some((pattern) => pattern.test(role))))
    .map((user) => ({
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      email: compact(user.email),
      roles: user.roles,
    }))
    .filter((user) => user.email)
    .filter((user) => {
      const key = lower(user.email);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  if (recipients.length) return recipients;

  const fallback = compact(process.env.PAYROLL_FINANCE_HR_NOTIFICATION_EMAIL || process.env.PAYROLL_APPROVAL_FALLBACK_EMAIL);
  return fallback ? [{
    id: 'finance-hr-fallback',
    username: 'Finance HR',
    fullName: 'Finance / HR Team',
    email: fallback,
    roles: ['Finance Manager', 'HR Manager'],
  }] : [];
};

export const sessionMatchesPayrollToken = async (session: SessionPayload, payload: { recipientEmail: string; recipientUsername: string }) => {
  if (session.isGlobalAdmin) return true;
  const users = await readUsers();
  const user = users.find((item) => item.id === session.sub || item.username === session.username);
  const tokenEmail = lower(payload.recipientEmail);
  const tokenUsername = lower(payload.recipientUsername);
  return lower(user?.email) === tokenEmail
    || lower(session.username) === tokenUsername
    || lower(user?.username) === tokenUsername;
};

export const notifyPayrollApprovalStage = async (input: {
  run: UnifiedPayrollRun;
  stageId: PayrollApprovalStageId;
  actor?: string;
  baseUrl?: string | null;
}) => {
  const stage = PAYROLL_APPROVAL_STAGES.find((item) => item.id === input.stageId);
  if (!stage || input.stageId === 'payroll-officer') return { notified: 0, emailed: 0 };

  const recipients = await resolvePayrollApproverRecipients(input.stageId);
  let notified = 0;
  let emailed = 0;
  const workspaceUrl = payrollApprovalWorkspaceUrl(input.run.period, input.baseUrl);

  for (const recipient of recipients) {
    const approveToken = createPayrollEmailActionToken({
      runId: input.run.id,
      period: input.run.period,
      stageId: input.stageId,
      decision: 'approve',
      recipientEmail: recipient.email,
      recipientUsername: recipient.username,
    });
    const rejectToken = createPayrollEmailActionToken({
      runId: input.run.id,
      period: input.run.period,
      stageId: input.stageId,
      decision: 'reject',
      recipientEmail: recipient.email,
      recipientUsername: recipient.username,
    });

    const authorizeApproveUrl = payrollAuthorizePageUrl(approveToken, input.baseUrl);
    const authorizeRejectUrl = payrollAuthorizePageUrl(rejectToken, input.baseUrl);

    const isUsd = input.run.scheduleId === 'dle-usd'
      || /-usd$/i.test(String(input.run.id || ''))
      || /\bUSD\b/i.test(String(input.run.periodLabel || ''));
    const fmtAmount = (value: number) => (
      isUsd
        ? `$${Number(value || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : `₦${Number(value || 0).toLocaleString('en-NG')}`
    );

    await createEnterpriseNotification(systemSessionFor(recipient), {
      kind: 'Approval',
      module: 'Payroll Management',
      title: `Payroll approval required — ${input.run.periodLabel}`,
      body: `${stage.title} review is required for ${input.run.periodLabel}. Gross ${fmtAmount(input.run.grossPay)}, Net ${fmtAmount(input.run.netPay)}, ${input.run.employeeCount} employees. Approvals are pack-specific (Salaries vs Wages).`,
      severity: 'warning',
      href: authorizeApproveUrl,
      actor: input.actor || 'Payroll Workflow',
      channels: ['In-App', 'Email'],
      recipientRoles: [],
      recipientEmployeeCode: recipient.username,
      metadata: {
        runId: input.run.id,
        period: input.run.period,
        pack: input.run.pack || '',
        stageId: input.stageId,
        audience: 'named-recipient',
      },
    });
    notified += 1;

    const mail = await sendPayrollApprovalRequestEmail({
      recipient,
      run: input.run,
      stageTitle: stage.title,
      stageId: input.stageId,
      approveUrl: authorizeApproveUrl,
      rejectUrl: authorizeRejectUrl,
      workspaceUrl,
      baseUrl: input.baseUrl,
    });
    if (mail.sent) emailed += 1;
  }

  return { notified, emailed };
};

export const notifyNextPayrollApprovalStage = async (input: {
  run: UnifiedPayrollRun;
  actor?: string;
  baseUrl?: string | null;
}) => {
  const stage = getCurrentPayrollApprovalStage(input.run);
  if (!stage || stage.id === 'payroll-officer') return { notified: 0, emailed: 0 };
  return notifyPayrollApprovalStage({ ...input, stageId: stage.id });
};

export const notifyPayrollSubmitted = async (input: {
  run: UnifiedPayrollRun;
  actor?: string;
  baseUrl?: string | null;
}) => {
  const recipients = await resolvePayrollOfficerRecipients(input.run);
  const workspaceUrl = payrollApprovalWorkspaceUrl(input.run.period, input.baseUrl);
  let emailed = 0;
  for (const recipient of recipients) {
    const mail = await sendPayrollSubmittedEmail({
      recipient,
      run: input.run,
      actorName: input.actor,
      workspaceUrl,
      baseUrl: input.baseUrl,
    });
    if (mail.sent) emailed += 1;
  }
  return { emailed };
};

export const notifyPayrollStageCompleted = async (input: {
  run: UnifiedPayrollRun;
  completedStageId: PayrollApprovalStageId;
  actor: string;
  baseUrl?: string | null;
}) => {
  const stage = PAYROLL_APPROVAL_STAGES.find((item) => item.id === input.completedStageId);
  if (!stage) return { emailed: 0 };
  const recipients = await resolvePayrollOfficerRecipients(input.run);
  const workspaceUrl = payrollApprovalWorkspaceUrl(input.run.period, input.baseUrl);
  const nextStage = NEXT_STAGE_LABEL[input.completedStageId] || 'next approval stage';
  let emailed = 0;
  for (const recipient of recipients) {
    const mail = await sendPayrollStageApprovedEmail({
      recipient,
      run: input.run,
      completedStage: stage.title,
      nextStage,
      actorName: input.actor,
      workspaceUrl,
      baseUrl: input.baseUrl,
    });
    if (mail.sent) emailed += 1;
  }
  return { emailed };
};

export const notifyPayrollFullyApproved = async (input: {
  run: UnifiedPayrollRun;
  actor: string;
  baseUrl?: string | null;
}) => {
  const [officers, financeHr] = await Promise.all([
    resolvePayrollOfficerRecipients(input.run),
    resolvePayrollFinanceHrRecipients(),
  ]);
  const recipients = Array.from(
    new Map(
      [...officers, ...financeHr]
        .filter((recipient) => recipient.email)
        .map((recipient) => [lower(recipient.email), recipient]),
    ).values(),
  );
  const workspaceUrl = payrollApprovalWorkspaceUrl(input.run.period, input.baseUrl);
  const bankFinanceUrl = payrollBankFinanceWorkspaceUrl(input.run.period, input.baseUrl);
  const bankScheduleDownloadUrl = payrollBankScheduleDownloadUrl(input.run.period, input.baseUrl);
  let notified = 0;
  let emailed = 0;

  for (const recipient of recipients) {
    await createEnterpriseNotification(systemSessionFor(recipient), {
      kind: 'Approval',
      module: 'Payroll Management',
      title: `Payroll fully approved — ${input.run.periodLabel}`,
      body: `Final approval is complete for ${input.run.periodLabel}. Download the bank schedule or open Bank & Finance to process payments.`,
      severity: 'success',
      href: bankScheduleDownloadUrl,
      actor: input.actor || 'Payroll Workflow',
      channels: ['In-App', 'Email'],
      recipientRoles: [],
      recipientEmployeeCode: recipient.username,
      metadata: {
        runId: input.run.id,
        period: input.run.period,
        bankScheduleDownloadUrl,
        audience: 'named-recipient',
      },
    });
    notified += 1;

    const mail = await sendPayrollFullyApprovedEmail({
      recipient,
      run: input.run,
      actorName: input.actor,
      workspaceUrl,
      bankFinanceUrl,
      bankScheduleDownloadUrl,
      baseUrl: input.baseUrl,
    });
    if (mail.sent) emailed += 1;
  }

  return { notified, emailed };
};

export const notifyPayrollRejected = async (input: {
  run: UnifiedPayrollRun;
  actor?: string;
  reason?: string;
  baseUrl?: string | null;
}) => {
  const recipients = await resolvePayrollOfficerRecipients(input.run);
  const workspaceUrl = payrollApprovalWorkspaceUrl(input.run.period, input.baseUrl);
  let emailed = 0;
  for (const recipient of recipients) {
    const mail = await sendPayrollRejectedEmail({
      recipient,
      run: input.run,
      actorName: input.actor,
      reason: input.reason,
      workspaceUrl,
      baseUrl: input.baseUrl,
    });
    if (mail.sent) emailed += 1;
  }
  return { emailed };
};

export const notifyPayrollRevisionRequested = async (input: {
  run: UnifiedPayrollRun;
  actor?: string;
  reason?: string;
  baseUrl?: string | null;
}) => {
  const recipients = await resolvePayrollOfficerRecipients(input.run);
  const workspaceUrl = payrollApprovalWorkspaceUrl(input.run.period, input.baseUrl);
  let emailed = 0;
  for (const recipient of recipients) {
    const mail = await sendPayrollRevisionRequestedEmail({
      recipient,
      run: input.run,
      actorName: input.actor,
      reason: input.reason,
      workspaceUrl,
      baseUrl: input.baseUrl,
    });
    if (mail.sent) emailed += 1;
  }
  return { emailed };
};

export const notifyPayrollApprovalsReset = async (input: {
  run: UnifiedPayrollRun;
  actor: string;
  reason: string;
  previousStatus: string;
  affected: PayrollApprovalSignoff[];
  baseUrl?: string | null;
}) => {
  const [officers, ...stageRecipients] = await Promise.all([
    resolvePayrollOfficerRecipients(input.run),
    ...input.affected.map((item) => resolvePayrollApproverRecipients(item.stageId)),
  ]);
  const recipients = Array.from(
    new Map(
      [...stageRecipients.flat(), ...officers]
        .filter((recipient) => recipient.email)
        .map((recipient) => [lower(recipient.email), recipient]),
    ).values(),
  );
  const clearedSignoffs = input.affected.map((item) => (
    item.signedBy ? `${item.title}: approved by ${item.signedBy}` : `${item.title}: approval request withdrawn`
  ));
  const workspaceUrl = payrollApprovalWorkspaceUrl(input.run.period, input.baseUrl);
  let notified = 0;
  let emailed = 0;

  for (const recipient of recipients) {
    await createEnterpriseNotification(systemSessionFor(recipient), {
      kind: 'Approval',
      module: 'Payroll Management',
      title: `Payroll re-run, approvals cleared — ${input.run.periodLabel}`,
      body: `${input.actor} re-ran ${input.run.periodLabel} while it was ${input.previousStatus}. All approvals were cleared and it must be resubmitted. Reason: ${input.reason}`,
      severity: 'warning',
      href: workspaceUrl,
      actor: input.actor,
      channels: ['In-App', 'Email'],
      recipientRoles: [],
      recipientEmployeeCode: recipient.username,
      metadata: {
        runId: input.run.id,
        period: input.run.period,
        pack: input.run.pack || '',
        audience: 'named-recipient',
      },
    });
    notified += 1;

    const mail = await sendPayrollApprovalsResetEmail({
      recipient,
      run: input.run,
      actorName: input.actor,
      reason: input.reason,
      previousStatus: input.previousStatus,
      clearedSignoffs,
      workspaceUrl,
      baseUrl: input.baseUrl,
    });
    if (mail.sent) emailed += 1;
  }

  return { notified, emailed };
};

export const notifyPayrollReleased = async (input: {
  run: UnifiedPayrollRun;
  actor: string;
  baseUrl?: string | null;
}) => {
  const recipients = await resolvePayrollOfficerRecipients(input.run);
  const workspaceUrl = `${payrollApprovalWorkspaceUrl(input.run.period, input.baseUrl).replace('/payroll-approval', '/payroll-management')}?period=${encodeURIComponent(input.run.period)}`;
  let emailed = 0;
  for (const recipient of recipients) {
    const mail = await sendPayrollReleasedEmail({
      recipient,
      run: input.run,
      actorName: input.actor,
      workspaceUrl,
      baseUrl: input.baseUrl,
    });
    if (mail.sent) emailed += 1;
  }
  return { emailed };
};

export const notifyPayrollClarificationComment = async (input: {
  period: string;
  periodLabel?: string;
  actorName: string;
  actorCode: string;
  comment: string;
  run?: UnifiedPayrollRun | null;
  baseUrl?: string | null;
}) => {
  const run = input.run || null;
  const stage = getCurrentPayrollApprovalStage(run);
  const actorKey = lower(input.actorCode || input.actorName);
  const officerRecipients = run ? await resolvePayrollOfficerRecipients(run) : [];
  const stageRecipients = stage && stage.id !== 'payroll-officer'
    ? await resolvePayrollApproverRecipients(stage.id)
    : [];
  const actorIsOfficer = officerRecipients.some((recipient) =>
    lower(recipient.username) === actorKey || lower(recipient.fullName) === actorKey
  );
  const targets = actorIsOfficer && stageRecipients.length
    ? stageRecipients
    : [...officerRecipients, ...stageRecipients];
  const seen = new Set<string>();
  const unique = targets.filter((recipient) => {
    const key = lower(recipient.email || recipient.username || recipient.id);
    if (!key || seen.has(key)) return false;
    if (actorKey && (lower(recipient.username) === actorKey || lower(recipient.fullName) === actorKey)) return false;
    seen.add(key);
    return true;
  });
  if (!unique.length) return { notified: 0 };

  const periodLabel = compact(input.periodLabel) || compact(run?.periodLabel) || input.period;
  const href = `${payrollApprovalWorkspaceUrl(input.period, input.baseUrl)}#payroll-comments`;
  const preview = compact(input.comment).slice(0, 280);
  let notified = 0;
  for (const recipient of unique) {
    await createEnterpriseNotification(systemSessionFor(recipient), {
      kind: 'Message',
      module: 'Payroll Management',
      title: `Payroll comment — ${periodLabel}`,
      body: `${input.actorName} commented on ${periodLabel}: ${preview}`,
      severity: 'info',
      href,
      actor: input.actorName,
      channels: ['In-App'],
      recipientRoles: [],
      recipientEmployeeCode: recipient.username,
      metadata: {
        period: input.period,
        event: 'clarification-comment',
        runId: run?.id || '',
        audience: 'named-recipient',
      },
    });
    notified += 1;
  }
  return { notified };
};

const PAYROLL_FLOW_STAGES: Exclude<PayrollApprovalStageId, 'payroll-officer'>[] = [
  'hr-manager',
  'finance-manager',
  'cfo',
  'md-ceo',
];

export const listPayrollApprovalFlowRecipientCodes = async () => {
  const codes = new Set<string>([
    ...PAYROLL_NAMED_MD_CEO_CODES,
    ...PAYROLL_NAMED_CFO_CODES,
    ...PAYROLL_ACTING_FINANCE_MANAGER_CODES,
  ].map((code) => compact(code).toUpperCase()).filter(Boolean));

  for (const stage of PAYROLL_FLOW_STAGES) {
    for (const recipient of await resolvePayrollApproverRecipients(stage)) {
      const code = compact(recipient.username).toUpperCase();
      if (code) codes.add(code);
    }
  }

  const users = await readUsers();
  for (const user of users) {
    if (user.isGlobalAdmin || isProtectedGlobalSuperAdminIdentity(user) || user.roles.some((role) => PLATFORM_ADMIN_ROLE.test(role))) {
      continue;
    }
    if (!user.roles.some((role) => /payroll officer|payroll supervisor/i.test(role))) continue;
    const code = compact(user.employeeCode || user.employeeId || user.username).toUpperCase();
    if (code) codes.add(code);
  }
  return codes;
};

export const repairPayrollApprovalNotificationPrivacy = async () => {
  const { purgeLeakedPayrollApprovalNotifications } = await import('@/lib/enterprise-notifications-store');
  const allowed = await listPayrollApprovalFlowRecipientCodes();
  return purgeLeakedPayrollApprovalNotifications(allowed);
};
