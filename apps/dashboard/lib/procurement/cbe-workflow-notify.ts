import { readUsers } from '@/lib/auth/auth-store';
import type { SessionPayload } from '@/lib/auth/session';
import { createEnterpriseNotification } from '@/lib/enterprise-notifications-store';
import { readEmployeeDirectoryFromDb, type DleEmployeeDirectoryRow } from '@/lib/dle-enterprise-db';
import { MD_CEO_EMPLOYEE_CODE } from '@/lib/finance-intelligence/payment-access';
import { resolveEmployeeMailbox, sendTransactionalEmail } from '@/lib/mail-service';
import { resolveWorkflowLinkOrigin } from '@/lib/public-app-url';
import {
  buildCompetitiveBidEvaluationWorkflowEmail,
  competitiveBidEvaluationPortalUrl,
  type CompetitiveBidEvaluationEmailEvent,
} from '@/lib/workflow-email-builders';

type CbeNoticeSource = {
  evaluation: {
    cbeId: string;
    title: string;
    prId?: string | null;
    project?: string | null;
    department?: string | null;
    buyerName?: string | null;
    currency?: string | null;
    status?: string | null;
  };
  recommendation?: { recommendedName?: string | null } | null;
  approvals?: Array<{ stepNo: number; roleName: string; status: string }>;
};

const compact = (value: unknown) => String(value ?? '').trim();
const upper = (value: unknown) => compact(value).toUpperCase();

const employeeCodeOf = (employee: DleEmployeeDirectoryRow) =>
  compact(employee.employeeCode || employee.employeeId || employee.sourceEmployeeId);

const codesMatch = (left?: string | null, right?: string | null) => {
  const a = upper(left).replace(/[^A-Z0-9]/g, '');
  const b = upper(right).replace(/[^A-Z0-9]/g, '');
  return Boolean(a && b && a === b);
};

const inactive = (status?: string | null) =>
  /inactive|terminated|resigned|retired|deceased|suspend/i.test(compact(status));

const findEmployee = (employees: DleEmployeeDirectoryRow[], reference?: string | null) => {
  const target = compact(reference);
  if (!target) return null;
  const needle = target.toLowerCase().replace(/^(mr|mrs|ms|miss|dr|engr)\.?\s+/, '');
  const code = upper(target).replace(/[^A-Z0-9]/g, '');
  return employees.find((employee) => {
    if (inactive(employee.status)) return false;
    const empCode = upper(employeeCodeOf(employee)).replace(/[^A-Z0-9]/g, '');
    const name = compact(employee.fullName).toLowerCase().replace(/^(mr|mrs|ms|miss|dr|engr)\.?\s+/, '');
    return (code && empCode === code) || (name && (name === needle || name.includes(needle) || needle.includes(name)));
  }) || null;
};

const findManagingDirector = (employees: DleEmployeeDirectoryRow[]) => {
  const byCode = employees.find((employee) => !inactive(employee.status) && codesMatch(employeeCodeOf(employee), MD_CEO_EMPLOYEE_CODE));
  if (byCode) return byCode;
  return employees.find((employee) => {
    if (inactive(employee.status)) return false;
    return /managing director|md\s*\/\s*ceo|chief executive/i.test(`${employee.jobTitle || ''} ${employee.designation || ''}`);
  }) || null;
};

const rolePattern = (roleName: string) => {
  if (/finance manager/i.test(roleName)) return /^finance manager$/i;
  if (/procurement manager/i.test(roleName)) return /^procurement manager$/i;
  if (/managing director/i.test(roleName)) return /managing director|md\s*\/\s*ceo|chief executive/i;
  return /^procurement officer$/i;
};

const earliestPending = (detail: CbeNoticeSource) =>
  [...(detail.approvals || [])]
    .filter((step) => compact(step.status).toLowerCase() === 'pending')
    .sort((a, b) => a.stepNo - b.stepNo)[0] || null;

const loadDirectory = async () => {
  const [employees, users] = await Promise.all([
    readEmployeeDirectoryFromDb().catch(() => [] as DleEmployeeDirectoryRow[]),
    readUsers().catch(() => [] as Awaited<ReturnType<typeof readUsers>>),
  ]);
  return { employees: employees || [], users: users || [] };
};

const holdersForRole = async (roleName: string, buyerName?: string | null) => {
  const { employees, users } = await loadDirectory();
  const found: DleEmployeeDirectoryRow[] = [];
  const seen = new Set<string>();
  const push = (employee?: DleEmployeeDirectoryRow | null) => {
    if (!employee || inactive(employee.status)) return;
    const code = upper(employeeCodeOf(employee));
    if (!code || seen.has(code)) return;
    seen.add(code);
    found.push(employee);
  };

  if (/managing director/i.test(roleName)) {
    push(findManagingDirector(employees));
    return found;
  }

  const pattern = rolePattern(roleName);
  for (const user of users) {
    if (user.status && user.status !== 'Active') continue;
    if (!(user.roles || []).some((role) => pattern.test(compact(role)))) continue;
    push(findEmployee(employees, user.employeeCode || user.employeeId || user.fullName));
  }

  if (!found.length && /procurement manager/i.test(roleName)) {
    for (const employee of employees) {
      if (inactive(employee.status)) continue;
      if (!/procurement/i.test(compact(employee.department))) continue;
      if (!/manager|head/i.test(compact(employee.jobTitle || employee.designation))) continue;
      push(employee);
    }
  }

  if (!found.length && /finance manager/i.test(roleName)) {
    for (const employee of employees) {
      if (inactive(employee.status)) continue;
      if (!/finance/i.test(compact(employee.department))) continue;
      if (!/finance manager/i.test(compact(employee.jobTitle || employee.designation))) continue;
      push(employee);
    }
  }

  if (!found.length && /procurement officer/i.test(roleName)) push(findEmployee(employees, buyerName));
  return found;
};

const snapshotOf = (detail: CbeNoticeSource, currentWith?: string | null) => ({
  cbeId: detail.evaluation.cbeId,
  title: compact(detail.evaluation.title) || detail.evaluation.cbeId,
  status: detail.evaluation.status,
  prId: detail.evaluation.prId,
  project: detail.evaluation.project,
  department: detail.evaluation.department,
  buyerName: detail.evaluation.buyerName,
  currency: detail.evaluation.currency,
  recommendedName: detail.recommendation?.recommendedName || null,
  currentWith: currentWith || null,
});

const systemSession = (actor: string, code?: string): SessionPayload => ({
  sub: 'system-cbe-workflow',
  username: 'system-cbe-workflow',
  fullName: actor,
  roles: ['System'],
  permissions: ['*'],
  status: 'Active',
  firstLoginRequired: false,
  passwordResetRequired: false,
  iat: Math.floor(Date.now() / 1000),
  exp: Math.floor(Date.now() / 1000) + 3600,
  employeeCode: code,
});

const notifyPerson = async (input: {
  actor: string;
  employee: DleEmployeeDirectoryRow;
  event: CompetitiveBidEvaluationEmailEvent;
  detail: CbeNoticeSource;
  title: string;
  body: string;
  headline: string;
  statusBadge?: string;
  note?: string;
  comment?: string;
  currentWith?: string | null;
}) => {
  const cbeId = input.detail.evaluation.cbeId;
  const href = `/procurement/cbe/${encodeURIComponent(cbeId)}`;
  const origin = resolveWorkflowLinkOrigin();
  const code = employeeCodeOf(input.employee);
  const recipientName = compact(input.employee.fullName) || 'Colleague';
  const severity = input.event === 'rejected'
    ? 'critical'
    : input.event === 'awaiting-approval'
      ? 'warning'
      : input.event === 'approved'
        ? 'success'
        : 'info';

  await createEnterpriseNotification(systemSession(input.actor, code), {
    kind: 'Approval',
    module: 'Procurement',
    title: input.title,
    body: input.body,
    severity,
    recipientEmployeeCode: code || undefined,
    href,
    channels: ['In-App', 'Email'],
    metadata: { cbeId, recipientName },
    actor: input.actor,
  }).catch((error) => console.error('[cbe-workflow] in-app notification failed', error));

  const mailbox = await resolveEmployeeMailbox(input.employee).catch(() => '');
  if (!mailbox) return;
  const email = buildCompetitiveBidEvaluationWorkflowEmail({
    event: input.event,
    cbe: snapshotOf(input.detail, input.currentWith),
    recipientName,
    actorName: input.actor,
    intro: input.body,
    subject: input.title,
    headline: input.headline,
    statusBadge: input.statusBadge,
    note: input.note,
    comment: input.comment,
    portalLink: competitiveBidEvaluationPortalUrl(cbeId, origin),
    baseUrl: origin,
  });
  await sendTransactionalEmail({
    to: mailbox,
    subject: email.subject,
    text: email.text,
    html: email.html,
  }).catch((error) => console.error('[cbe-workflow] email failed', error));
};

const notifyBuyer = async (
  detail: CbeNoticeSource,
  message: Omit<Parameters<typeof notifyPerson>[0], 'employee' | 'detail'>,
) => {
  const { employees } = await loadDirectory();
  const buyer = findEmployee(employees, detail.evaluation.buyerName);
  if (!buyer) return null;
  await notifyPerson({ ...message, employee: buyer, detail });
  return employeeCodeOf(buyer);
};

export const notifyCbeRecommendationSubmitted = async (detail: CbeNoticeSource, actor: string) => {
  const next = earliestPending(detail);
  const role = next?.roleName || 'Procurement Officer';
  const holders = await holdersForRole(role, detail.evaluation.buyerName);
  const id = detail.evaluation.cbeId;
  const title = compact(detail.evaluation.title) || id;
  for (const employee of holders) {
    await notifyPerson({
      actor,
      employee,
      event: 'awaiting-approval',
      detail,
      title: `${id} awaiting your approval`,
      headline: 'Competitive bid evaluation awaiting your approval',
      body: `${actor} submitted competitive bid evaluation ${id} (${title}) for ${role} approval.`,
      statusBadge: role,
      note: `${role} approval is required before this evaluation can continue.`,
      currentWith: role,
    });
  }
  const holderCodes = new Set(holders.map((employee) => upper(employeeCodeOf(employee))));
  const { employees } = await loadDirectory();
  const buyer = findEmployee(employees, detail.evaluation.buyerName);
  if (!buyer || holderCodes.has(upper(employeeCodeOf(buyer)))) return;
  await notifyPerson({
    actor,
    employee: buyer,
    event: 'submitted',
    detail,
    title: `${id} submitted for approval`,
    headline: 'Competitive bid evaluation submitted for approval',
    body: `${actor} submitted competitive bid evaluation ${id} (${title}). It is waiting for ${role} approval.`,
    statusBadge: 'Recommendation & Approval',
    note: `The next approver is ${role}.`,
    currentWith: role,
  });
};

export const notifyCbeApprovalChanged = async (
  detail: CbeNoticeSource,
  input: { actor: string; stepNo: number; status: string; notes?: string },
) => {
  const id = detail.evaluation.cbeId;
  const title = compact(detail.evaluation.title) || id;
  const step = (detail.approvals || []).find((row) => row.stepNo === input.stepNo);
  const role = step?.roleName || `Step ${input.stepNo}`;
  const rejected = /reject/i.test(input.status);
  if (rejected) {
    await notifyBuyer(detail, {
      actor: input.actor,
      event: 'rejected',
      title: `${id} approval rejected`,
      headline: 'Competitive bid evaluation rejected',
      body: `${input.actor} rejected the ${role} step on competitive bid evaluation ${id} (${title}).`,
      statusBadge: 'Rejected',
      note: 'The evaluation stays at Recommendation & Approval until it is revised and submitted again.',
      comment: input.notes,
      currentWith: detail.evaluation.buyerName || 'Buyer',
    });
    return;
  }

  const next = earliestPending(detail);
  if (!next) {
    await notifyBuyer(detail, {
      actor: input.actor,
      event: 'approved',
      title: `${id} approved`,
      headline: 'Competitive bid evaluation approved',
      body: `${input.actor} completed approval of competitive bid evaluation ${id} (${title}).`,
      statusBadge: 'Approved',
      note: 'Award and the purchase order remain a separate step after this approval.',
      comment: input.notes,
      currentWith: 'Approved',
    });
    return;
  }

  const holders = await holdersForRole(next.roleName, detail.evaluation.buyerName);
  for (const employee of holders) {
    await notifyPerson({
      actor: input.actor,
      employee,
      event: 'awaiting-approval',
      detail,
      title: `${id} awaiting your approval`,
      headline: 'Competitive bid evaluation awaiting your approval',
      body: `${input.actor} approved the ${role} step on competitive bid evaluation ${id} (${title}). It is waiting for ${next.roleName} approval.`,
      statusBadge: next.roleName,
      note: `${next.roleName} approval is required before this evaluation can continue.`,
      comment: input.notes,
      currentWith: next.roleName,
    });
  }
};
