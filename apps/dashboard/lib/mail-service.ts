import { buildEmailBrandLogoAttachment } from '@/lib/email-brand-assets';
import nodemailer from 'nodemailer';
import { readUsers, syncPortalMailboxForEmployee } from '@/lib/auth/auth-store';
import { readEmployeeMailboxFromDb, type DleEmployeeDirectoryRow } from '@/lib/dle-enterprise-db';
import type { LeaveEmailApproverKind } from '@/lib/leave-email-action-token';
import type { EssLeaveRequest } from '@/lib/leave-workflow-service';
import {
  graphMailConfigured,
  sendGraphMail,
  verifyGraphMailConnection,
} from '@/lib/microsoft-graph-mail';
import {
  buildDleTestEmail,
  buildFleetTripAllocationEmail,
  buildFleetTripStatusEmail,
  buildFleetTripSupervisorRequestEmail,
  buildLeaveApprovalRequestEmail,
  buildLeaveRelieverEmail,
  buildLeaveWorkflowEmail,
  buildOvertimeApprovalRequestEmail,
  buildOvertimeApprovedEmail,
  buildOvertimeRejectedEmail,
  buildPasswordResetEmail,
  buildProfileUpdateApprovalRequestEmail,
  buildProfileUpdateDecisionEmail,
  buildPaymentApprovalRequestEmail,
  buildPaymentDecisionEmail,
  buildTreasuryPaymentReadyEmail,
  buildExitClearanceApprovalRequestEmail,
  buildExitClearanceSectionDecisionEmail,
  buildExitClearanceFinalReadyEmail,
  buildPayrollApprovalRequestEmail,
  buildPayrollApprovalsResetEmail,
  buildPayrollFullyApprovedEmail,
  buildPayrollRejectedEmail,
  buildPayrollReleasedEmail,
  buildPayrollRevisionRequestedEmail,
  buildPayrollStageApprovedEmail,
  buildPayrollSubmittedEmail,
  buildTimesheetApprovalRequestEmail,
  buildCrewRemovalApprovalEmail,
  buildTelephoneAllowanceWorkflowEmail,
  buildInternshipReviewTaskEmail,
  buildFinalSettlementApprovalEmail,
  employeeDisplayName,
  leaveApprovalLinks,
  type LeaveEmailEvent,
} from '@/lib/workflow-email-builders';
import { leavePortalUrl } from '@/lib/leave-email-action-token';
import type { PayrollApprovalStageId } from '@/lib/payroll-approval-workflow';
import { resolveWorkflowLinkOrigin } from '@/lib/public-app-url';
import { employeeCodeFromReference } from '@/lib/reporting-manager-match';
import { normalizePayrollMatchKey } from '@/lib/sage-people-payroll-store';

type MailProvider = 'graph' | 'smtp';

export type MailSendResult = {
  sent: boolean;
  reason?: string;
  messageId?: string;
  provider?: MailProvider;
};

const compact = (value: unknown) => String(value || '').trim();

const smtpConfigured = () => Boolean(
  process.env.DLE_SMTP_HOST
  && process.env.DLE_SMTP_FROM
  && (process.env.DLE_SMTP_USER ? process.env.DLE_SMTP_PASSWORD && !/^YOUR_/i.test(process.env.DLE_SMTP_PASSWORD) : true),
);

export const resolveMailProvider = (): MailProvider | null => {
  const preference = compact(process.env.DLE_MAIL_PROVIDER).toLowerCase();
  if (preference === 'graph') return graphMailConfigured() ? 'graph' : null;
  if (preference === 'smtp') return smtpConfigured() ? 'smtp' : null;
  if (graphMailConfigured()) return 'graph';
  if (smtpConfigured()) return 'smtp';
  return null;
};

const createSmtpTransport = () => {
  const host = process.env.DLE_SMTP_HOST!;
  const port = Number(process.env.DLE_SMTP_PORT || 587);
  const user = process.env.DLE_SMTP_USER || '';
  const pass = process.env.DLE_SMTP_PASSWORD || '';
  const secure = String(process.env.DLE_SMTP_SECURE || 'false') === 'true';
  const useStartTls = port === 587 && !secure;

  return nodemailer.createTransport({
    host,
    port,
    secure,
    requireTLS: useStartTls || String(process.env.DLE_SMTP_REQUIRE_TLS || 'true') === 'true',
    auth: user ? { user, pass } : undefined,
    tls: { minVersion: 'TLSv1.2' },
    connectionTimeout: Number(process.env.DLE_SMTP_CONNECTION_TIMEOUT_MS || 10000),
    greetingTimeout: Number(process.env.DLE_SMTP_GREETING_TIMEOUT_MS || 10000),
    socketTimeout: Number(process.env.DLE_SMTP_SOCKET_TIMEOUT_MS || 15000),
  });
};

/** Strip leading placeholder punctuation (e.g. "-" from empty profile edit fields) and validate shape. */
export const normalizeMailboxAddress = (value: unknown) => {
  let email = compact(value).toLowerCase();
  if (!email) return '';
  email = email.replace(/^[^a-z0-9]+/i, '');
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)) return '';
  return email;
};

export const employeeEmailAddress = (employee?: DleEmployeeDirectoryRow | null) =>
  normalizeMailboxAddress(employee?.officialEmail || employee?.email || employee?.personalEmail);

export const resolveEmployeeMailbox = async (employee?: DleEmployeeDirectoryRow | null) => {
  const direct = employeeEmailAddress(employee);
  if (direct) return direct;
  if (!employee) return '';
  const codes = [...new Set([
    compact(employee.employeeCode),
    compact(employee.employeeId),
    compact(employee.sourceEmployeeId),
    employeeCodeFromReference(compact(employee.employeeCode || employee.employeeId || employee.sourceEmployeeId)),
  ].filter(Boolean))];
  if (!codes.length) return '';
  for (const code of codes) {
    const fromDb = normalizeMailboxAddress(await readEmployeeMailboxFromDb(code).catch(() => ''));
    if (fromDb) {
      await syncPortalMailboxForEmployee(code, fromDb).catch(() => undefined);
      return fromDb;
    }
  }
  const users = await readUsers();
  const lookup = new Set(codes.flatMap((code) => {
    const upper = code.toUpperCase();
    const payroll = normalizePayrollMatchKey(code);
    const embedded = employeeCodeFromReference(code);
    return [upper, payroll, embedded, normalizePayrollMatchKey(embedded)].filter(Boolean);
  }));
  const match = users.find((user) =>
    [user.employeeCode, user.employeeId, user.username]
      .map((value) => compact(value).toUpperCase())
      .some((value) => lookup.has(value) || lookup.has(normalizePayrollMatchKey(value)) || lookup.has(employeeCodeFromReference(value))),
  );
  return normalizeMailboxAddress(match?.email);
};

export const sendTransactionalEmail = async (input: {
  to: string;
  cc?: string;
  subject: string;
  text: string;
  html?: string;
  fileAttachments?: Array<{ filename: string; contentType?: string; content: Buffer | string }>;
  inlineAttachments?: Array<{ filename: string; contentType?: string; content: Buffer; cid: string }>;
}): Promise<MailSendResult> => {
  const to = compact(input.to);
  if (!to) return { sent: false, reason: 'No recipient email.' };

  const provider = resolveMailProvider();
  if (!provider) {
    console.info('[mail-service] No mail provider configured. Email skipped.', { to, subject: input.subject });
    return { sent: false, reason: 'Mail provider not configured.' };
  }

  const replyTo = compact(process.env.DLE_SMTP_REPLY_TO) || undefined;
  const logoAttachment = input.html ? await buildEmailBrandLogoAttachment() : null;
  const extraInline = (input.inlineAttachments || []).filter((item) => item.content?.length && compact(item.cid));
  const inlineAttachments = [
    ...(logoAttachment
      ? [{
          filename: logoAttachment.filename,
          content: logoAttachment.content,
          cid: logoAttachment.cid,
          contentType: logoAttachment.contentType,
          contentDisposition: 'inline' as const,
        }]
      : []),
    ...extraInline.map((attachment) => ({
      filename: attachment.filename,
      content: attachment.content,
      cid: attachment.cid,
      contentType: attachment.contentType || 'image/jpeg',
      contentDisposition: 'inline' as const,
    })),
  ];
  const fileAttachments = (input.fileAttachments || []).map((attachment) => ({
    filename: attachment.filename,
    content: attachment.content,
    contentType: attachment.contentType || 'application/octet-stream',
  }));
  const graphInline = [
    ...(logoAttachment
      ? [{
          name: logoAttachment.filename,
          contentType: logoAttachment.contentType,
          contentBytes: logoAttachment.contentBytes,
          contentId: logoAttachment.contentId,
        }]
      : []),
    ...extraInline.map((attachment) => ({
      name: attachment.filename,
      contentType: attachment.contentType || 'image/jpeg',
      contentBytes: attachment.content.toString('base64'),
      contentId: attachment.cid,
    })),
  ];

  if (provider === 'graph') {
    const graphPayload = {
      to,
      cc: input.cc,
      subject: input.subject,
      text: input.text,
      html: input.html,
      replyTo,
      inlineAttachments: graphInline,
      fileAttachments: fileAttachments.map((attachment) => ({
        name: attachment.filename,
        contentType: attachment.contentType,
        contentBytes: Buffer.isBuffer(attachment.content)
          ? attachment.content.toString('base64')
          : Buffer.from(String(attachment.content), 'utf8').toString('base64'),
      })),
    };
    const isTransientGraphError = (reason: string) =>
      /fetch failed|econnreset|etimedout|socket|network|503|502|504|429/i.test(reason);

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const result = await sendGraphMail(graphPayload);
        if (result.sent) {
          console.info('[mail-service] Graph send ok.', { to, subject: input.subject, attempt });
          return { sent: true, reason: result.reason, provider: 'graph' };
        }
        const reason = result.reason || 'Graph send failed.';
        if (attempt === 1 && isTransientGraphError(reason)) {
          console.warn('[mail-service] Graph send transient failure; retrying.', { to, subject: input.subject, reason });
          await new Promise((resolve) => setTimeout(resolve, 800));
          continue;
        }
        console.error('[mail-service] Graph send failed.', { to, subject: input.subject, reason, attempt });
        return { sent: false, reason, provider: 'graph' };
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'Graph send failed.';
        if (attempt === 1 && isTransientGraphError(reason)) {
          console.warn('[mail-service] Graph send threw transient error; retrying.', { to, subject: input.subject, reason });
          await new Promise((resolve) => setTimeout(resolve, 800));
          continue;
        }
        console.error('[mail-service] Graph send threw.', { to, subject: input.subject, reason, attempt });
        return { sent: false, reason, provider: 'graph' };
      }
    }
  }

  const from = process.env.DLE_SMTP_FROM!;

  try {
    const transport = createSmtpTransport();
    const info = await transport.sendMail({
      from,
      to,
      cc: input.cc && input.cc.toLowerCase() !== to.toLowerCase() ? input.cc : undefined,
      replyTo,
      subject: input.subject,
      text: input.text,
      html: input.html || input.text.replace(/\n/g, '<br/>'),
      attachments: [...inlineAttachments, ...fileAttachments],
    });
    return { sent: true, messageId: compact(info.messageId) || undefined, provider: 'smtp' as const };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'SMTP send failed.';
    console.error('[mail-service] SMTP send failed.', { to, subject: input.subject, reason });
    return { sent: false, reason };
  }
};

export const verifyMailConnection = async () => {
  const provider = resolveMailProvider();
  if (provider === 'graph') return verifyGraphMailConnection();
  if (provider === 'smtp') return verifySmtpConnection();
  return { ok: false as const, reason: 'Mail provider not configured.' };
};

export const verifySmtpConnection = async () => {
  if (!smtpConfigured()) return { ok: false, reason: 'SMTP not configured.' };
  try {
    await createSmtpTransport().verify();
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'SMTP verification failed.' };
  }
};

export const sendDleTestEmail = async (input: {
  to: string;
  recipientName: string;
  employeeCode: string;
  appUrl: string;
  fleetLink?: string;
  tripsLink?: string;
  notificationsLink?: string;
}) => {
  const email = buildDleTestEmail({
    recipientName: input.recipientName,
    employeeCode: input.employeeCode,
    appUrl: input.appUrl,
    provider: resolveMailProvider() || 'not configured',
    fleetLink: input.fleetLink,
    tripsLink: input.tripsLink,
    notificationsLink: input.notificationsLink,
  });
  return sendTransactionalEmail({ to: input.to, subject: email.subject, text: email.text, html: email.html });
};

export const sendLeaveWorkflowEmail = async (input: {
  event: LeaveEmailEvent;
  request: EssLeaveRequest;
  requester: DleEmployeeDirectoryRow;
  recipient?: DleEmployeeDirectoryRow;
  actorName?: string;
  extra?: string;
  baseUrl?: string | null;
}) => {
  const recipient = input.recipient || input.requester;
  const to = await resolveEmployeeMailbox(recipient);
  const email = buildLeaveWorkflowEmail({
    event: input.event,
    request: input.request,
    recipientName: employeeDisplayName(recipient),
    actorName: input.actorName,
    extra: input.extra,
    portalLink: leavePortalUrl(input.baseUrl),
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendLeaveRelieverAssignmentEmail = async (input: {
  request: EssLeaveRequest;
  requester: DleEmployeeDirectoryRow;
  reliever: DleEmployeeDirectoryRow;
  actorName?: string;
  baseUrl?: string | null;
}) => {
  const to = await resolveEmployeeMailbox(input.reliever);
  const email = buildLeaveRelieverEmail({
    request: input.request,
    requesterName: employeeDisplayName(input.requester),
    recipientName: employeeDisplayName(input.reliever),
    actorName: input.actorName,
    portalLink: leavePortalUrl(input.baseUrl),
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

const payrollRecipientEmail = (recipient: { fullName: string; email: string }) => {
  const to = compact(recipient.email);
  if (!to) return { sent: false as const, reason: 'No recipient email.' };
  return { sent: true as const, to };
};

export const sendPayrollApprovalRequestEmail = async (input: {
  recipient: { fullName: string; email: string; roles: string[] };
  run: { period: string; periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  stageTitle: string;
  stageId: PayrollApprovalStageId;
  approveUrl: string;
  rejectUrl: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => {
  const resolved = payrollRecipientEmail(input.recipient);
  if (!resolved.sent) return resolved;
  const email = buildPayrollApprovalRequestEmail({
    recipientName: input.recipient.fullName,
    run: input.run,
    stageTitle: input.stageTitle,
    stageId: input.stageId,
    approveUrl: input.approveUrl,
    rejectUrl: input.rejectUrl,
    workspaceUrl: input.workspaceUrl,
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to: resolved.to, subject: email.subject, text: email.text, html: email.html });
};

export const sendPayrollSubmittedEmail = async (input: {
  recipient: { fullName: string; email: string };
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  actorName?: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => {
  const resolved = payrollRecipientEmail(input.recipient);
  if (!resolved.sent) return resolved;
  const email = buildPayrollSubmittedEmail({
    recipientName: input.recipient.fullName,
    run: input.run,
    actorName: input.actorName,
    workspaceUrl: input.workspaceUrl,
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to: resolved.to, subject: email.subject, text: email.text, html: email.html });
};

export const sendPayrollStageApprovedEmail = async (input: {
  recipient: { fullName: string; email: string };
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  completedStage: string;
  nextStage: string;
  actorName: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => {
  const resolved = payrollRecipientEmail(input.recipient);
  if (!resolved.sent) return resolved;
  const email = buildPayrollStageApprovedEmail({
    recipientName: input.recipient.fullName,
    run: input.run,
    completedStage: input.completedStage,
    nextStage: input.nextStage,
    actorName: input.actorName,
    workspaceUrl: input.workspaceUrl,
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to: resolved.to, subject: email.subject, text: email.text, html: email.html });
};

export const sendPayrollFullyApprovedEmail = async (input: {
  recipient: { fullName: string; email: string };
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  actorName: string;
  workspaceUrl: string;
  bankFinanceUrl: string;
  bankScheduleDownloadUrl: string;
  baseUrl?: string | null;
}) => {
  const resolved = payrollRecipientEmail(input.recipient);
  if (!resolved.sent) return resolved;
  const email = buildPayrollFullyApprovedEmail({
    recipientName: input.recipient.fullName,
    run: input.run,
    actorName: input.actorName,
    workspaceUrl: input.workspaceUrl,
    bankFinanceUrl: input.bankFinanceUrl,
    bankScheduleDownloadUrl: input.bankScheduleDownloadUrl,
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to: resolved.to, subject: email.subject, text: email.text, html: email.html });
};

export const sendPayrollRejectedEmail = async (input: {
  recipient: { fullName: string; email: string };
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  actorName?: string;
  reason?: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => {
  const resolved = payrollRecipientEmail(input.recipient);
  if (!resolved.sent) return resolved;
  const email = buildPayrollRejectedEmail({
    recipientName: input.recipient.fullName,
    run: input.run,
    actorName: input.actorName,
    reason: input.reason,
    workspaceUrl: input.workspaceUrl,
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to: resolved.to, subject: email.subject, text: email.text, html: email.html });
};

export const sendPayrollRevisionRequestedEmail = async (input: {
  recipient: { fullName: string; email: string };
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  actorName?: string;
  reason?: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => {
  const resolved = payrollRecipientEmail(input.recipient);
  if (!resolved.sent) return resolved;
  const email = buildPayrollRevisionRequestedEmail({
    recipientName: input.recipient.fullName,
    run: input.run,
    actorName: input.actorName,
    reason: input.reason,
    workspaceUrl: input.workspaceUrl,
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to: resolved.to, subject: email.subject, text: email.text, html: email.html });
};

export const sendPayrollApprovalsResetEmail = async (input: {
  recipient: { fullName: string; email: string };
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  actorName: string;
  reason: string;
  previousStatus: string;
  clearedSignoffs: string[];
  workspaceUrl: string;
  baseUrl?: string | null;
}) => {
  const resolved = payrollRecipientEmail(input.recipient);
  if (!resolved.sent) return resolved;
  const email = buildPayrollApprovalsResetEmail({
    recipientName: input.recipient.fullName,
    run: input.run,
    actorName: input.actorName,
    reason: input.reason,
    previousStatus: input.previousStatus,
    clearedSignoffs: input.clearedSignoffs,
    workspaceUrl: input.workspaceUrl,
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to: resolved.to, subject: email.subject, text: email.text, html: email.html });
};

export const sendPayrollReleasedEmail = async (input: {
  recipient: { fullName: string; email: string };
  run: { periodLabel: string; grossPay: number; netPay: number; employeeCount: number };
  actorName: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}) => {
  const resolved = payrollRecipientEmail(input.recipient);
  if (!resolved.sent) return resolved;
  const email = buildPayrollReleasedEmail({
    recipientName: input.recipient.fullName,
    run: input.run,
    actorName: input.actorName,
    workspaceUrl: input.workspaceUrl,
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to: resolved.to, subject: email.subject, text: email.text, html: email.html });
};

export const sendLeaveApprovalRequestEmail = async (input: {
  request: EssLeaveRequest;
  requester: DleEmployeeDirectoryRow;
  recipient: DleEmployeeDirectoryRow;
  approverKind: LeaveEmailApproverKind;
  baseUrl?: string | null;
}) => {
  const to = await resolveEmployeeMailbox(input.recipient);
  if (!to) {
    console.warn('[mail-service] Leave approval email skipped: no mailbox for recipient.', {
      recipientCode: compact(input.recipient.employeeCode || input.recipient.employeeId),
      recipientName: input.recipient.fullName,
    });
    return { sent: false, reason: 'No recipient email.' };
  }
  const recipientUsername = compact(input.recipient.employeeCode || input.recipient.employeeId || input.recipient.sourceEmployeeId);
  const links = leaveApprovalLinks({
    request: input.request,
    recipientEmail: to,
    recipientUsername: recipientUsername || to,
    approverKind: input.approverKind,
    baseUrl: input.baseUrl,
  });
  const email = buildLeaveApprovalRequestEmail({
    request: input.request,
    requesterName: employeeDisplayName(input.requester),
    recipientName: employeeDisplayName(input.recipient),
    approverKind: input.approverKind,
    ...links,
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendOvertimeApprovalRequestEmail = async (input: {
  recipientName: string;
  recipientEmail: string | null;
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
}) => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildOvertimeApprovalRequestEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendTimesheetApprovalRequestEmail = async (input: {
  recipientName: string;
  recipientEmail: string | null;
  stage: string;
  periodLabel: string;
  timesheetDate?: string | null;
  supervisorName?: string | null;
  workCenterName?: string | null;
  actorName: string;
  workspaceLink: string;
  intro?: string | null;
  baseUrl?: string | null;
}) => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildTimesheetApprovalRequestEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendCrewRemovalApprovalEmail = async (input: {
  recipientName: string;
  recipientEmail: string | null;
  lines: Array<{ employeeCode: string; employeeName: string; supervisor: string; requestedBy: string }>;
  workspaceLink: string;
  baseUrl?: string | null;
}) => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  if (!input.lines.length) return { sent: false, reason: 'No crew removal requests to send.' };
  const email = buildCrewRemovalApprovalEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendTelephoneAllowanceWorkflowEmail = async (input: {
  recipientName: string;
  recipientEmail: string | null;
  title: string;
  body: string;
  actorName?: string;
  workspaceLink: string;
  actionLabel?: string;
  baseUrl?: string | null;
}) => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildTelephoneAllowanceWorkflowEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendFinalSettlementApprovalEmail = async (input: {
  recipientName: string;
  recipientEmail: string | null;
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
}) => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildFinalSettlementApprovalEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendInternshipReviewTaskEmail = async (input: {
  recipientName: string;
  recipientEmail: string | null;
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
}) => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildInternshipReviewTaskEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendOvertimeApprovedEmail = async (input: {
  recipientName: string;
  recipientEmail: string | null;
  projectCode: string;
  workDate: string;
  requestedHours: number;
  timesheetLink: string;
  baseUrl?: string | null;
}) => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildOvertimeApprovedEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendOvertimeRejectedEmail = async (input: {
  recipientName: string;
  recipientEmail: string | null;
  projectCode: string;
  projectName: string;
  workDate: string;
  actorName?: string;
  reason?: string;
  workspaceLink: string;
  baseUrl?: string | null;
}) => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildOvertimeRejectedEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendProfileUpdateApprovalRequestEmail = async (input: {
  recipientName: string;
  recipientEmail: string | null;
  requesterName: string;
  requestTitle: string;
  sectionLabel: string;
  changeSummary: string;
  workspaceLink: string;
  baseUrl?: string | null;
}) => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildProfileUpdateApprovalRequestEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendProfileUpdateDecisionEmail = async (input: {
  recipientName: string;
  recipientEmail: string | null;
  requestTitle: string;
  sectionLabel: string;
  decision: 'approved' | 'rejected';
  actorName?: string;
  reason?: string;
  workspaceLink: string;
  baseUrl?: string | null;
}) => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildProfileUpdateDecisionEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

type FleetTripMailTrip = {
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

export const sendFleetTripSupervisorRequestEmail = async (input: {
  recipientName: string;
  recipientEmail: string | null;
  trip: FleetTripMailTrip;
  actorName?: string;
  workspaceLink: string;
  tripsLink?: string;
  fleetHomeLink?: string;
  baseUrl?: string | null;
}) => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildFleetTripSupervisorRequestEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendFleetTripAllocationEmail = async (input: {
  recipientName: string;
  recipientEmail: string | null;
  trip: FleetTripMailTrip;
  actorName?: string;
  workspaceLink: string;
  fleetHomeLink?: string;
  audience: 'requester' | 'driver' | 'dispatcher';
  baseUrl?: string | null;
}) => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildFleetTripAllocationEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendFleetTripStatusEmail = async (input: {
  recipientName: string;
  recipientEmail: string | null;
  subject: string;
  headline: string;
  intro: string;
  tone?: 'info' | 'success' | 'warning' | 'danger' | 'neutral';
  trip: FleetTripMailTrip;
  actorName?: string;
  reason?: string;
  workspaceLink: string;
  actionLabel: string;
  secondaryLink?: string;
  secondaryLabel?: string;
  baseUrl?: string | null;
}) => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildFleetTripStatusEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

/**
 * Notify an employee that IT reset their password.
 * Never includes the default password value in the message.
 */
export const sendPasswordResetEmail = async (input: {
  recipientName: string;
  recipientEmail?: string | null;
  username: string;
  employeeCode?: string | null;
  actorName?: string;
  baseUrl?: string | null;
}): Promise<MailSendResult> => {
  const to = compact(input.recipientEmail);
  if (!to) {
    console.warn('[mail-service] Password reset email skipped: no mailbox for recipient.', {
      username: compact(input.username),
      employeeCode: compact(input.employeeCode),
    });
    return { sent: false, reason: 'No recipient email.' };
  }

  const origin = resolveWorkflowLinkOrigin(input.baseUrl);
  const loginHint = encodeURIComponent(compact(input.username) || compact(input.employeeCode));
  const changePasswordLink = `${origin}/change-password${loginHint ? `?user=${loginHint}` : ''}`;
  const email = buildPasswordResetEmail({
    recipientName: compact(input.recipientName) || 'Colleague',
    username: compact(input.username),
    employeeCode: compact(input.employeeCode) || undefined,
    changePasswordLink,
    actorName: compact(input.actorName) || undefined,
    baseUrl: origin,
  });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendPaymentApprovalRequestEmail = async (input: {
  recipientName: string;
  recipientEmail: string;
  request: {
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
  stage: string;
  approveUrl: string;
  rejectUrl: string;
  detailUrl: string;
  baseUrl?: string | null;
}): Promise<MailSendResult> => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildPaymentApprovalRequestEmail({
    recipientName: input.recipientName,
    request: input.request,
    stage: input.stage,
    approveUrl: input.approveUrl,
    rejectUrl: input.rejectUrl,
    detailUrl: input.detailUrl,
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendPaymentDecisionEmail = async (input: {
  recipientName: string;
  recipientEmail: string;
  request: {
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
  event: 'approved' | 'rejected' | 'returned' | 'cancelled' | 'stage-advanced' | 'paid' | 'partial-paid' | 'posted';
  actorName?: string;
  stage?: string;
  nextStage?: string;
  reason?: string;
  detailUrl: string;
  baseUrl?: string | null;
}): Promise<MailSendResult> => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildPaymentDecisionEmail({
    recipientName: input.recipientName,
    request: input.request,
    event: input.event,
    actorName: input.actorName,
    stage: input.stage,
    nextStage: input.nextStage,
    reason: input.reason,
    detailUrl: input.detailUrl,
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendTreasuryPaymentReadyEmail = async (input: {
  recipientName: string;
  recipientEmail: string;
  request: {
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
  actorName?: string;
  detailUrl: string;
  baseUrl?: string | null;
}): Promise<MailSendResult> => {
  const to = compact(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildTreasuryPaymentReadyEmail({
    recipientName: input.recipientName,
    request: input.request,
    actorName: input.actorName,
    detailUrl: input.detailUrl,
    baseUrl: input.baseUrl,
  });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendExitClearanceApprovalRequestEmail = async (input: {
  recipientName: string;
  recipientEmail: string;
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
}): Promise<MailSendResult> => {
  const to = normalizeMailboxAddress(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildExitClearanceApprovalRequestEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendExitClearanceSectionDecisionEmail = async (input: {
  recipientName: string;
  recipientEmail: string;
  decision: 'Approved' | 'Rejected';
  sectionTitle: string;
  employeeName: string;
  employeeCode: string;
  actorName: string;
  reason?: string | null;
  workspaceUrl: string;
  baseUrl?: string | null;
}): Promise<MailSendResult> => {
  const to = normalizeMailboxAddress(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildExitClearanceSectionDecisionEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};

export const sendExitClearanceFinalReadyEmail = async (input: {
  recipientName: string;
  recipientEmail: string;
  employeeName: string;
  employeeCode: string;
  reference: string;
  workspaceUrl: string;
  baseUrl?: string | null;
}): Promise<MailSendResult> => {
  const to = normalizeMailboxAddress(input.recipientEmail);
  if (!to) return { sent: false, reason: 'No recipient email.' };
  const email = buildExitClearanceFinalReadyEmail({ ...input, baseUrl: input.baseUrl });
  return sendTransactionalEmail({ to, subject: email.subject, text: email.text, html: email.html });
};
