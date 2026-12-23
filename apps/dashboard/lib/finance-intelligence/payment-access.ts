import { hasPermission } from '@/lib/auth/session';
import type { FinanceNavLeaf, FinanceNavSection } from '@/lib/finance-intelligence/nav';
import type { PaymentRequestRow } from '@/lib/finance-intelligence/payment-requests-service';

export type PaymentAccessActor = {
  actorCode?: string;
  roles?: string[];
  permissions?: string[];
  isGlobalAdmin?: boolean;
  department?: string;
  unit?: string;
};

/** Directory employee code for Managing Director / MD-CEO (Mr CHRIS IJELI). */
export const MD_CEO_EMPLOYEE_CODE = 'P0413';

const MD_CEO_ROLE = /managing\s*director|md\s*\/?\s*ceo|chief\s*executive|\bmd\b|\bceo\b/i;
const MD_CEO_STAGE = /md\s*\/?\s*ceo|managing\s*director|chief\s*executive/i;

/** Finance department / unit labels (directory). Keep strict — avoid matching "Key Account", etc. */
const FINANCE_DEPARTMENT_TEXT = /\bfinance\b|\btreasury\b|\baccounting\b|accounts\s+payable|accounts\s+receivable|financial\s+control|finance\s+&\s+accounts|finance\s+and\s+accounts/i;

/** Explicit Finance specialist roles that may see all payment requests. */
const FINANCE_VIEW_ALL_ROLE = /^(cfo|finance manager|finance controller|finance administrator|finance payroll reviewer|accountant|accounts payable officer|accounts receivable officer|budget officer|treasury officer)$/i;

/** True when the signed-in actor is the MD/CEO seat (by code or role). */
export const isMdCeoActor = (actor: PaymentAccessActor) => {
  const code = String(actor.actorCode || '').trim().toUpperCase();
  if (code === MD_CEO_EMPLOYEE_CODE) return true;
  // Directory MD defaults to Enterprise role "Executive Director".
  return (actor.roles || []).some((role) => {
    const value = String(role || '').trim();
    return MD_CEO_ROLE.test(value) || /^executive director$/i.test(value);
  });
};

/** Global Super Administrator (session flag or Super Administrator role only). */
export const isGlobalSuperAdminActor = (actor: PaymentAccessActor) => {
  if (actor.isGlobalAdmin) return true;
  return (actor.roles || []).some((role) => /^super administrator$/i.test(String(role || '').trim()));
};

/** Explicit employee codes granted Project Cost Analysis access (Samson Adelowo — Snr Project Cost Controller). */
const PROJECT_COST_ANALYSIS_EMPLOYEE_CODES = ['P0433'];

/** Project cost analysis (Budgeted / Committed / Variance) — FM, CFO, Global Super Admin, and Samson Adelowo. */
export const canViewProjectCostAnalysis = (actor: PaymentAccessActor) => {
  if (isGlobalSuperAdminActor(actor)) return true;
  if (PROJECT_COST_ANALYSIS_EMPLOYEE_CODES.some((code) => paymentEmployeeCodesMatch(actor.actorCode, code))) {
    return true;
  }
  return (actor.roles || []).some((role) =>
    /^(cfo|finance manager)$/i.test(String(role || '').trim()));
};

/** Finance department membership or core Finance specialist role. */
export const isFinanceDepartmentActor = (actor: PaymentAccessActor) => {
  const text = `${actor.department || ''} ${actor.unit || ''}`.trim().toLowerCase();
  if (text && FINANCE_DEPARTMENT_TEXT.test(text)) return true;
  return (actor.roles || []).some((role) => FINANCE_VIEW_ALL_ROLE.test(String(role || '').trim()));
};

/** Self-service permission: raise/view own payments without full Finance Intelligence. */
export const FINANCE_PAYMENTS_SELF_PERMISSION = 'finance.payments.self';

/**
 * Who may browse all payment requests in the system.
 * Only Global Super Admin and Finance department (or core Finance roles).
 * Line managers may also view payments raised by their direct reports (Team Payments), view only.
 */
export const canViewAllPaymentRequests = (actor: PaymentAccessActor) => {
  if (isGlobalSuperAdminActor(actor)) return true;
  return isFinanceDepartmentActor(actor);
};

/** Raise and track own cash advances / supplier requests; open My Approval Inbox when assigned. */
export const canAccessPaymentSelfService = (actor: PaymentAccessActor) => {
  if (canViewAllPaymentRequests(actor)) return true;
  const permissions = actor.permissions || [];
  if (
    hasPermission(permissions, '*')
    || hasPermission(permissions, FINANCE_PAYMENTS_SELF_PERMISSION)
    || hasPermission(permissions, 'ess.view')
    || hasPermission(permissions, 'workflow.approve')
  ) {
    return true;
  }
  // Common staff / line roles that raise or approve employee payments.
  return (actor.roles || []).some((role) =>
    /^(employee|manager|supervisor|department head|project manager|project cost controller|lead)$/i.test(String(role || '').trim()));
};

/** Own request, assigned approver, prior workflow actor, elevated finance/admin, or a direct report's request. */
export const canAccessPaymentRequest = (
  actor: PaymentAccessActor,
  request: {
    requesterCode?: string | null;
    currentApproverCode?: string | null;
    beneficiaryCode?: string | null;
  },
  options?: { priorActorCodes?: Array<string | null | undefined>; directReportCodes?: string[] },
) => {
  if (canViewAllPaymentRequests(actor)) return true;
  if (!String(actor.actorCode || '').trim()) return false;
  if (
    paymentEmployeeCodesMatch(actor.actorCode, request.requesterCode)
    || paymentEmployeeCodesMatch(actor.actorCode, request.currentApproverCode)
    || paymentEmployeeCodesMatch(actor.actorCode, request.beneficiaryCode)
  ) {
    return true;
  }
  const reports = options?.directReportCodes || [];
  if (reports.some((item) => paymentEmployeeCodesMatch(item, request.requesterCode)
    || paymentEmployeeCodesMatch(item, request.beneficiaryCode))) {
    return true;
  }
  // After final approval, currentApprover is cleared — still allow anyone who already acted.
  return (options?.priorActorCodes || []).some((actorCode) =>
    paymentEmployeeCodesMatch(actor.actorCode, actorCode));
};

/** P0464, 0464, and p-0464 should identify the same permanent staff member. */
export const paymentApproverCodeVariants = (value?: string | null) => {
  const raw = String(value || '').trim();
  if (!raw) return [];
  const upper = raw.toUpperCase();
  const alnum = upper.replace(/[^A-Z0-9]/g, '');
  const variants = new Set<string>([raw, upper, alnum]);
  const permanent = alnum.match(/^P(\d+)$/);
  if (permanent) {
    const digits = permanent[1];
    const stripped = digits.replace(/^0+/, '') || digits;
    variants.add(digits);
    variants.add(stripped);
    variants.add(`P${digits}`);
    variants.add(`P${stripped}`);
    variants.add(`P${stripped.padStart(4, '0')}`);
  } else if (/^\d+$/.test(alnum)) {
    const stripped = alnum.replace(/^0+/, '') || alnum;
    variants.add(stripped);
    variants.add(`P${alnum}`);
    variants.add(`P${stripped}`);
    variants.add(`P${stripped.padStart(4, '0')}`);
  }
  return [...variants].filter(Boolean);
};

const normalizePaymentActorCode = (value?: string | null) => {
  const compact = String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!compact) return '';
  const permanentStaff = compact.match(/^P0*(\d+)$/);
  if (permanentStaff) {
    return permanentStaff[1].replace(/^0+/, '') || permanentStaff[1];
  }
  return compact.replace(/^0+/, '') || compact;
};

export const paymentEmployeeCodesMatch = (left?: string | null, right?: string | null) => {
  const a = normalizePaymentActorCode(left);
  const b = normalizePaymentActorCode(right);
  return Boolean(a && b && a === b);
};

const codesMatch = paymentEmployeeCodesMatch;

/**
 * True when this actor is the person who should action the current approval stage.
 * Does not include Finance "view all" or Super Admin bypass — those belong on Payment Requests, not Inbox.
 */
export const isAssignedPaymentApprover = (
  actor: PaymentAccessActor,
  request: Pick<PaymentRequestRow, 'currentApproverCode' | 'currentStage' | 'status'>,
) => {
  if (!/pending|submitted|finance review/i.test(String(request.status || ''))) return false;
  if (codesMatch(actor.actorCode, request.currentApproverCode)) return true;
  if (isMdCeoActor(actor)) {
    const assigned = String(request.currentApproverCode || '').trim().toUpperCase();
    if (assigned === MD_CEO_EMPLOYEE_CODE) return true;
    if (MD_CEO_STAGE.test(String(request.currentStage || ''))) return true;
  }
  return false;
};

/** Requester or cash-advance beneficiary (the person who raised / owns the request). */
export const isPaymentRequestInitiator = (
  actor: PaymentAccessActor,
  request: Pick<PaymentRequestRow, 'requesterCode' | 'beneficiaryCode' | 'paymentType'>,
) => {
  if (codesMatch(actor.actorCode, request.requesterCode)) return true;
  if (
    request.paymentType === 'Cash Advance Payment'
    && codesMatch(actor.actorCode, request.beneficiaryCode)
  ) {
    return true;
  }
  return false;
};

/** Requester viewing their own request (not also the assigned approver). */
export const isPaymentRequesterOnly = (
  actor: PaymentAccessActor,
  request: Pick<PaymentRequestRow, 'requesterCode' | 'currentApproverCode' | 'beneficiaryCode'>,
) => {
  if (canViewAllPaymentRequests(actor)) return false;
  const code = String(actor.actorCode || '').trim().toLowerCase();
  if (!code) return false;
  const isRequester = codesMatch(actor.actorCode, request.requesterCode)
    || codesMatch(actor.actorCode, request.beneficiaryCode);
  const isAssignedApprover = codesMatch(actor.actorCode, request.currentApproverCode);
  return isRequester && !isAssignedApprover;
};

/**
 * May Approve / Reject / Return / Clarify / Delegate on a pending request.
 * Assigned current approver, or Super Admin / System Administrator only.
 * Finance "view all" does not grant stage approval — that kept skipping the Finance Manager assignee.
 * MD/CEO may always act when the request is on the MD stage or assigned to the MD seat.
 */
export const canActOnPaymentApproval = (
  actor: PaymentAccessActor,
  request: Pick<PaymentRequestRow, 'requesterCode' | 'currentApproverCode' | 'currentStage' | 'status'>,
) => {
  if (!/pending|submitted|finance review/i.test(String(request.status || ''))) return false;
  if (isAssignedPaymentApprover(actor, request)) return true;
  if (actor.isGlobalAdmin) return true;
  return (actor.roles || []).some((role) =>
    /^(super administrator|system administrator|application administrator)$/i.test(String(role || '').trim()));
};

/** Approver and initiator may exchange clarification comments while the request is still pending. */
export const canCommentOnPaymentRequest = (
  actor: PaymentAccessActor,
  request: Pick<PaymentRequestRow, 'requesterCode' | 'beneficiaryCode' | 'currentApproverCode' | 'currentStage' | 'status' | 'paymentType'>,
) => {
  if (!/pending|submitted|finance review/i.test(String(request.status || ''))) return false;
  return isPaymentRequestInitiator(actor, request) || canActOnPaymentApproval(actor, request);
};

/** Requester/beneficiary may submit retirement for their paid cash advance. */
export const canSubmitCashAdvanceRetirement = (
  actor: PaymentAccessActor,
  request: Pick<PaymentRequestRow, 'paymentType' | 'status' | 'requesterCode' | 'beneficiaryCode'>,
) => {
  if (request.paymentType !== 'Cash Advance Payment') return false;
  if (!/^awaiting retirement$/i.test(String(request.status || ''))) return false;
  if (actor.isGlobalAdmin) return true;
  const code = String(actor.actorCode || '').trim().toLowerCase();
  if (!code) return false;
  return (
    String(request.requesterCode || '').trim().toLowerCase() === code
    || String(request.beneficiaryCode || '').trim().toLowerCase() === code
  );
};

const isPaymentRequestOwner = (
  actor: PaymentAccessActor,
  request: Pick<PaymentRequestRow, 'requesterCode' | 'beneficiaryCode' | 'paymentType'>,
) => {
  if (actor.isGlobalAdmin) return true;
  if (codesMatch(actor.actorCode, request.requesterCode)) return true;
  // Cash advances: beneficiary is usually the same employee who raised it.
  if (
    request.paymentType === 'Cash Advance Payment'
    && codesMatch(actor.actorCode, request.beneficiaryCode)
  ) {
    return true;
  }
  return false;
};

/** Pending / submitted / finance review — approval chain has started but may not have an Approve yet. */
export const isPendingPaymentApprovalStatus = (status?: string | null) =>
  /pending|submitted|finance review/i.test(String(status || ''));

/**
 * Requester may edit when:
 * - Draft or Returned (always), or
 * - Pending / Submitted / Finance Review and no Approve action has been recorded yet.
 */
export const canEditReturnedPaymentRequest = (
  actor: PaymentAccessActor,
  request: Pick<PaymentRequestRow, 'status' | 'requesterCode' | 'beneficiaryCode' | 'paymentType'>,
  options?: { hasApprovalAction?: boolean },
) => {
  if (!isPaymentRequestOwner(actor, request)) return false;
  if (/^(draft|returned)$/i.test(String(request.status || ''))) return true;
  if (!isPendingPaymentApprovalStatus(request.status)) return false;
  return options?.hasApprovalAction !== true;
};

/**
 * Requester may cancel a pending request only before the first Approve.
 * Drafts can also be cancelled (withdrawn without submitting).
 */
export const canCancelOwnPaymentRequest = (
  actor: PaymentAccessActor,
  request: Pick<PaymentRequestRow, 'status' | 'requesterCode' | 'beneficiaryCode' | 'paymentType'>,
  options?: { hasApprovalAction?: boolean },
) => {
  if (!isPaymentRequestOwner(actor, request)) return false;
  if (/^draft$/i.test(String(request.status || ''))) return true;
  if (!isPendingPaymentApprovalStatus(request.status)) return false;
  return options?.hasApprovalAction !== true;
};

/** Fully approved (or later) payment document may be downloaded as PDF. */
export const canDownloadPaymentDocumentPdf = (
  request: Pick<PaymentRequestRow, 'status'>,
) => /ready for treasury|approved|payment scheduled|payment processing|partially paid|paid|awaiting retirement|retirement submitted|treasury verification|retired|completed|closed|posted/i.test(
  String(request.status || ''),
);

/** Nav leaf ids under Payment Management that employees may see. */
export const EMPLOYEE_PAYMENT_NAV_IDS = new Set([
  'approval-dashboard', // rendered as "My Payments" for self-service
  'inbox',
  'payment-requests',
  'my-requests',
  'team-payments',
]);

const EMPLOYEE_PAYMENT_PATH_PREFIXES = [
  '/finance/approvals',
  '/finance/approvals/inbox',
  '/finance/approvals/payments',
  '/finance/approvals/my-requests',
  '/finance/approvals/team-payments',
  '/finance/approvals/cash-advances',
  '/finance/approvals/supplier-payments',
  '/finance/approvals/expense-payments',
  '/finance/approvals/request/',
];

const FINANCE_OPS_PATH_PREFIXES = [
  '/finance/approvals/advance-retirement',
  '/finance/approvals/treasury',
  '/finance/approvals/sage-posting',
  '/finance/approvals/batches',
  '/finance/approvals/other',
  '/finance/approvals/monitoring',
  '/finance/approvals/expense-claims',
  '/finance/approvals/budget',
  '/finance/approvals/fx-requests',
  '/finance/approvals/tax-payments',
  '/finance/approvals/write-offs',
  '/finance/approvals/asset-disposal',
  '/finance/approvals/project-variations',
  '/finance/approvals/report-signoff',
  '/finance/overview',
  '/finance/reporting',
  '/finance/analysis',
  '/finance/ai-copilot',
  '/finance/data-explorer',
  '/finance/distribution',
  '/finance/audit',
  '/finance/configuration',
];

const normalizeFinancePath = (pathname: string) => {
  const clean = String(pathname || '').split('?')[0].replace(/\/$/, '') || '/finance';
  return clean.startsWith('/finance') ? clean : `/finance${clean.startsWith('/') ? '' : '/'}${clean}`;
};

export const isEmployeePaymentPath = (pathname: string) => {
  const path = normalizeFinancePath(pathname);
  if (path === '/finance' || path === '/finance/approvals') return true;
  if (/^\/finance\/approvals\/request\/[^/]+$/.test(path)) return true;
  return EMPLOYEE_PAYMENT_PATH_PREFIXES.some((prefix) => {
    if (prefix.endsWith('/')) return path.startsWith(prefix);
    return path === prefix || path.startsWith(`${prefix}/`);
  });
};

export const isFinanceOpsOnlyPath = (pathname: string) => {
  const path = normalizeFinancePath(pathname);
  return FINANCE_OPS_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
};

/** Page-level gate for finance payment routes. */
export const canAccessFinancePaymentPage = (pathname: string, actor: PaymentAccessActor) => {
  const path = normalizeFinancePath(pathname);
  if (canViewAllPaymentRequests(actor)) return true;
  if (!canAccessPaymentSelfService(actor)) return false;
  if (isFinanceOpsOnlyPath(path)) return false;
  if (path === '/finance' || isEmployeePaymentPath(path)) return true;
  return false;
};

export const filterFinanceNavForActor = (
  sections: FinanceNavSection[],
  actor: PaymentAccessActor,
): FinanceNavSection[] => {
  if (canViewAllPaymentRequests(actor)) return sections;
  if (!canAccessPaymentSelfService(actor)) return [];

  return sections
    .filter((section) => section.id === 'approvals')
    .map((section) => ({
      ...section,
      href: '/finance/approvals',
      children: section.children
        .filter((child) => EMPLOYEE_PAYMENT_NAV_IDS.has(child.id))
        .map((child): FinanceNavLeaf => (
          child.id === 'approval-dashboard'
            ? { ...child, label: 'My Payments', href: '/finance/approvals' }
            : child
        )),
    }))
    .filter((section) => section.children.length > 0);
};
