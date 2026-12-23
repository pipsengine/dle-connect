import sql from 'mssql';
import path from 'node:path';
import { ensureFinanceDb } from '@/lib/finance-intelligence/store';
import { convertAmountToNgn, resolveApprovalChain, applyMdLineManagerLastApproverRule, applyGmApprovesOnceBeforeCfo, applyProjectReportingManagerFirst, skipProjectReportingManagerWhenSameAsPm, stripLeadingReportingManager, isProjectChainWithoutReportingManager, bandRequiresMdCeo, isProjectPaymentPath, isGmApprovalStage, placeDepartmentMdCeoLast, isMaintenancePaymentRequest } from '@/lib/finance-intelligence/approval-matrix-service';
import {
  assertReportingManagerRoutable,
  isReportingManagerStage,
  notifyPaymentApprovalRequired,
  notifyPaymentClarificationComment,
  notifyPaymentDecision,
  resolvePaymentStageApprover,
} from '@/lib/finance-intelligence/payment-approval-notify';
import {
  describePaymentAttachmentStorage,
  ensurePaymentAttachmentsStorage,
  paymentAttachmentsRoot,
  readPaymentAttachmentFile as readPaymentAttachmentFileFromStore,
  savePaymentAttachmentFile as savePaymentAttachmentFileToStore,
} from '@/lib/finance-intelligence/payment-attachment-storage';
import { resolveWorkflowLinkOrigin } from '@/lib/public-app-url';
import {
  paymentApproverCodeVariants,
  paymentEmployeeCodesMatch,
} from '@/lib/finance-intelligence/payment-access';
import {
  canonicalPaymentHatDepartment,
  paymentHatEmployeeCodesMatch,
  paymentUsesProcurementHat,
  resolvePaymentDepartmentHat,
} from '@/lib/finance-intelligence/payment-department-hats';
import { lookupPaymentProjectMeta } from '@/lib/finance-intelligence/payment-project-name';
import { analyzeProjectPayment, type ProjectPaymentAnalysis } from '@/lib/projects-engineering/dual-currency';
import { paymentPositionForProject } from '@/lib/projects-engineering/payment-cost-store';

export const ALLOWED_PAYMENT_CURRENCIES = ['NGN', 'USD', 'EUR', 'GBP'] as const;
export const PAYMENT_TYPES = [
  'Cash Advance Payment',
  'Supplier Invoice Payment',
  'Expense Payment',
] as const;
export type PaymentRequestType = (typeof PAYMENT_TYPES)[number];

export {
  EXPENSE_NATURE_OPTIONS,
  SUPPLIER_INVOICE_CATEGORIES,
  TRAVELLING_EXPENSE_NATURE,
  applyHrManagerAfterReportingManager,
  invoiceCategoryForPaymentType,
  isExpenseNoPoPayment,
  isSupplierPoInvoicePayment,
  isTravellingExpenseNature,
  supplierInvoiceCategoryLabel,
  type SupplierInvoiceCategory,
} from '@/lib/finance-intelligence/payment-invoice-category';
import {
  applyHrManagerAfterReportingManager,
  invoiceCategoryForPaymentType,
  isExpenseNoPoPayment,
  isTravellingExpenseNature,
  type SupplierInvoiceCategory,
} from '@/lib/finance-intelligence/payment-invoice-category';
import { applyCostCentreManagerStage, isCostCentreManagerStage, isDlpcAgegePayment, samePaymentPrincipal } from '@/lib/finance-intelligence/payment-cost-centre';
import { isCorporateOrPlaceholderProjectCode } from '@/lib/finance-intelligence/payment-request-departments';
import {
  paymentAmountPaid,
  paymentBalance,
  readPaymentDisbursements,
  roundPaymentMoney,
} from '@/lib/finance-intelligence/payment-disbursements';

/** Supplier invoice (PO) or expense (no PO) — both pay a vendor/supplier. */
export const isVendorPaymentType = (paymentType?: string | null) =>
  /supplier invoice|expense payment/i.test(String(paymentType || ''));

const OUTSTANDING_CASH_ADVANCE_STATUSES = [
  'Submitted',
  'Pending Approval',
  'Approved',
  'Ready for Treasury',
  'Partially Paid',
  'Paid',
  'Awaiting Retirement',
  'Retirement Submitted',
  'Treasury Verification',
  'Finance Verification',
] as const;

/** Standing cash-advance allowance. P0467 Fawaz Adeshina may hold three open advances. */
const CASH_ADVANCE_OPEN_ALLOWANCE: Array<{ codes: string[]; limit: number }> = [
  { codes: ['P0467', 'L2770'], limit: 3 },
];

export const cashAdvanceOpenAllowance = (employeeCode: string) => {
  const code = compact(employeeCode).toUpperCase();
  const head = code.split(/[\s:/|-]+/).find(Boolean) || code;
  return CASH_ADVANCE_OPEN_ALLOWANCE.find((item) => item.codes.includes(code) || item.codes.includes(head))?.limit ?? 1;
};

/** Unpaid items sitting with Treasury (or scheduled) that can still be closed without disbursement. */
export const isUnpaidTreasuryPayable = (row: { status?: string | null; paidAt?: string | null }) =>
  /^(ready for treasury|approved|payment scheduled|payment processing|partially paid)$/i.test(compact(row.status))
  && !compact(row.paidAt);

export type CashAdvanceEligibility = {
  employeeCode: string;
  outstandingCount: number;
  canRaise: boolean;
  blocked: boolean;
  message: string;
  activeWaiver: {
    waiverId: string;
    reason: string;
    grantedBy: string;
    createdAt: string;
  } | null;
  outstanding: Array<{
    requestId: string;
    requestNumber: string;
    title: string;
    netAmount: number;
    currencyCode: string;
    status: string;
    currentStage: string;
    submittedAt: string | null;
    paymentSiteCode: string;
  }>;
};

export type CashAdvanceControlsWorkspace = {
  generatedAt: string;
  outstanding: PaymentRequestRow[];
  activeWaivers: Array<{
    waiverId: string;
    employeeCode: string;
    reason: string;
    grantedBy: string;
    createdAt: string;
  }>;
  summary: {
    outstandingCount: number;
    awaitingRetirement: number;
    activeWaivers: number;
    blockedEmployees: number;
  };
};

export const CASH_ADVANCE_STATUSES = [
  'Draft',
  'Submitted',
  'Pending Approval',
  'Approved',
  'Ready for Treasury',
  'Partially Paid',
  'Paid',
  'Awaiting Retirement',
  'Retirement Submitted',
  'Treasury Verification',
  'Finance Verification',
  'Retired',
  'Closed',
  'Rejected',
  'Cancelled',
  'Returned',
] as const;

export const SUPPLIER_PAYMENT_STATUSES = [
  'Draft',
  'Submitted',
  'Pending Approval',
  'Finance Review',
  'Approved',
  'Ready for Treasury',
  'Payment Scheduled',
  'Payment Processing',
  'Partially Paid',
  'Paid',
  'Completed',
  'Rejected',
  'Cancelled',
  'Returned',
] as const;

export type PaymentRequestStatus = string;

export type PaymentPostingStatus = 'NotReady' | 'ReadyToPost' | 'Posted' | 'PostingFailed';

export type PaymentRequestRow = {
  requestId: string;
  requestNumber: string;
  paymentType: PaymentRequestType | string;
  requestCategory: string;
  title: string;
  purpose: string;
  businessJustification: string;
  beneficiaryType: string;
  beneficiaryCode: string;
  beneficiaryName: string;
  beneficiaryBankSummary: string;
  description: string;
  grossAmount: number;
  vatAmount: number;
  whtAmount: number;
  retentionAmount: number;
  netAmount: number;
  currencyCode: string;
  companyCode: string;
  paymentSiteCode: string;
  paymentSiteName: string;
  expenseCode: string;
  department: string;
  location: string;
  costCentre: string;
  projectCode: string;
  /** Resolved from the project register for payment details. Not stored on the request. */
  projectName?: string;
  /** Resolved from the project register for payment details. Not stored on the request. */
  projectClient?: string;
  /** Resolved from the project register for financial context. Not stored on the request. */
  projectBudgetedValue?: number;
  /** Live committed project spend in this payment's currency, including this request. Not stored on the request. */
  projectCommittedSpend?: number;
  /** Budget in both currencies, plus commitments in this payment's currency. Not stored on the request. */
  projectCostAnalysis?: ProjectPaymentAnalysis;
  priority: string;
  requiredDate: string | null;
  requesterCode: string;
  requesterName: string;
  requesterJobTitle: string;
  supervisorName: string;
  submittedAt: string | null;
  currentStage: string;
  currentApproverCode: string;
  currentApproverName: string;
  status: PaymentRequestStatus;
  riskLevel: string;
  riskFlags: string;
  overrideOutstandingAdvance: boolean;
  overrideReason: string;
  sageReference: string;
  sourceDocumentNo: string;
  invoiceNumber: string;
  invoiceDate: string | null;
  dueDate: string | null;
  purchaseOrderNo: string;
  deliveryNoteNo: string;
  grnNo: string;
  contractNo: string;
  paidAt: string | null;
  paymentReference: string;
  postingStatus: PaymentPostingStatus;
  postedAt: string | null;
  postedBy: string;
  posting: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
  stageEnteredAt: string | null;
  lastReminderAt: string | null;
  payload: Record<string, unknown>;
  attachments: PaymentRequestAttachment[];
  retirement: Record<string, unknown> | null;
  treasury: Record<string, unknown> | null;
};

export type PaymentRequestAttachment = {
  id: string;
  fileName: string;
  originalName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
  uploadedBy: string;
  /** supporting = request docs; payment-evidence = treasury proof; retirement-evidence = cash advance retirement receipts */
  kind?: 'supporting' | 'payment-evidence' | 'retirement-evidence';
};

export type PaymentRequestsWorkspace = {
  generatedAt: string;
  source: string;
  enabledTypes: PaymentRequestType[];
  summary: {
    totalRequests: number;
    totalValue: number;
    pendingApproval: number;
    pendingValue: number;
    returned: number;
    returnedValue: number;
    approved: number;
    approvedValue: number;
    readyForTreasury: number;
    readyValue: number;
    inProgress: number;
    inProgressValue: number;
    paidThisMonth: number;
    paidValue: number;
    rejected: number;
    rejectedValue: number;
  };
  tabCounts: Record<string, number>;
  rows: PaymentRequestRow[];
  /** Present when list is loaded for a signed-in viewer. */
  viewer?: {
    actorCode: string;
    /** True only for Finance department / Global Super Admin. */
    canViewAll?: boolean;
    /** Line-manager team view (direct reports only). */
    teamMode?: boolean;
    teamReportCount?: number;
    approvableRequestIds: string[];
    editableReturnedRequestIds?: string[];
    cancellableRequestIds?: string[];
  };
};

export type CreatePaymentRequestInput = {
  paymentType: PaymentRequestType;
  title: string;
  purpose?: string;
  businessJustification?: string;
  beneficiaryCode?: string;
  beneficiaryName: string;
  beneficiaryBankSummary?: string;
  description?: string;
  amount: number;
  currencyCode?: string;
  companyCode?: string;
  paymentSiteCode?: string;
  paymentSiteName?: string;
  expenseCode?: string;
  department?: string;
  location?: string;
  costCentre?: string;
  projectCode?: string;
  priority?: string;
  requiredDate?: string;
  requesterCode: string;
  requesterName: string;
  requesterJobTitle?: string;
  supervisorName?: string;
  requestCategory?: string;
  /** Supplier invoice only: po-backed | expense-no-po */
  invoiceCategory?: SupplierInvoiceCategory | string;
  /** Optional nature when invoiceCategory is expense-no-po (Utility, LAWMA, etc.). */
  expenseNature?: string;
  invoiceNumber?: string;
  invoiceDate?: string;
  dueDate?: string;
  vatAmount?: number;
  whtAmount?: number;
  retentionAmount?: number;
  purchaseOrderNo?: string;
  deliveryNoteNo?: string;
  grnNo?: string;
  contractNo?: string;
  overrideOutstandingAdvance?: boolean;
  overrideReason?: string;
  submit?: boolean;
  /**
   * When set, skip the amount matrix and start approval on these stages.
   * Used by telephone allowance: Finance Manager → CFO → MD/CEO.
   */
  fixedApprovalStages?: string[];
  /** Marks the chain so later repairs do not insert Reporting Manager, GM, or HR. */
  lockApprovalChain?: boolean;
  sourceModule?: string;
  telephoneCycleId?: string;
  telephoneCycleCode?: string;
  /**
   * When set, these rows replace the single "Submitted" action.
   * Used so telephone allowance shows the requester, then HR, before Finance Manager.
   */
  openingHistory?: Array<{
    actionType: string;
    stage: string;
    actorCode?: string;
    actorName: string;
    comment?: string;
    createdAt?: string;
  }>;
  actor: string;
  /** Final metadata already saved to disk (optional). */
  attachments?: PaymentRequestAttachment[];
  /** Raw uploads to persist during create (supplier invoices require at least one). */
  attachmentUploads?: Array<{
    fileName: string;
    mimeType?: string;
    contentBase64: string;
  }>;
};

const compact = (value: unknown) => String(value ?? '').trim();
const nowIso = () => new Date().toISOString();

const refreshProjectPaymentCosts = () => {
  void import('@/lib/projects-engineering/payment-cost-store')
    .then((mod) => mod.refreshProjectPaymentCosts())
    .catch((error) => console.error('[payment-requests] project portal cost sync failed', error));
};
const moneyRound = (value: number) => Math.round(value * 10000) / 10000;

const resolveInitialStage = async (
  amount: number,
  paymentType: PaymentRequestType,
  context?: {
    currencyCode?: string;
    department?: string;
    projectCode?: string;
    requesterCode?: string;
    supervisorName?: string;
    expenseNature?: string;
    costCentre?: string;
    location?: string;
    paymentSiteCode?: string;
    companyCode?: string;
  },
) => {
  const withCostCentre = (stages: string[]) => applyCostCentreManagerStage(stages, {
    costCentre: context?.costCentre,
    requesterCode: context?.requesterCode,
    department: context?.department,
    projectCode: context?.projectCode,
    supervisorName: context?.supervisorName,
    paymentType,
    location: context?.location,
    paymentSiteCode: context?.paymentSiteCode,
    companyCode: context?.companyCode,
  });
  try {
    const matched = await resolveApprovalChain({
      amount,
      currencyCode: context?.currencyCode || 'NGN',
      department: context?.department,
      projectCode: context?.projectCode,
      requesterCode: context?.requesterCode,
      supervisorName: context?.supervisorName,
      costCentre: context?.costCentre,
      includeDepartmentMdLast: true,
    });
    if (matched) {
      let stages = applyHrManagerAfterReportingManager(matched.stages, context?.expenseNature);
      stages = await withCostCentre(stages);
      stages = await applyGmApprovesOnceBeforeCfo({
        stages,
        requesterCode: context?.requesterCode,
        supervisorName: context?.supervisorName,
        projectCode: context?.projectCode,
        department: context?.department,
        paymentType,
        costCentre: context?.costCentre,
      });
      stages = placeDepartmentMdCeoLast(stages, context?.department, matched.amountNgn);
      return {
        stage: stages[0] || matched.currentStage,
        status: 'Pending Approval' as const,
        matrixRuleName: matched.ruleName,
        approvalLevel: stages.length || matched.approvalLevel,
        stages,
        pathType: matched.pathType,
        amountNgn: matched.amountNgn,
        fxRate: matched.fxRate,
        fxRateDate: matched.fxRateDate,
        fxSource: matched.fxSource,
      };
    }
  } catch (error) {
    if (error instanceof Error && /cost centre/i.test(error.message)) throw error;
    console.error('[payment-requests] approval chain resolve failed; using fallback stage', error);
  }

  // Safe fallback if matrix unavailable — still convert for consistent NGN routing metadata.
  const converted = await convertAmountToNgn(amount, context?.currencyCode || 'NGN').catch(() => ({
    amountNgn: amount,
    fxRate: 1,
    fxRateDate: new Date().toISOString().slice(0, 10),
    fxSource: 'Fallback',
  }));
  const isProject = isProjectPaymentPath({
    department: context?.department,
    projectCode: context?.projectCode,
  });
  const amountNgn = Number(converted.amountNgn || amount || 0);
  let fallbackStages: string[];
  let matrixRuleName: string | null = null;
  if (isProject) {
    if (amountNgn <= 200000) {
      fallbackStages = ['Reporting Manager', 'Project Manager', 'Cost Controller', 'Finance Manager'];
      matrixRuleName = 'PROJ_LE_200K';
    } else if (amountNgn <= 5000000) {
      fallbackStages = ['Reporting Manager', 'Project Manager', 'Cost Controller', 'Finance Manager', 'GM', 'CFO'];
      matrixRuleName = 'PROJ_LE_5M';
    } else {
      fallbackStages = ['Reporting Manager', 'Project Manager', 'Cost Controller', 'Finance Manager', 'GM', 'CFO', 'MD/CEO'];
      matrixRuleName = 'PROJ_GT_5M';
    }
  } else if (amountNgn <= 200000) {
    fallbackStages = ['Reporting Manager', 'Finance Manager'];
    matrixRuleName = 'NONPROJ_LE_200K';
  } else if (amountNgn <= 1000000) {
    fallbackStages = ['Reporting Manager', 'Finance Manager', 'CFO'];
    matrixRuleName = 'NONPROJ_LE_1M';
  } else {
    fallbackStages = ['Reporting Manager', 'Finance Manager', 'CFO', 'MD/CEO'];
    matrixRuleName = 'NONPROJ_GT_1M';
  }
  fallbackStages = applyProjectReportingManagerFirst(fallbackStages, isProject ? 'Project' : 'Non-project');
  fallbackStages = await applyMdLineManagerLastApproverRule({
    stages: fallbackStages,
    amountNgn,
    pathType: isProject ? 'Project' : 'Non-project',
    requesterCode: context?.requesterCode,
    supervisorName: context?.supervisorName,
    department: context?.department,
    includeDepartmentMdLast: true,
  });
  fallbackStages = await skipProjectReportingManagerWhenSameAsPm({
    stages: fallbackStages,
    requesterCode: context?.requesterCode,
    supervisorName: context?.supervisorName,
    projectCode: context?.projectCode,
    department: context?.department,
    paymentType,
  });
  fallbackStages = await applyGmApprovesOnceBeforeCfo({
    stages: fallbackStages,
    requesterCode: context?.requesterCode,
    supervisorName: context?.supervisorName,
    projectCode: context?.projectCode,
    department: context?.department,
    paymentType,
    costCentre: context?.costCentre,
  });
  fallbackStages = applyHrManagerAfterReportingManager(fallbackStages, context?.expenseNature);
  fallbackStages = await withCostCentre(fallbackStages);
  fallbackStages = placeDepartmentMdCeoLast(fallbackStages, context?.department, amountNgn);
  return {
    stage: fallbackStages[0],
    status: 'Pending Approval' as const,
    matrixRuleName,
    approvalLevel: fallbackStages.length,
    stages: fallbackStages,
    pathType: isProject ? 'Project' as const : 'Non-project' as const,
    amountNgn: converted.amountNgn,
    fxRate: converted.fxRate,
    fxRateDate: converted.fxRateDate,
    fxSource: converted.fxSource,
  };
};

const mapRow = (row: Record<string, unknown>): PaymentRequestRow => {
  const parseJson = <T,>(value: unknown, fallback: T): T => {
    if (!value) return fallback;
    try {
      return JSON.parse(String(value)) as T;
    } catch {
      return fallback;
    }
  };
  return {
    requestId: compact(row.RequestId),
    requestNumber: compact(row.RequestNumber),
    paymentType: compact(row.PaymentType),
    requestCategory: compact(row.RequestCategory),
    title: compact(row.Title),
    purpose: compact(row.Purpose),
    businessJustification: compact(row.BusinessJustification),
    beneficiaryType: compact(row.BeneficiaryType),
    beneficiaryCode: compact(row.BeneficiaryCode),
    beneficiaryName: compact(row.BeneficiaryName),
    beneficiaryBankSummary: compact(row.BeneficiaryBankSummary),
    description: compact(row.Description),
    grossAmount: Number(row.GrossAmount || 0),
    vatAmount: Number(row.VatAmount || 0),
    whtAmount: Number(row.WhtAmount || 0),
    retentionAmount: Number(row.RetentionAmount || 0),
    netAmount: Number(row.NetAmount || 0),
    currencyCode: compact(row.CurrencyCode) || 'NGN',
    companyCode: compact(row.CompanyCode),
    paymentSiteCode: compact(row.PaymentSiteCode) || compact(row.CompanyCode),
    paymentSiteName: compact(row.PaymentSiteName),
    expenseCode: compact(row.ExpenseCode),
    department: compact(row.Department),
    location: compact(row.Location),
    costCentre: compact(row.CostCentre),
    projectCode: compact(row.ProjectCode),
    priority: compact(row.Priority) || 'Normal',
    requiredDate: row.RequiredDate ? new Date(String(row.RequiredDate)).toISOString() : null,
    requesterCode: compact(row.RequesterCode),
    requesterName: compact(row.RequesterName),
    requesterJobTitle: compact(row.RequesterJobTitle),
    supervisorName: compact(row.SupervisorName),
    submittedAt: row.SubmittedAt ? new Date(String(row.SubmittedAt)).toISOString() : null,
    currentStage: compact(row.CurrentStage),
    currentApproverCode: compact(row.CurrentApproverCode),
    currentApproverName: compact(row.CurrentApproverName),
    status: compact(row.Status) || 'Draft',
    riskLevel: compact(row.RiskLevel) || 'Normal',
    riskFlags: compact(row.RiskFlags),
    overrideOutstandingAdvance: Boolean(row.OverrideOutstandingAdvance),
    overrideReason: compact(row.OverrideReason),
    sageReference: compact(row.SageReference),
    sourceDocumentNo: compact(row.SourceDocumentNo),
    invoiceNumber: compact(row.InvoiceNumber),
    invoiceDate: row.InvoiceDate ? new Date(String(row.InvoiceDate)).toISOString() : null,
    dueDate: row.DueDate ? new Date(String(row.DueDate)).toISOString() : null,
    purchaseOrderNo: compact(row.PurchaseOrderNo),
    deliveryNoteNo: compact(row.DeliveryNoteNo),
    grnNo: compact(row.GrnNo),
    contractNo: compact(row.ContractNo),
    paidAt: row.PaidAt ? new Date(String(row.PaidAt)).toISOString() : null,
    paymentReference: compact(row.PaymentReference),
    postingStatus: (compact(row.PostingStatus) as PaymentPostingStatus) || 'NotReady',
    postedAt: row.PostedAt ? new Date(String(row.PostedAt)).toISOString() : null,
    postedBy: compact(row.PostedBy),
    posting: parseJson(row.PostingJson, null),
    createdAt: row.CreatedAt ? new Date(String(row.CreatedAt)).toISOString() : nowIso(),
    updatedAt: row.UpdatedAt ? new Date(String(row.UpdatedAt)).toISOString() : nowIso(),
    stageEnteredAt: row.StageEnteredAt ? new Date(String(row.StageEnteredAt)).toISOString() : null,
    lastReminderAt: row.LastReminderAt ? new Date(String(row.LastReminderAt)).toISOString() : null,
    payload: parseJson(row.PayloadJson, {}),
    attachments: parseJson(row.AttachmentsJson, []) as PaymentRequestAttachment[],
    retirement: parseJson(row.RetirementJson, null),
    treasury: parseJson(row.TreasuryJson, null),
  };
};

const emptyWorkspace = (): PaymentRequestsWorkspace => ({
  generatedAt: nowIso(),
  source: 'DLE Enterprise · finance.PaymentRequests',
  enabledTypes: [...PAYMENT_TYPES],
  summary: {
    totalRequests: 0,
    totalValue: 0,
    pendingApproval: 0,
    pendingValue: 0,
    returned: 0,
    returnedValue: 0,
    approved: 0,
    approvedValue: 0,
    readyForTreasury: 0,
    readyValue: 0,
    inProgress: 0,
    inProgressValue: 0,
    paidThisMonth: 0,
    paidValue: 0,
    rejected: 0,
    rejectedValue: 0,
  },
  tabCounts: {
    all: 0,
    mine: 0,
    drafts: 0,
    pending: 0,
    returned: 0,
    approved: 0,
    ready: 0,
    paid: 0,
    rejected: 0,
    retirement: 0,
    awaitingRetirement: 0,
  },
  rows: [],
});

const listRows = async (input?: {
  paymentType?: string;
  status?: string;
  requesterCode?: string;
  mineFor?: string;
  /** When set without view-all rights, restrict to requester / approver / beneficiary. */
  scopedToActorCode?: string;
  /** Line manager: payments raised by or for these employee codes. Empty array means no rows. */
  teamEmployeeCodes?: string[];
  /** Inbox: only pending items assigned to this approver. */
  awaitingApproverCode?: string;
  /** Inbox for MD/CEO: also include the MD/CEO stage even if the seat code differs. */
  includeMdCeoStage?: boolean;
  /** When true, never return unscoped rows (fail closed). */
  requireActorScope?: boolean;
}): Promise<PaymentRequestRow[]> => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return [];
  try {
    const request = pool.request();
    let where = '1=1';
    if (input?.paymentType) {
      request.input('paymentType', sql.NVarChar(80), input.paymentType);
      where += ' AND [PaymentType] = @paymentType';
    }
    if (input?.status) {
      request.input('status', sql.NVarChar(40), input.status);
      where += ' AND [Status] = @status';
    }
    const awaitingApprover = compact(input?.awaitingApproverCode);
    const mineFor = compact(input?.requesterCode || input?.mineFor);
    const scopedActor = compact(input?.scopedToActorCode);
    const teamCodes = Array.isArray(input?.teamEmployeeCodes)
      ? [...new Set(input.teamEmployeeCodes.map(compact).filter(Boolean))].slice(0, 80)
      : null;
    if (awaitingApprover) {
      const approverCodes = paymentApproverCodeVariants(awaitingApprover);
      approverCodes.forEach((code, index) => request.input(`approver${index}`, sql.NVarChar(60), code));
      const approverIn = approverCodes.map((_, index) => `@approver${index}`).join(', ');
      where += ` AND [Status] IN (N'Pending Approval', N'Submitted', N'Finance Review') AND (
  [CurrentApproverCode] IN (${approverIn})
  ${input?.includeMdCeoStage ? `OR [CurrentApproverCode] = N'P0413' OR LOWER(ISNULL([CurrentStage], N'')) LIKE N'%md%' OR LOWER(ISNULL([CurrentStage], N'')) LIKE N'%managing director%'` : ''}
)`;
    } else if (mineFor) {
      const mineCodes = paymentApproverCodeVariants(mineFor);
      mineCodes.forEach((code, index) => request.input(`requester${index}`, sql.NVarChar(60), code));
      where += ` AND [RequesterCode] IN (${mineCodes.map((_, index) => `@requester${index}`).join(', ')})`;
    } else if (teamCodes) {
      if (!teamCodes.length) return [];
      const placeholders = teamCodes.map((_, index) => `@team${index}`);
      teamCodes.forEach((code, index) => request.input(`team${index}`, sql.NVarChar(60), code));
      where += ` AND ([RequesterCode] IN (${placeholders.join(', ')}) OR [BeneficiaryCode] IN (${placeholders.join(', ')}))`;
    } else if (scopedActor) {
      const scopedCodes = paymentApproverCodeVariants(scopedActor);
      scopedCodes.forEach((code, index) => request.input(`scopedActor${index}`, sql.NVarChar(60), code));
      const scopedIn = scopedCodes.map((_, index) => `@scopedActor${index}`).join(', ');
      where += ` AND (
  [RequesterCode] IN (${scopedIn})
  OR [CurrentApproverCode] IN (${scopedIn})
  OR [BeneficiaryCode] IN (${scopedIn})
)`;
    } else if (input?.requireActorScope) {
      // Fail closed: missing actor identity must never return the full payment queue.
      return [];
    }
    const result = await request.query(`
SELECT *
FROM [finance].[PaymentRequests]
WHERE ${where}
ORDER BY COALESCE([SubmittedAt], [CreatedAt]) DESC
`);
    return (result.recordset || []).map((row: Record<string, unknown>) => mapRow(row));
  } catch {
    return [];
  }
};

const attachProjectCostAnalysis = async (request: PaymentRequestRow) => {
  const projectMeta = await lookupPaymentProjectMeta(request.projectCode);
  request.projectName = projectMeta.name || request.projectName;
  request.projectClient = projectMeta.client || request.projectClient;
  if (!request.projectCode || isCorporateOrPlaceholderProjectCode(request.projectCode)) {
    request.projectBudgetedValue = undefined;
    request.projectCommittedSpend = undefined;
    request.projectCostAnalysis = undefined;
    return;
  }
  const position = await paymentPositionForProject(request.projectCode).catch(() => null);
  const analysis = analyzeProjectPayment({
    project: projectMeta,
    lines: position?.lines || [],
    requestId: request.requestId,
    currencyCode: request.currencyCode,
    netAmount: request.netAmount,
    paymentType: request.paymentType,
    amountNgn: Number(request.payload?.amountNgn),
    status: request.status,
  });
  request.projectCostAnalysis = analysis;
  request.projectBudgetedValue = analysis.budget;
  request.projectCommittedSpend = analysis.committed;
};

export const getPaymentRequestById = async (requestId: string): Promise<PaymentRequestRow | null> => {
  const id = compact(requestId);
  if (!id) return null;
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return null;
  try {
    const result = await pool.request()
      .input('RequestId', sql.NVarChar(60), id)
      .query(`
SELECT TOP 1 *
FROM [finance].[PaymentRequests]
WHERE [RequestId] = @RequestId OR [RequestNumber] = @RequestId
`);
    const row = result.recordset?.[0] as Record<string, unknown> | undefined;
    if (!row) return null;
    const mapped = mapRow(row);
    await attachProjectCostAnalysis(mapped);
    return mapped;
  } catch {
    return null;
  }
};

export type PaymentRequestActionRow = {
  actionId: string;
  requestId: string;
  actionType: string;
  stage: string;
  actorName: string;
  actorCode: string;
  comment: string;
  reason: string;
  createdAt: string;
};

export type PaymentRequestCommentRow = {
  commentId: string;
  requestId: string;
  actorCode: string;
  actorName: string;
  body: string;
  createdAt: string;
};

/** Document / PDF action history shows only submission and approvals. */
export {
  filterDocumentPaymentActions,
  isDocumentVisiblePaymentAction,
} from '@/lib/finance-intelligence/payment-action-visibility';

export const listPaymentRequestActions = async (requestId: string): Promise<PaymentRequestActionRow[]> => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return [];
  try {
    const result = await pool.request()
      .input('RequestId', sql.NVarChar(60), requestId)
      .query(`
SELECT TOP 100 [ActionId], [RequestId], [ActionType], [Stage], [ActorCode], [ActorName], [Comment], [Reason], [CreatedAt]
FROM [finance].[PaymentRequestActions]
WHERE [RequestId] = @RequestId
ORDER BY [CreatedAt] DESC
`);
    return (result.recordset || []).map((row: Record<string, unknown>) => ({
      actionId: compact(row.ActionId),
      requestId: compact(row.RequestId),
      actionType: compact(row.ActionType),
      stage: compact(row.Stage),
      actorCode: compact(row.ActorCode),
      actorName: compact(row.ActorName),
      comment: compact(row.Comment),
      reason: compact(row.Reason),
      createdAt: row.CreatedAt ? new Date(String(row.CreatedAt)).toISOString() : nowIso(),
    }));
  } catch {
    return [];
  }
};

/** True when any Approve action has been recorded for this request. */
export const paymentRequestHasApprovalAction = async (requestId: string) => {
  const actions = await listPaymentRequestActions(requestId);
  return actions.some((action) => /approve/i.test(action.actionType));
};

/** Request ids that already have at least one Approve action (for requester edit/cancel gates). */
export const listRequestIdsWithApprovalActions = async (requestIds: string[]): Promise<Set<string>> => {
  const ids = [...new Set(requestIds.map((id) => compact(id)).filter(Boolean))];
  const approved = new Set<string>();
  if (!ids.length) return approved;
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return approved;
  try {
    // Keep batches small for SQL parameter limits.
    for (let offset = 0; offset < ids.length; offset += 40) {
      const chunk = ids.slice(offset, offset + 40);
      const request = pool.request();
      chunk.forEach((id, index) => {
        request.input(`id${index}`, sql.NVarChar(60), id);
      });
      const inList = chunk.map((_, index) => `@id${index}`).join(', ');
      const result = await request.query(`
SELECT DISTINCT [RequestId]
FROM [finance].[PaymentRequestActions]
WHERE [RequestId] IN (${inList})
  AND LOWER([ActionType]) LIKE N'%approve%'
`);
      for (const row of result.recordset || []) {
        const id = compact(row.RequestId);
        if (id) approved.add(id);
      }
    }
  } catch {
    // Fall back to empty — callers treat unknown as "not approved yet" only when status allows.
  }
  return approved;
};

export const listPaymentRequestComments = async (requestId: string): Promise<PaymentRequestCommentRow[]> => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return [];
  try {
    const result = await pool.request()
      .input('RequestId', sql.NVarChar(60), requestId)
      .query(`
SELECT TOP 200 [CommentId], [RequestId], [ActorCode], [ActorName], [Body], [CreatedAt]
FROM [finance].[PaymentRequestComments]
WHERE [RequestId] = @RequestId
ORDER BY [CreatedAt] ASC
`);
    return (result.recordset || []).map((row: Record<string, unknown>) => ({
      commentId: compact(row.CommentId),
      requestId: compact(row.RequestId),
      actorCode: compact(row.ActorCode),
      actorName: compact(row.ActorName),
      body: compact(row.Body),
      createdAt: row.CreatedAt ? new Date(String(row.CreatedAt)).toISOString() : nowIso(),
    }));
  } catch {
    return [];
  }
};

export const addPaymentRequestComment = async (input: {
  requestId: string;
  actor: string;
  actorCode: string;
  body: string;
  baseUrl?: string | null;
}) => {
  const request = await getPaymentRequestById(input.requestId);
  if (!request) throw new Error('Payment request not found.');
  const body = compact(input.body);
  if (body.length < 2) throw new Error('Enter a comment before sending.');
  if (body.length > 4000) throw new Error('Comment must be 4,000 characters or fewer.');

  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) throw new Error('Finance database is not available.');
  const commentId = `PRC-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  await pool.request()
    .input('CommentId', sql.NVarChar(60), commentId)
    .input('RequestId', sql.NVarChar(60), request.requestId)
    .input('ActorCode', sql.NVarChar(60), compact(input.actorCode) || null)
    .input('ActorName', sql.NVarChar(200), compact(input.actor) || 'Finance User')
    .input('Body', sql.NVarChar(sql.MAX), body)
    .query(`
INSERT INTO [finance].[PaymentRequestComments]
  ([CommentId], [RequestId], [ActorCode], [ActorName], [Body])
VALUES
  (@CommentId, @RequestId, @ActorCode, @ActorName, @Body)
`);

  const actorCode = compact(input.actorCode).toLowerCase();
  const isInitiator = actorCode
    && (
      compact(request.requesterCode).toLowerCase() === actorCode
      || (request.paymentType === 'Cash Advance Payment' && compact(request.beneficiaryCode).toLowerCase() === actorCode)
    );
  const recipientCode = isInitiator ? compact(request.currentApproverCode) : compact(request.requesterCode);
  const recipientName = isInitiator
    ? compact(request.currentApproverName).replace(/\s*\(Delegated.*$/i, '')
    : compact(request.requesterName);
  await notifyPaymentClarificationComment({
    request,
    actorName: compact(input.actor) || 'Finance User',
    actorCode: compact(input.actorCode),
    comment: body,
    recipientCode,
    recipientName,
    baseUrl: input.baseUrl,
  }).catch((error) => console.error('[payment-requests] comment notification failed', error));

  return {
    comment: {
      commentId,
      requestId: request.requestId,
      actorCode: compact(input.actorCode),
      actorName: compact(input.actor) || 'Finance User',
      body,
      createdAt: nowIso(),
    } satisfies PaymentRequestCommentRow,
    comments: await listPaymentRequestComments(request.requestId),
    request,
  };
};

const assignCurrentApprover = async (input: {
  requestId: string;
  stage: string;
  requesterCode?: string;
  projectCode?: string;
  department?: string;
  costCentre?: string;
  supervisorName?: string;
  paymentType?: string;
  location?: string;
  paymentSiteCode?: string;
  companyCode?: string;
}) => {
  let location = input.location;
  let paymentSiteCode = input.paymentSiteCode;
  let companyCode = input.companyCode;
  if (input.requestId && (!location || !paymentSiteCode)) {
    const existing = await getPaymentRequestById(input.requestId);
    location = location || existing?.location;
    paymentSiteCode = paymentSiteCode || existing?.paymentSiteCode;
    companyCode = companyCode || existing?.companyCode;
  }
  const approver = await resolvePaymentStageApprover({
    stage: input.stage,
    requesterCode: input.requesterCode,
    projectCode: input.projectCode,
    department: input.department,
    costCentre: input.costCentre,
    supervisorName: input.supervisorName,
    paymentType: input.paymentType,
    location,
    paymentSiteCode,
    companyCode,
  });
  if (!approver.code && isReportingManagerStage(input.stage)) {
    await assertReportingManagerRoutable({
      stage: input.stage,
      requesterCode: input.requesterCode,
      department: input.department,
    });
    // assertReportingManagerRoutable throws when unroutable; reaching here means the
    // directory resolved a manager but the stage lookup did not, which is still unsafe.
    throw new Error(`The ${input.stage} approver could not be resolved for this request. Ask HR to confirm the requester's reporting manager in HRIS.`);
  }
  const displayName = approver.delegatedFrom
    ? `${approver.name} (Delegated from ${approver.delegatedFrom.name || approver.delegatedFrom.code})`
    : (approver.name || input.stage);
  const pool = await ensureFinanceDb().catch(() => null);
  if (pool) {
    try {
      await pool.request()
        .input('RequestId', sql.NVarChar(60), input.requestId)
        .input('ApproverCode', sql.NVarChar(60), approver.code || null)
        .input('ApproverName', sql.NVarChar(200), displayName)
        .query(`
UPDATE [finance].[PaymentRequests]
SET [CurrentApproverCode] = @ApproverCode,
    [CurrentApproverName] = @ApproverName,
    [StageEnteredAt] = SYSUTCDATETIME(),
    [LastReminderAt] = NULL,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
    } catch {
      // best-effort — StageEnteredAt/LastReminderAt may not exist until schema migrate
      try {
        await pool.request()
          .input('RequestId', sql.NVarChar(60), input.requestId)
          .input('ApproverCode', sql.NVarChar(60), approver.code || null)
          .input('ApproverName', sql.NVarChar(200), displayName)
          .query(`
UPDATE [finance].[PaymentRequests]
SET [CurrentApproverCode] = @ApproverCode,
    [CurrentApproverName] = @ApproverName,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
      } catch {
        // ignore
      }
    }
  }
  return approver;
};

/**
 * Persist the current-stage employee code when only a display name was stored.
 * Inbox matching is by CurrentApproverCode, so a name-only assignee is invisible
 * to the approver (and mail cannot resolve their mailbox).
 */
export const repairPendingMissingApproverCodes = async (options?: {
  requestId?: string;
  notify?: boolean;
}) => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return { repaired: [] as Array<{ requestId: string; requestNumber: string; code: string; name: string }> };
  let rows: Array<{
    RequestId?: string;
    RequestNumber?: string;
    CurrentStage?: string;
    CurrentApproverCode?: string | null;
    CurrentApproverName?: string | null;
    RequesterCode?: string | null;
    ProjectCode?: string | null;
    Department?: string | null;
    CostCentre?: string | null;
    PaymentType?: string | null;
    SupervisorName?: string | null;
  }> = [];
  try {
    const result = await pool.request()
      .input('RequestId', sql.NVarChar(60), compact(options?.requestId) || null)
      .query(`
SELECT RequestId, RequestNumber, CurrentStage, CurrentApproverCode, CurrentApproverName,
       RequesterCode, ProjectCode, Department, CostCentre, PaymentType, SupervisorName
FROM [finance].[PaymentRequests]
WHERE [Status] IN (N'Pending Approval', N'Submitted', N'Finance Review')
  AND (CurrentApproverCode IS NULL OR LTRIM(RTRIM(CurrentApproverCode)) = N'')
  AND (@RequestId IS NULL OR RequestId = @RequestId)
`);
    rows = result.recordset || [];
  } catch (error) {
    console.error('[payment-requests] repairPendingMissingApproverCodes list failed', error);
    return { repaired: [] as Array<{ requestId: string; requestNumber: string; code: string; name: string }> };
  }

  const repaired: Array<{ requestId: string; requestNumber: string; code: string; name: string }> = [];
  const shouldNotify = options?.notify !== false;
  for (const row of rows) {
    const requestId = compact(row.RequestId);
    const stage = compact(row.CurrentStage);
    if (!requestId || !stage) continue;
    try {
      const approver = await assignCurrentApprover({
        requestId,
        stage,
        requesterCode: compact(row.RequesterCode),
        projectCode: compact(row.ProjectCode),
        department: compact(row.Department),
        costCentre: compact(row.CostCentre),
        supervisorName: compact(row.SupervisorName),
        paymentType: compact(row.PaymentType),
      });
      if (!compact(approver.code)) continue;
      repaired.push({
        requestId,
        requestNumber: compact(row.RequestNumber),
        code: compact(approver.code),
        name: compact(approver.name),
      });
      await logAction({
        requestId,
        actionType: 'repair-approver',
        stage,
        actorName: 'System',
        actorCode: 'system',
        comment: `Assigned ${approver.name || approver.code} (${approver.code}) as ${stage} after the request was stored with a name but no employee code.`,
      });
      if (shouldNotify) {
        const fresh = await getPaymentRequestById(requestId);
        if (fresh) {
          await notifyPaymentApprovalRequired({
            request: fresh,
            stage,
            actorName: 'System',
          });
        }
      }
    } catch (error) {
      console.error('[payment-requests] repairPendingMissingApproverCodes failed', requestId, error);
    }
  }
  return { repaired };
};

export const repairPendingCostCentreManagerAssignments = async (requestNumber?: string) => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) throw new Error('Finance database is not available.');
  const filter = compact(requestNumber);
  const result = filter
    ? await pool.request()
      .input('RequestNumber', sql.NVarChar(60), filter)
      .query(`
SELECT TOP 50 *
FROM [finance].[PaymentRequests]
WHERE ([RequestNumber] = @RequestNumber OR [RequestId] = @RequestNumber)
  AND [Status] IN (N'Pending Approval', N'Submitted', N'Finance Review')
`)
    : await pool.request().query(`
SELECT TOP 100 *
FROM [finance].[PaymentRequests]
WHERE [Status] IN (N'Pending Approval', N'Submitted', N'Finance Review')
  AND LOWER(ISNULL([CurrentStage], N'')) LIKE N'%cost%centre%manager%'
`);

  const repaired: Array<{ requestNumber: string; from: string; to: string; toName: string }> = [];
  const skipped: Array<{ requestNumber: string; reason: string }> = [];

  for (const raw of result.recordset || []) {
    const row = mapRow(raw as Record<string, unknown>);
    if (!isCostCentreManagerStage(row.currentStage)) {
      skipped.push({ requestNumber: row.requestNumber, reason: `stage is ${row.currentStage || 'blank'}` });
      continue;
    }
    const approver = await assignCurrentApprover({
      requestId: row.requestId,
      stage: row.currentStage,
      requesterCode: row.requesterCode,
      projectCode: row.projectCode,
      department: row.department,
      costCentre: row.costCentre,
      supervisorName: row.supervisorName,
      paymentType: row.paymentType,
    });
    const previous = compact(row.currentApproverCode).toUpperCase();
    const next = compact(approver.code).toUpperCase();
    if (!next) {
      skipped.push({ requestNumber: row.requestNumber, reason: 'no cost centre manager resolved' });
      continue;
    }
    if (previous === next) {
      skipped.push({ requestNumber: row.requestNumber, reason: `already ${approver.code}` });
      continue;
    }
    await logAction({
      requestId: row.requestId,
      actionType: 'repair-stages',
      stage: row.currentStage,
      actorName: 'System',
      actorCode: 'system',
      comment: `Re-routed Cost Centre Manager from ${row.currentApproverName || row.currentApproverCode || 'unassigned'} to ${approver.name} (${approver.code}) using the HR-confirmed department line manager.`,
    });
    const refreshed = (await getPaymentRequestById(row.requestId)) || row;
    await notifyPaymentApprovalRequired({
      request: refreshed,
      stage: row.currentStage,
      actorName: 'System',
      baseUrl: resolveWorkflowLinkOrigin(),
    }).catch((error) => console.error('[payment-requests] cost-centre reroute notification failed', error));
    repaired.push({
      requestNumber: row.requestNumber,
      from: row.currentApproverCode || row.currentApproverName || 'unassigned',
      to: approver.code,
      toName: approver.name,
    });
  }

  return { repaired, skipped };
};

const stagesFromPayload = (payload: Record<string, unknown>) => {
  const raw = payload.stages;
  if (Array.isArray(raw)) return raw.map((item) => compact(item)).filter(Boolean);
  return [] as string[];
};

const defaultStagesForPayment = (paymentType: string, projectCode?: string | null, department?: string | null) => {
  const isProject = isProjectPaymentPath({ projectCode, department });
  if (isVendorPaymentType(paymentType)) {
    return isProject
      ? ['Reporting Manager', 'Project Manager', 'Cost Controller', 'Finance Manager']
      : ['Finance Manager'];
  }
  return isProject
    ? ['Reporting Manager', 'Project Manager', 'Cost Controller', 'Finance Manager']
    : ['Reporting Manager', 'Finance Manager'];
};

const persistPayloadStages = async (
  requestId: string,
  payload: Record<string, unknown>,
  stages: string[],
  extras?: Record<string, unknown>,
) => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return { ...payload, ...extras, stages };
  const nextPayload = { ...payload, ...extras, stages };
  try {
    await pool.request()
      .input('RequestId', sql.NVarChar(60), requestId)
      .input('PayloadJson', sql.NVarChar(sql.MAX), JSON.stringify(nextPayload))
      .query(`
UPDATE [finance].[PaymentRequests]
SET [PayloadJson] = @PayloadJson,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
  } catch {
    // best-effort
  }
  return nextPayload;
};

/** True when a project request is still sitting with the PM and nobody has approved yet. */
const canInsertProjectReportingManager = async (row: PaymentRequestRow) => {
  if (!/pending|submitted|finance review/i.test(compact(row.status))) return false;
  if (!/project manager/i.test(compact(row.currentStage))) return false;
  const actions = await listPaymentRequestActions(row.requestId);
  return !actions.some((action) => /approve/i.test(action.actionType));
};

/** Re-resolve Approval Limits when payload.stages is missing/incomplete or amount band changed. */
const ensureApprovalStages = async (row: PaymentRequestRow): Promise<string[]> => {
  const existing = stagesFromPayload(row.payload);
  if (row.payload?.approvalChainLocked === true) {
    return existing.length ? existing : ['Finance Manager', 'CFO', 'MD/CEO'];
  }
  const hasFinanceManager = existing.some((stage) => /finance manager/i.test(stage));
  const onlyReportingManager = existing.length === 1 && /reporting manager|line manager|supervisor/i.test(existing[0]);

  let matchedStages: string[] | null = null;
  let matchedMeta: {
    matrixRuleName: string;
    approvalLevel: number;
    pathType: string;
    amountNgn: number;
    fxRate: number;
    fxRateDate: string;
    fxSource: string;
  } | null = null;
  try {
    const matched = await resolveApprovalChain({
      amount: row.netAmount,
      currencyCode: row.currencyCode || 'NGN',
      department: row.department,
      projectCode: row.projectCode,
      requesterCode: row.requesterCode,
      supervisorName: row.supervisorName,
      costCentre: row.costCentre,
    });
    if (matched?.stages?.length) {
      let nextStages = applyHrManagerAfterReportingManager(
        matched.stages,
        compact(row.payload?.expenseNature),
      );
      if (compact(row.costCentre)) {
        nextStages = await applyCostCentreManagerStage(nextStages, {
          costCentre: row.costCentre,
          requesterCode: row.requesterCode,
          department: row.department,
          projectCode: row.projectCode,
          supervisorName: row.supervisorName,
          paymentType: row.paymentType,
          location: row.location,
          paymentSiteCode: row.paymentSiteCode,
          companyCode: row.companyCode,
        }).catch(() => nextStages);
      }
      nextStages = await applyGmApprovesOnceBeforeCfo({
        stages: nextStages,
        requesterCode: row.requesterCode,
        supervisorName: row.supervisorName,
        projectCode: row.projectCode,
        department: row.department,
        paymentType: row.paymentType,
        costCentre: row.costCentre,
      });
      matchedStages = nextStages;
      matchedMeta = {
        matrixRuleName: matched.ruleName,
        approvalLevel: nextStages.length || matched.approvalLevel,
        pathType: matched.pathType,
        amountNgn: matched.amountNgn,
        fxRate: matched.fxRate,
        fxRateDate: matched.fxRateDate,
        fxSource: matched.fxSource,
      };
    }
  } catch (error) {
    console.error('[payment-requests] ensureApprovalStages re-resolve failed', error);
  }

  const stagesEqual = (left: string[], right: string[]) =>
    left.length === right.length
    && left.every((stage, index) => stage.toLowerCase() === right[index].toLowerCase());

  const currency = compact(row.currencyCode).toUpperCase() || 'NGN';
  const storedFxRate = Number(row.payload?.fxRate);
  const storedAmountNgn = Number(row.payload?.amountNgn);
  const storedFxSource = compact(row.payload?.fxSource);
  const needsFxRepair = currency !== 'NGN' && (
    !Number.isFinite(storedAmountNgn)
    || storedAmountNgn <= 0
    || !Number.isFinite(storedFxRate)
    || storedFxRate <= 0
    || !compact(row.payload?.fxRateDate)
    || !storedFxSource
    || /seed|fallback/i.test(storedFxSource)
  );

  const travellingNeedsHr = isTravellingExpenseNature(compact(row.payload?.expenseNature))
    && existing.length > 0
    && !existing.some((stage) => /hr\s*manager/i.test(stage));

  const inFlightProjectWithoutRm = Boolean(
    existing.length
    && !/draft/i.test(compact(row.status))
    && isProjectChainWithoutReportingManager(existing)
    && !(await canInsertProjectReportingManager(row)),
  );
  const matchedForRow = inFlightProjectWithoutRm && matchedStages
    ? (() => {
      const withoutRm = stripLeadingReportingManager(matchedStages);
      const prefixMatches = existing.every((stage, index) =>
        compact(stage).toLowerCase() === compact(withoutRm[index] || '').toLowerCase());
      if (prefixMatches && withoutRm.length >= existing.length) {
        return applyHrManagerAfterReportingManager(
          [...existing, ...withoutRm.slice(existing.length)],
          compact(row.payload?.expenseNature),
        );
      }
      return existing;
    })()
    : matchedStages;

  const stageMismatch = matchedForRow != null && !stagesEqual(existing, matchedForRow);

  const needsRepair = existing.length === 0
    || onlyReportingManager
    || (row.paymentType === 'Cash Advance Payment' && existing.length > 0 && !hasFinanceManager)
    || stageMismatch
    || needsFxRepair
    || travellingNeedsHr;

  if (!needsRepair) return existing;

  let stages = matchedForRow || existing;
  if (!matchedStages) {
    stages = defaultStagesForPayment(row.paymentType, row.projectCode, row.department);
    if (existing[0] && !stages.some((stage) => stage.toLowerCase() === existing[0].toLowerCase())) {
      stages = [existing[0], ...stages.filter((stage) => stage.toLowerCase() !== existing[0].toLowerCase())];
    }
  }
  if (travellingNeedsHr || isTravellingExpenseNature(compact(row.payload?.expenseNature))) {
    stages = applyHrManagerAfterReportingManager(stages, compact(row.payload?.expenseNature));
  }

  row.payload = await persistPayloadStages(row.requestId, row.payload, stages, {
    matrixRuleName: matchedMeta?.matrixRuleName || row.payload.matrixRuleName || null,
    approvalLevel: matchedMeta?.approvalLevel || row.payload.approvalLevel || stages.length,
    pathType: matchedMeta?.pathType || row.payload.pathType || null,
    amountNgn: matchedMeta?.amountNgn || row.payload.amountNgn || row.netAmount,
    fxRate: matchedMeta?.fxRate || row.payload.fxRate || 1,
    fxRateDate: matchedMeta?.fxRateDate || row.payload.fxRateDate || null,
    fxSource: matchedMeta?.fxSource || row.payload.fxSource || null,
    repairedStages: true,
  });
  return stages;
};

/**
 * When the cost-centre HoD is the GM, the workflow must include a GM stage
 * last before CFO — including in-flight items that only had the non-project chain.
 */
export const repairMissingCostCentreGm = async (row: PaymentRequestRow): Promise<PaymentRequestRow> => {
  if (!compact(row.costCentre)) return row;
  // Never rewind paid, retired, treasury, or retirement-cycle requests into GM approval.
  if (row.paidAt) return row;
  if (!/pending|submitted|finance review|returned/i.test(compact(row.status))) return row;
  if (/ready for treasury|awaiting retirement|retirement|treasury verification|paid|retired|closed|cancelled/i.test(compact(row.status))) {
    return row;
  }
  if (/treasury|awaiting retirement|retirement|paid|retired/i.test(compact(row.currentStage))) return row;

  const existing = stagesFromPayload(row.payload);
  const stages = await ensureApprovalStages(row);
  if (!stages.some(isGmApprovalStage)) {
    return (await getPaymentRequestById(row.requestId)) || { ...row, payload: { ...row.payload, stages } };
  }

  const refreshed = (await getPaymentRequestById(row.requestId)) || { ...row, payload: { ...row.payload, stages } };
  if (refreshed.paidAt) return refreshed;
  if (/returned/i.test(compact(refreshed.status))) return refreshed;

  const actions = await listPaymentRequestActions(row.requestId);
  const gmApproved = actions.some((action) =>
    /approve/i.test(action.actionType) && isGmApprovalStage(action.stage));
  if (gmApproved) return refreshed;

  const gmStage = stages.find((stage) => isGmApprovalStage(stage)) || 'GM';
  const gmIdx = stages.findIndex((stage) => isGmApprovalStage(stage));
  const currentIdx = stages.findIndex((stage) =>
    compact(stage).toLowerCase() === compact(refreshed.currentStage).toLowerCase());
  const sittingPastGm = currentIdx > gmIdx
    || /cfo|md\s*\/?\s*ceo|managing director|treasury/i.test(compact(refreshed.currentStage));
  if (!sittingPastGm) return refreshed;
  if (isGmApprovalStage(refreshed.currentStage)) return refreshed;
  // Maintenance requests already with MD/CEO are not pulled back to GM.
  if (isMaintenancePaymentRequest(refreshed)
    && /md\s*\/?\s*ceo|managing director/i.test(compact(refreshed.currentStage))) return refreshed;

  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return refreshed;
  try {
    await pool.request()
      .input('RequestId', sql.NVarChar(60), row.requestId)
      .input('CurrentStage', sql.NVarChar(80), gmStage)
      .query(`
UPDATE [finance].[PaymentRequests]
SET [CurrentStage] = @CurrentStage,
    [Status] = N'Pending Approval',
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
    await assignCurrentApprover({
      requestId: row.requestId,
      stage: gmStage,
      requesterCode: row.requesterCode,
      projectCode: row.projectCode,
      department: row.department,
      costCentre: row.costCentre,
      supervisorName: row.supervisorName,
      paymentType: row.paymentType,
    });
    if (!existing.some(isGmApprovalStage)) {
      await logAction({
        requestId: row.requestId,
        actionType: 'repair-stages',
        stage: gmStage,
        actorName: 'System',
        actorCode: 'system',
        comment: 'Inserted GM approval because the cost-centre head of department is the General Manager.',
      });
    }
  } catch (error) {
    console.error('[payment-requests] repairMissingCostCentreGm failed', error);
    return refreshed;
  }
  return (await getPaymentRequestById(row.requestId)) || refreshed;
};

/**
 * One-off: route in-flight Maintenance requests through GM Operations before CFO.
 * Skips requests already showing a GM stage, requests the GM has approved at any stage,
 * and requests sitting with MD/CEO. A request sitting with the CFO moves back to the GM.
 */
export const routeInFlightMaintenanceRequestsToGm = async (options?: { dryRun?: boolean }) => {
  const dryRun = options?.dryRun !== false;
  const pool = await ensureFinanceDb();
  if (!pool) throw new Error('Finance database is not available.');
  const ids = (await pool.request().query(`
SELECT [RequestId] FROM [finance].[PaymentRequests]
WHERE [Status] = N'Pending Approval'
  AND ([Department] LIKE N'%MAINTENANCE%' OR [CostCentre] LIKE N'%MAINTENANCE%')
`)).recordset.map((r: { RequestId: string }) => r.RequestId);

  const results: Array<{ requestNumber: string; outcome: string; from?: string[]; to?: string[]; currentStage?: string; newCurrentStage?: string }> = [];
  for (const id of ids) {
    const row = await getPaymentRequestById(id);
    if (!row || !isMaintenancePaymentRequest(row)) continue;
    const stages = stagesFromPayload(row.payload);
    const label = row.requestNumber;
    if (stages.some(isGmApprovalStage)) { results.push({ requestNumber: label, outcome: 'skip: GM already in chain', currentStage: row.currentStage }); continue; }
    if (/md\s*\/?\s*ceo|managing director/i.test(compact(row.currentStage))) { results.push({ requestNumber: label, outcome: 'skip: awaiting MD/CEO', currentStage: row.currentStage }); continue; }

    const gm = await resolveRowStagePrincipal(row, 'GM');
    if (!gm.code) { results.push({ requestNumber: label, outcome: 'skip: GM approver not resolved', currentStage: row.currentStage }); continue; }
    const actions = await listPaymentRequestActions(row.requestId);
    const gmApproved = actions.some((action) => /approve/i.test(action.actionType)
      && samePaymentPrincipal({ code: action.actorCode, name: action.actorName }, gm));
    if (gmApproved) { results.push({ requestNumber: label, outcome: 'skip: GM already approved', currentStage: row.currentStage }); continue; }

    const cfoIdx = stages.findIndex((stage) => /^cfo$|chief\s*financial/i.test(compact(stage)));
    const nextStages = cfoIdx >= 0 ? [...stages.slice(0, cfoIdx), 'GM', ...stages.slice(cfoIdx)] : [...stages, 'GM'];
    const sittingAtCfo = /^cfo$|chief\s*financial/i.test(compact(row.currentStage));
    const newCurrentStage = sittingAtCfo ? 'GM' : row.currentStage;
    results.push({ requestNumber: label, outcome: dryRun ? 'would update' : 'updated', from: stages, to: nextStages, currentStage: row.currentStage, newCurrentStage });
    if (dryRun) continue;

    await persistPayloadStages(row.requestId, row.payload, nextStages, { approvalLevel: nextStages.length });
    await logAction({
      requestId: row.requestId,
      actionType: 'repair-stages',
      stage: newCurrentStage,
      actorName: 'System',
      actorCode: 'system',
      comment: sittingAtCfo
        ? 'Maintenance payment: GM Operations approval added before CFO. Request moved from CFO to GM.'
        : 'Maintenance payment: GM Operations approval added before CFO.',
    });
    if (sittingAtCfo) {
      await pool.request()
        .input('RequestId', sql.NVarChar(60), row.requestId)
        .input('CurrentStage', sql.NVarChar(80), 'GM')
        .query(`UPDATE [finance].[PaymentRequests] SET [CurrentStage] = @CurrentStage, [UpdatedAt] = SYSUTCDATETIME() WHERE [RequestId] = @RequestId`);
      await assignCurrentApprover({
        requestId: row.requestId,
        stage: 'GM',
        requesterCode: row.requesterCode,
        projectCode: row.projectCode,
        department: row.department,
        costCentre: row.costCentre,
        supervisorName: row.supervisorName,
        paymentType: row.paymentType,
      });
      const refreshed = (await getPaymentRequestById(row.requestId)) || row;
      await notifyPaymentApprovalRequired({
        request: refreshed,
        stage: 'GM',
        actorName: 'System',
        baseUrl: resolveWorkflowLinkOrigin(),
      }).catch((error) => console.error('[payment-requests] maintenance GM reroute notification failed', error));
    }
  }
  return results;
};

const principalNameOf = (principal?: { name?: string | null; employee?: { fullName?: string | null } | null } | null) =>
  compact(principal?.employee?.fullName || principal?.name);

const approvalsThisCycle = (actions: PaymentRequestActionRow[]) => {
  const ordered = [...actions].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const restartAt = [...ordered].reverse().find((action) => /resubmit|^return$|returned/i.test(action.actionType))?.createdAt || '';
  return ordered.filter((action) => /approve/i.test(action.actionType) && (!restartAt || action.createdAt > restartAt));
};

const resolveRowStagePrincipal = (row: PaymentRequestRow, stage: string) => resolvePaymentStageApprover({
  stage,
  requesterCode: row.requesterCode,
  projectCode: row.projectCode,
  department: row.department,
  costCentre: row.costCentre,
  supervisorName: row.supervisorName,
  paymentType: row.paymentType,
  location: row.location,
  paymentSiteCode: row.paymentSiteCode,
  companyCode: row.companyCode,
  principalOnly: true,
});

/**
 * A cost-centre step for someone who already approved this request is not a second approval.
 * Move the request on to the next different person.
 */
export const repairDuplicateCostCentreApproval = async (row: PaymentRequestRow): Promise<PaymentRequestRow> => {
  if (!['Pending Approval', 'Submitted', 'Finance Review'].includes(row.status)) return row;
  if (!isCostCentreManagerStage(row.currentStage)) return row;

  if (isDlpcAgegePayment(row)) {
    if (!paymentEmployeeCodesMatch(row.currentApproverCode, 'P0442')) {
      const approver = await assignCurrentApprover({
        requestId: row.requestId,
        stage: row.currentStage,
        requesterCode: row.requesterCode,
        projectCode: row.projectCode,
        department: row.department,
        costCentre: row.costCentre,
        supervisorName: row.supervisorName,
        paymentType: row.paymentType,
        location: row.location,
        paymentSiteCode: row.paymentSiteCode,
        companyCode: row.companyCode,
      });
      if (approver.code && !paymentEmployeeCodesMatch(approver.code, row.currentApproverCode)) {
        await logAction({
          requestId: row.requestId,
          actionType: 'repair-stages',
          stage: row.currentStage,
          actorName: 'System',
          actorCode: 'system',
          comment: `Re-routed Cost Centre Manager from ${row.currentApproverName || row.currentApproverCode || 'unassigned'} to ${approver.name} (${approver.code}), head of DLPC Agege.`,
        });
        const refreshed = (await getPaymentRequestById(row.requestId)) || row;
        await notifyPaymentApprovalRequired({
          request: refreshed,
          stage: row.currentStage,
          actorName: 'System',
          baseUrl: resolveWorkflowLinkOrigin(),
        }).catch((error) => console.error('[payment-requests] DLPC Agege cost-centre reroute notification failed', error));
        return refreshed;
      }
    }
    return row;
  }

  const stages = await ensureApprovalStages(row);
  let currentPrincipal: Awaited<ReturnType<typeof resolvePaymentStageApprover>> | null = null;
  try {
    currentPrincipal = await resolveRowStagePrincipal(row, row.currentStage);
  } catch (error) {
    console.error('[payment-requests] duplicate cost-centre approver lookup failed', error);
    return row;
  }
  if (!currentPrincipal?.code && !principalNameOf(currentPrincipal)) return row;

  const actions = await listPaymentRequestActions(row.requestId);
  const cycleApprovals = approvalsThisCycle(actions).filter((action) => !isCostCentreManagerStage(action.stage));
  if (!cycleApprovals.length) return row;

  let alreadyApproved = false;
  for (const action of cycleApprovals) {
    if (samePaymentPrincipal(currentPrincipal, { code: action.actorCode, name: action.actorName })) {
      alreadyApproved = true;
      break;
    }
    try {
      const principal = await resolveRowStagePrincipal(row, action.stage);
      if (samePaymentPrincipal(currentPrincipal, principal)) {
        alreadyApproved = true;
        break;
      }
    } catch {
      // Keep checking the other approvals.
    }
  }
  if (!alreadyApproved) return row;

  const approvedKeys = new Set(cycleApprovals.map((action) => compact(action.stage).toLowerCase()));
  let nextStage = '';
  for (const stage of stages) {
    if (isCostCentreManagerStage(stage) || approvedKeys.has(compact(stage).toLowerCase())) continue;
    try {
      const principal = await resolveRowStagePrincipal(row, stage);
      if (samePaymentPrincipal(currentPrincipal, principal)) continue;
    } catch {
      // An unresolved later seat still has to be actioned by someone else.
    }
    nextStage = stage;
    break;
  }

  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return row;
  const handoffToTreasury = !nextStage;
  const landedStage = nextStage || 'Treasury';
  const landedStatus = handoffToTreasury ? 'Ready for Treasury' : 'Pending Approval';
  try {
    await pool.request()
      .input('RequestId', sql.NVarChar(60), row.requestId)
      .input('Status', sql.NVarChar(40), landedStatus)
      .input('CurrentStage', sql.NVarChar(80), landedStage)
      .query(`
UPDATE [finance].[PaymentRequests]
SET [Status] = @Status,
    [CurrentStage] = @CurrentStage,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
    if (nextStage) {
      await assignCurrentApprover({
        requestId: row.requestId,
        stage: nextStage,
        requesterCode: row.requesterCode,
        projectCode: row.projectCode,
        department: row.department,
        costCentre: row.costCentre,
        supervisorName: row.supervisorName,
        paymentType: row.paymentType,
      });
    } else {
      await pool.request()
        .input('RequestId', sql.NVarChar(60), row.requestId)
        .query(`
UPDATE [finance].[PaymentRequests]
SET [CurrentApproverCode] = NULL,
    [CurrentApproverName] = NULL,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
    }
    await logAction({
      requestId: row.requestId,
      actionType: 'repair-stages',
      stage: row.currentStage,
      actorName: 'System',
      actorCode: 'system',
      comment: `Skipped ${row.currentStage} because ${currentPrincipal.name || currentPrincipal.code} has already approved this request.`,
    });
  } catch (error) {
    console.error('[payment-requests] duplicate cost-centre approval repair failed', error);
    return row;
  }

  const repaired = (await getPaymentRequestById(row.requestId)) || {
    ...row,
    currentStage: landedStage,
    status: landedStatus,
  };
  if (nextStage) {
    await notifyPaymentApprovalRequired({
      request: repaired,
      stage: nextStage,
      actorName: 'System',
      baseUrl: resolveWorkflowLinkOrigin(),
    }).catch((error) => console.error('[payment-requests] duplicate cost-centre skip notification failed', error));
  } else {
    await notifyPaymentDecision({
      request: repaired,
      event: 'approved',
      actorName: 'System',
      stage: row.currentStage,
      baseUrl: resolveWorkflowLinkOrigin(),
    }).catch((error) => console.error('[payment-requests] duplicate cost-centre final notification failed', error));
  }
  return repaired;
};

/**
 * Requests that jumped to Treasury after Reporting Manager only (missing Finance Manager)
 * are pulled back to Pending Approval at Finance Manager.
 */
export const repairPrematureTreasuryHandoff = async (row: PaymentRequestRow): Promise<PaymentRequestRow> => {
  if (/^partially paid$/i.test(row.status) || Boolean(row.paidAt) || paymentAmountPaid(row.treasury) > 0) {
    return row;
  }
  if (!/ready for treasury/i.test(row.status) && !/^treasury$/i.test(compact(row.currentStage))) {
    return row;
  }

  const stages = await ensureApprovalStages(row);
  const financeIdx = stages.findIndex((stage) => /finance manager/i.test(stage));
  if (financeIdx < 0) return row;

  const actions = await listPaymentRequestActions(row.requestId);
  const financeApproved = actions.some((action) =>
    /approve/i.test(action.actionType)
    && /finance manager/i.test(action.stage || ''));
  if (financeApproved) return row;

  // Only rewind when the last approval stage that should run has not happened yet.
  const lastRequired = stages[stages.length - 1];
  const lastRequiredApproved = actions.some((action) =>
    /approve/i.test(action.actionType)
    && compact(action.stage).toLowerCase() === lastRequired.toLowerCase());
  if (lastRequiredApproved) return row;

  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return row;

  const nextStage = stages[financeIdx] || 'Finance Manager';
  try {
    await pool.request()
      .input('RequestId', sql.NVarChar(60), row.requestId)
      .input('Status', sql.NVarChar(40), 'Pending Approval')
      .input('CurrentStage', sql.NVarChar(80), nextStage)
      .query(`
UPDATE [finance].[PaymentRequests]
SET [Status] = @Status,
    [CurrentStage] = @CurrentStage,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
    await assignCurrentApprover({
      requestId: row.requestId,
      stage: nextStage,
      requesterCode: row.requesterCode,
      projectCode: row.projectCode,
      department: row.department,
      costCentre: row.costCentre,
      supervisorName: row.supervisorName,
      paymentType: row.paymentType,
    });
    await logAction({
      requestId: row.requestId,
      actionType: 'repair-stages',
      stage: nextStage,
      actorName: 'System',
      actorCode: 'system',
      comment: 'Restored Finance Manager approval step skipped by incomplete approval chain.',
    });
  } catch (error) {
    console.error('[payment-requests] repairPrematureTreasuryHandoff failed', error);
    return row;
  }

  return (await getPaymentRequestById(row.requestId)) || row;
};

/**
 * Project payments that nobody has approved yet must start with the requester's
 * line manager. In-flight items already past PM (or with an Approve action) stay as-is.
 */
export const repairMissingProjectLineManager = async (row: PaymentRequestRow): Promise<PaymentRequestRow> => {
  if (!(await canInsertProjectReportingManager(row))) return row;

  let nextStages: string[] = [];
  let matchedMeta: {
    matrixRuleName: string;
    approvalLevel: number;
    pathType: string;
    amountNgn: number;
    fxRate: number;
    fxRateDate: string;
    fxSource: string;
  } | null = null;
  try {
    const matched = await resolveApprovalChain({
      amount: row.netAmount,
      currencyCode: row.currencyCode || 'NGN',
      department: row.department,
      projectCode: row.projectCode,
      requesterCode: row.requesterCode,
      supervisorName: row.supervisorName,
      costCentre: row.costCentre,
    });
    if (matched?.stages?.length) {
      nextStages = matched.stages;
      matchedMeta = {
        matrixRuleName: matched.ruleName,
        approvalLevel: matched.approvalLevel,
        pathType: matched.pathType,
        amountNgn: matched.amountNgn,
        fxRate: matched.fxRate,
        fxRateDate: matched.fxRateDate,
        fxSource: matched.fxSource,
      };
    }
  } catch (error) {
    console.error('[payment-requests] project line-manager chain resolve failed', error);
  }
  if (!nextStages.length) {
    const pathType = isProjectPaymentPath({ projectCode: row.projectCode, department: row.department }) ? 'Project' : 'Non-project';
    nextStages = applyProjectReportingManagerFirst(
      defaultStagesForPayment(row.paymentType, row.projectCode, row.department),
      pathType,
    );
    nextStages = await applyMdLineManagerLastApproverRule({
      stages: nextStages,
      amountNgn: Number(row.payload?.amountNgn || row.netAmount || 0),
      pathType,
      requesterCode: row.requesterCode,
      supervisorName: row.supervisorName,
    });
    nextStages = await skipProjectReportingManagerWhenSameAsPm({
      stages: nextStages,
      requesterCode: row.requesterCode,
      supervisorName: row.supervisorName,
      projectCode: row.projectCode,
      department: row.department,
      paymentType: row.paymentType,
    });
    nextStages = await applyGmApprovesOnceBeforeCfo({
      stages: nextStages,
      requesterCode: row.requesterCode,
      supervisorName: row.supervisorName,
      projectCode: row.projectCode,
      department: row.department,
      paymentType: row.paymentType,
      costCentre: row.costCentre,
    });
  }
  nextStages = applyHrManagerAfterReportingManager(nextStages, compact(row.payload?.expenseNature));

  const nextFirst = nextStages[0] || '';
  if (!/reporting manager|line manager/i.test(nextFirst)) return row;

  const existing = stagesFromPayload(row.payload);
  const stagesAlreadyOk = existing.length === nextStages.length
    && existing.every((stage, index) => stage.toLowerCase() === nextStages[index].toLowerCase());
  const alreadyAtLineManager = /reporting manager|line manager/i.test(compact(row.currentStage));
  if (stagesAlreadyOk && alreadyAtLineManager) return row;

  row.payload = await persistPayloadStages(row.requestId, row.payload, nextStages, {
    matrixRuleName: matchedMeta?.matrixRuleName || row.payload.matrixRuleName || null,
    approvalLevel: matchedMeta?.approvalLevel || row.payload.approvalLevel || nextStages.length,
    pathType: matchedMeta?.pathType || row.payload.pathType || 'Project',
    amountNgn: matchedMeta?.amountNgn || row.payload.amountNgn || row.netAmount,
    fxRate: matchedMeta?.fxRate || row.payload.fxRate || 1,
    fxRateDate: matchedMeta?.fxRateDate || row.payload.fxRateDate || null,
    fxSource: matchedMeta?.fxSource || row.payload.fxSource || null,
    repairedStages: true,
  });

  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return row;
  try {
    await pool.request()
      .input('RequestId', sql.NVarChar(60), row.requestId)
      .input('CurrentStage', sql.NVarChar(80), nextFirst)
      .query(`
UPDATE [finance].[PaymentRequests]
SET [CurrentStage] = @CurrentStage,
    [Status] = N'Pending Approval',
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
    await assignCurrentApprover({
      requestId: row.requestId,
      stage: nextFirst,
      requesterCode: row.requesterCode,
      projectCode: row.projectCode,
      department: row.department,
      costCentre: row.costCentre,
      supervisorName: row.supervisorName,
      paymentType: row.paymentType,
    });
    await logAction({
      requestId: row.requestId,
      actionType: 'repair-stages',
      stage: nextFirst,
      actorName: 'System',
      actorCode: 'system',
      comment: 'Inserted Reporting Manager as first project approval step before Project Manager.',
    });
  } catch (error) {
    console.error('[payment-requests] repairMissingProjectLineManager failed', error);
    return row;
  }

  const repaired = (await getPaymentRequestById(row.requestId)) || {
    ...row,
    currentStage: nextFirst,
    status: 'Pending Approval',
  };
  await notifyPaymentApprovalRequired({
    request: repaired,
    stage: nextFirst,
    actorName: 'System',
    baseUrl: resolveWorkflowLinkOrigin(),
  }).catch((error) => console.error('[payment-requests] line-manager repair notification failed', error));
  return repaired;
};

const isProjectOnlyApprovalStage = (stage: string) =>
  /project manager|cost controller|^gm$|general manager/i.test(compact(stage));

/**
 * Cash advances (and other payments) with no project selected must use the
 * Non-project chain. Department = PROJECT used to force PM / Cost Controller.
 */
export const repairMisroutedProjectPathWithoutProject = async (row: PaymentRequestRow): Promise<PaymentRequestRow> => {
  if (!['Pending Approval', 'Submitted', 'Finance Review'].includes(row.status)) return row;
  if (isProjectPaymentPath({ projectCode: row.projectCode, department: row.department })) return row;

  const existing = stagesFromPayload(row.payload);
  const pathSaysProject = compact(row.payload?.pathType).toLowerCase() === 'project';
  const chainHasProjectStage = existing.some(isProjectOnlyApprovalStage);
  const sittingOnProjectStage = isProjectOnlyApprovalStage(row.currentStage);
  if (!pathSaysProject && !chainHasProjectStage && !sittingOnProjectStage) return row;

  const matched = await resolveApprovalChain({
    amount: row.netAmount,
    currencyCode: row.currencyCode || 'NGN',
    department: row.department,
    projectCode: row.projectCode,
    requesterCode: row.requesterCode,
    supervisorName: row.supervisorName,
    costCentre: row.costCentre,
  }).catch((error) => {
    console.error('[payment-requests] non-project reroute resolve failed', error);
    return null;
  });

  let nextStages = matched?.stages?.length
    ? matched.stages
    : defaultStagesForPayment(row.paymentType, row.projectCode, row.department);
  nextStages = applyHrManagerAfterReportingManager(nextStages, compact(row.payload?.expenseNature));
  if (compact(row.costCentre)) {
    nextStages = await applyCostCentreManagerStage(nextStages, {
      costCentre: row.costCentre,
      requesterCode: row.requesterCode,
      department: row.department,
      projectCode: row.projectCode,
      supervisorName: row.supervisorName,
      paymentType: row.paymentType,
      location: row.location,
      paymentSiteCode: row.paymentSiteCode,
      companyCode: row.companyCode,
    }).catch(() => nextStages);
  }
  nextStages = await applyGmApprovesOnceBeforeCfo({
    stages: nextStages,
    requesterCode: row.requesterCode,
    supervisorName: row.supervisorName,
    projectCode: row.projectCode,
    department: row.department,
    paymentType: row.paymentType,
    costCentre: row.costCentre,
  });
  if (!nextStages.length) return row;

  const actions = await listPaymentRequestActions(row.requestId);
  const cycleRestarts = actions
    .filter((action) => /resubmit|^return$|returned/i.test(action.actionType))
    .map((action) => action.createdAt)
    .sort();
  const cycleRestartAt = cycleRestarts.length ? cycleRestarts[cycleRestarts.length - 1] : '';
  const approvedStages = new Set(
    actions
      .filter((action) => /approve/i.test(action.actionType))
      .filter((action) => !cycleRestartAt || action.createdAt > cycleRestartAt)
      .map((action) => compact(action.stage).toLowerCase())
      .filter(Boolean),
  );
  const nextStage = nextStages.find((stage) => !approvedStages.has(compact(stage).toLowerCase()))
    || nextStages[nextStages.length - 1];
  const stagesUnchanged = existing.length === nextStages.length
    && existing.every((stage, index) => stage.toLowerCase() === nextStages[index].toLowerCase());
  const stageUnchanged = compact(row.currentStage).toLowerCase() === compact(nextStage).toLowerCase();
  if (stagesUnchanged && stageUnchanged) return row;

  row.payload = await persistPayloadStages(row.requestId, row.payload, nextStages, {
    matrixRuleName: matched?.ruleName || row.payload.matrixRuleName || null,
    approvalLevel: matched?.approvalLevel || nextStages.length,
    pathType: matched?.pathType || 'Non-project',
    amountNgn: matched?.amountNgn || row.payload.amountNgn || row.netAmount,
    fxRate: matched?.fxRate || row.payload.fxRate || 1,
    fxRateDate: matched?.fxRateDate || row.payload.fxRateDate || null,
    fxSource: matched?.fxSource || row.payload.fxSource || null,
    repairedStages: true,
  });

  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return row;
  try {
    await pool.request()
      .input('RequestId', sql.NVarChar(60), row.requestId)
      .input('CurrentStage', sql.NVarChar(80), nextStage)
      .query(`
UPDATE [finance].[PaymentRequests]
SET [CurrentStage] = @CurrentStage,
    [Status] = N'Pending Approval',
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
    await assignCurrentApprover({
      requestId: row.requestId,
      stage: nextStage,
      requesterCode: row.requesterCode,
      projectCode: row.projectCode,
      department: row.department,
      costCentre: row.costCentre,
      supervisorName: row.supervisorName,
      paymentType: row.paymentType,
    });
    await logAction({
      requestId: row.requestId,
      actionType: 'repair-stages',
      stage: nextStage,
      actorName: 'System',
      actorCode: 'system',
      comment: 'Removed Project Manager because no project was selected. This request now follows the Non-project approval path.',
    });
  } catch (error) {
    console.error('[payment-requests] non-project reroute failed', error);
    return row;
  }

  const repaired = (await getPaymentRequestById(row.requestId)) || {
    ...row,
    currentStage: nextStage,
    status: 'Pending Approval',
  };
  if (!stageUnchanged) {
    await notifyPaymentApprovalRequired({
      request: repaired,
      stage: nextStage,
      actorName: 'System',
      baseUrl: resolveWorkflowLinkOrigin(),
    }).catch((error) => console.error('[payment-requests] non-project reroute notification failed', error));
  }
  return repaired;
};

/**
 * Dual-hat staff (e.g. Funke P0465): procurement / supplier invoices sitting with the
 * home reporting manager are reassigned to the Procurement hat manager.
 */
export const repairMisroutedDepartmentHatReportingManager = async (row: PaymentRequestRow): Promise<PaymentRequestRow> => {
  if (!['Pending Approval', 'Submitted', 'Finance Review'].includes(row.status)) return row;
  if (!isReportingManagerStage(row.currentStage)) return row;
  if (!paymentUsesProcurementHat({
    employeeCode: row.requesterCode,
    department: row.department,
    paymentType: row.paymentType,
  })) return row;

  const procurementHat = resolvePaymentDepartmentHat({
    employeeCode: row.requesterCode,
    department: 'PROCUREMENT',
  });
  if (!procurementHat?.managerCode) return row;

  const alreadyOnHat = paymentHatEmployeeCodesMatch(row.currentApproverCode, procurementHat.managerCode);
  const departmentAlreadyProcurement = canonicalPaymentHatDepartment(row.department) === 'PROCUREMENT';
  const homeHat = resolvePaymentDepartmentHat({
    employeeCode: row.requesterCode,
    department: 'CORPORATE OFFICE',
  });
  const sittingWithHome = !compact(row.currentApproverCode)
    || paymentHatEmployeeCodesMatch(row.currentApproverCode, homeHat?.managerCode)
    || /p0060|rosemary/i.test(`${row.currentApproverCode} ${row.currentApproverName}`);

  if (alreadyOnHat && departmentAlreadyProcurement) return row;
  if (!alreadyOnHat && !sittingWithHome) return row;

  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return row;

  try {
    if (!departmentAlreadyProcurement) {
      await pool.request()
        .input('RequestId', sql.NVarChar(60), row.requestId)
        .input('Department', sql.NVarChar(150), procurementHat.department)
        .query(`
UPDATE [finance].[PaymentRequests]
SET [Department] = @Department,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
    }

    await assignCurrentApprover({
      requestId: row.requestId,
      stage: row.currentStage,
      requesterCode: row.requesterCode,
      projectCode: row.projectCode,
      department: procurementHat.department,
      costCentre: row.costCentre,
      supervisorName: row.supervisorName,
      paymentType: row.paymentType,
    });

    if (!alreadyOnHat) {
      await logAction({
        requestId: row.requestId,
        actionType: 'repair-stages',
        stage: row.currentStage,
        actorName: 'System',
        actorCode: 'system',
        comment: `Re-routed Reporting Manager from ${row.currentApproverName || row.currentApproverCode || 'home manager'} to ${procurementHat.managerName} (${procurementHat.managerCode}) for the Procurement hat.`,
      });
    }
  } catch (error) {
    console.error('[payment-requests] dual-hat reporting manager repair failed', error);
    return row;
  }

  const next = (await getPaymentRequestById(row.requestId)) || {
    ...row,
    department: procurementHat.department,
  };
  if (!alreadyOnHat) {
    await notifyPaymentApprovalRequired({
      request: next,
      stage: next.currentStage || row.currentStage,
      actorName: 'System',
      baseUrl: resolveWorkflowLinkOrigin(),
    }).catch((error) => console.error('[payment-requests] dual-hat reroute notification failed', error));
  }
  return next;
};

/** HR Manager approvals belong to Omololu (P0468), including requests already sitting with someone else. */
export const repairMisroutedHrManager = async (row: PaymentRequestRow): Promise<PaymentRequestRow> => {
  if (!['Pending Approval', 'Submitted', 'Finance Review'].includes(row.status)) return row;
  if (!/hr\s*manager/i.test(compact(row.currentStage))) return row;
  const approver = await resolvePaymentStageApprover({
    stage: row.currentStage,
    requesterCode: row.requesterCode,
    projectCode: row.projectCode,
    department: row.department,
    costCentre: row.costCentre,
    supervisorName: row.supervisorName,
    paymentType: row.paymentType,
  }).catch((error) => {
    console.error('[payment-requests] HR manager reroute lookup failed', error);
    return null;
  });
  if (!approver?.code) return row;
  if (paymentEmployeeCodesMatch(row.currentApproverCode, approver.code)) return row;

  try {
    await assignCurrentApprover({
      requestId: row.requestId,
      stage: row.currentStage,
      requesterCode: row.requesterCode,
      projectCode: row.projectCode,
      department: row.department,
      costCentre: row.costCentre,
      supervisorName: row.supervisorName,
      paymentType: row.paymentType,
    });
    await logAction({
      requestId: row.requestId,
      actionType: 'repair-stages',
      stage: row.currentStage,
      actorName: 'System',
      actorCode: 'system',
      comment: `Re-routed HR Manager from ${row.currentApproverName || row.currentApproverCode || 'the previous assignee'} to ${approver.name} (${approver.code}).`,
    });
  } catch (error) {
    console.error('[payment-requests] HR manager reroute failed', error);
    return row;
  }

  const next = (await getPaymentRequestById(row.requestId)) || {
    ...row,
    currentApproverCode: approver.code,
    currentApproverName: approver.name,
  };
  await notifyPaymentApprovalRequired({
    request: next,
    stage: row.currentStage,
    actorName: 'System',
    baseUrl: resolveWorkflowLinkOrigin(),
  }).catch((error) => console.error('[payment-requests] HR manager reroute notification failed', error));
  return next;
};

const countOutstandingCashAdvances = async (employeeCode: string) => {
  const outstanding = await listOutstandingCashAdvances(employeeCode);
  return outstanding.length;
};

export const listOutstandingCashAdvances = async (employeeCode?: string): Promise<PaymentRequestRow[]> => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return [];
  try {
    const request = pool.request();
    let employeeFilter = '';
    if (compact(employeeCode)) {
      request.input('employee', sql.NVarChar(60), compact(employeeCode));
      employeeFilter = ' AND ([BeneficiaryCode] = @employee OR [RequesterCode] = @employee)';
    }
    const statusList = OUTSTANDING_CASH_ADVANCE_STATUSES.map((status) => `N'${status.replace(/'/g, "''")}'`).join(', ');
    const result = await request.query(`
SELECT *
FROM [finance].[PaymentRequests]
WHERE [PaymentType] = N'Cash Advance Payment'
  AND [Status] IN (${statusList})
  ${employeeFilter}
ORDER BY COALESCE([SubmittedAt], [CreatedAt]) DESC
`);
    return (result.recordset || []).map((row: Record<string, unknown>) => mapRow(row));
  } catch {
    return [];
  }
};

const findActiveCashAdvanceWaiver = async (employeeCode: string) => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool || !employeeCode) return null;
  try {
    const result = await pool.request()
      .input('employee', sql.NVarChar(60), employeeCode)
      .query(`
SELECT TOP 1 [WaiverId], [Reason], [GrantedBy], [CreatedAt]
FROM [finance].[CashAdvanceWaivers]
WHERE [EmployeeCode] = @employee
  AND [Status] = N'Active'
ORDER BY [CreatedAt] DESC
`);
    const row = result.recordset?.[0] as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      waiverId: compact(row.WaiverId),
      reason: compact(row.Reason),
      grantedBy: compact(row.GrantedBy),
      createdAt: row.CreatedAt ? new Date(String(row.CreatedAt)).toISOString() : nowIso(),
    };
  } catch {
    return null;
  }
};

const listActiveCashAdvanceWaivers = async () => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return [];
  try {
    const result = await pool.request().query(`
SELECT [WaiverId], [EmployeeCode], [Reason], [GrantedBy], [CreatedAt]
FROM [finance].[CashAdvanceWaivers]
WHERE [Status] = N'Active'
ORDER BY [CreatedAt] DESC
`);
    return (result.recordset || []).map((row: Record<string, unknown>) => ({
      waiverId: compact(row.WaiverId),
      employeeCode: compact(row.EmployeeCode),
      reason: compact(row.Reason),
      grantedBy: compact(row.GrantedBy),
      createdAt: row.CreatedAt ? new Date(String(row.CreatedAt)).toISOString() : nowIso(),
    }));
  } catch {
    return [];
  }
};

const consumeCashAdvanceWaiver = async (waiverId: string, requestId: string) => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool || !waiverId) return;
  await pool.request()
    .input('WaiverId', sql.NVarChar(60), waiverId)
    .input('RequestId', sql.NVarChar(60), requestId)
    .query(`
UPDATE [finance].[CashAdvanceWaivers]
SET [Status] = N'Consumed',
    [ConsumedAt] = SYSUTCDATETIME(),
    [ConsumedByRequestId] = @RequestId
WHERE [WaiverId] = @WaiverId
  AND [Status] = N'Active'
`);
};

export const getCashAdvanceEligibility = async (employeeCode: string): Promise<CashAdvanceEligibility> => {
  const code = compact(employeeCode);
  const outstanding = await listOutstandingCashAdvances(code);
  const allowance = cashAdvanceOpenAllowance(code);
  const activeWaiver = code ? await findActiveCashAdvanceWaiver(code) : null;
  const blocked = outstanding.length >= allowance && !activeWaiver;
  const canRaise = !blocked && Boolean(code);
  let message = 'Eligible to raise a cash advance.';
  if (!code) message = 'Select an employee before continuing.';
  else if (blocked) {
    message = allowance > 1
      ? `Blocked: ${outstanding.length} cash advances are still open without retirement. The allowance is ${allowance}. Retire one before raising another.`
      : `Blocked: ${outstanding.length} outstanding cash advance${outstanding.length === 1 ? '' : 's'} must be retired first, or CFO must cancel/waive.`;
  } else if (outstanding.length > 0 && activeWaiver) {
    message = `Outstanding advance exists, but CFO waiver ${activeWaiver.waiverId} is active.`;
  } else if (outstanding.length > 0 && allowance > 1) {
    message = `${outstanding.length} of ${allowance} open cash advances are in progress. Another cash advance can be raised until that allowance is reached.`;
  }
  return {
    employeeCode: code,
    outstandingCount: outstanding.length,
    canRaise,
    blocked,
    message,
    activeWaiver,
    outstanding: outstanding.map((row) => ({
      requestId: row.requestId,
      requestNumber: row.requestNumber,
      title: row.title,
      netAmount: row.netAmount,
      currencyCode: row.currencyCode,
      status: row.status,
      currentStage: row.currentStage,
      submittedAt: row.submittedAt,
      paymentSiteCode: row.paymentSiteCode || row.companyCode,
    })),
  };
};

export const buildCashAdvanceControlsWorkspace = async (): Promise<CashAdvanceControlsWorkspace> => {
  const [outstanding, activeWaivers] = await Promise.all([
    listOutstandingCashAdvances(),
    listActiveCashAdvanceWaivers(),
  ]);
  const awaitingRetirement = outstanding.filter((row) =>
    /awaiting retirement|retirement submitted|treasury verification|finance verification/i.test(row.status));
  const openByEmployee = new Map<string, Set<string>>();
  outstanding.forEach((row) => {
    [compact(row.beneficiaryCode), compact(row.requesterCode)].filter(Boolean).forEach((code) => {
      const ids = openByEmployee.get(code) || new Set<string>();
      ids.add(row.requestId);
      openByEmployee.set(code, ids);
    });
  });
  const blockedEmployees = new Set(
    [...openByEmployee.entries()]
      .filter(([code, ids]) => ids.size >= cashAdvanceOpenAllowance(code) && !activeWaivers.some((waiver) => waiver.employeeCode === code))
      .map(([code]) => code),
  );
  return {
    generatedAt: nowIso(),
    outstanding,
    activeWaivers,
    summary: {
      outstandingCount: outstanding.length,
      awaitingRetirement: awaitingRetirement.length,
      activeWaivers: activeWaivers.length,
      blockedEmployees: blockedEmployees.size,
    },
  };
};

export const grantCashAdvanceWaiver = async (input: {
  employeeCode: string;
  reason: string;
  grantedBy: string;
  grantedByCode?: string;
}) => {
  const employeeCode = compact(input.employeeCode);
  const reason = compact(input.reason);
  if (!employeeCode) throw new Error('Employee code is required.');
  if (reason.length < 10) throw new Error('Provide a clear CFO reason (at least 10 characters).');
  const pool = await ensureFinanceDb();
  if (!pool) throw new Error('Finance database is unavailable.');

  const existing = await findActiveCashAdvanceWaiver(employeeCode);
  if (existing) {
    return { waiverId: existing.waiverId, alreadyActive: true as const };
  }

  const outstanding = await listOutstandingCashAdvances(employeeCode);
  if (!outstanding.length) {
    throw new Error('This employee has no outstanding cash advance to waive.');
  }

  const waiverId = `CAW-${Date.now()}`;
  await pool.request()
    .input('WaiverId', sql.NVarChar(60), waiverId)
    .input('EmployeeCode', sql.NVarChar(60), employeeCode)
    .input('GrantedBy', sql.NVarChar(200), input.grantedBy)
    .input('Reason', sql.NVarChar(sql.MAX), reason)
    .query(`
INSERT INTO [finance].[CashAdvanceWaivers] ([WaiverId], [EmployeeCode], [GrantedBy], [Reason], [Status])
VALUES (@WaiverId, @EmployeeCode, @GrantedBy, @Reason, N'Active')
`);

  await logAction({
    requestId: outstanding[0].requestId,
    actionType: 'CFO Waiver Granted',
    stage: outstanding[0].currentStage,
    actorName: input.grantedBy,
    actorCode: input.grantedByCode,
    comment: `Waiver ${waiverId} granted for ${employeeCode}.`,
    reason,
  });

  return { waiverId, alreadyActive: false as const, workspace: await buildCashAdvanceControlsWorkspace() };
};

export const cancelOutstandingCashAdvance = async (input: {
  requestId: string;
  reason: string;
  actor: string;
  actorCode?: string;
}) => {
  const requestId = compact(input.requestId);
  const reason = compact(input.reason);
  if (!requestId) throw new Error('Request id is required.');
  if (reason.length < 10) throw new Error('Provide a clear CFO cancellation reason (at least 10 characters).');

  const pool = await ensureFinanceDb();
  if (!pool) throw new Error('Finance database is unavailable.');

  const existing = (await listRows()).find((row) => row.requestId === requestId);
  if (!existing) throw new Error('Payment request not found.');
  if (existing.paymentType !== 'Cash Advance Payment') {
    throw new Error('Only cash advance requests can be cancelled for retirement control.');
  }
  const outstandingMatch = OUTSTANDING_CASH_ADVANCE_STATUSES.some(
    (status) => status.toLowerCase() === existing.status.toLowerCase(),
  );
  if (!outstandingMatch) {
    throw new Error(`Request ${existing.requestNumber} is not in an outstanding state.`);
  }

  await pool.request()
    .input('RequestId', sql.NVarChar(60), requestId)
    .input('Status', sql.NVarChar(40), 'Cancelled')
    .input('CurrentStage', sql.NVarChar(80), 'CFO Cancelled – Retirement Not Required')
    .query(`
UPDATE [finance].[PaymentRequests]
SET [Status] = @Status,
    [CurrentStage] = @CurrentStage,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);

  await logAction({
    requestId,
    actionType: 'CFO Cancelled Outstanding',
    stage: 'CFO Cancelled – Retirement Not Required',
    actorName: input.actor,
    actorCode: input.actorCode,
    comment: 'Outstanding cash advance cancelled by CFO. Retirement requirement removed.',
    reason,
  });

  const employeeCode = compact(existing.beneficiaryCode || existing.requesterCode);
  if (employeeCode) {
    const waiver = await findActiveCashAdvanceWaiver(employeeCode);
    if (waiver) {
      await pool.request()
        .input('WaiverId', sql.NVarChar(60), waiver.waiverId)
        .input('RequestId', sql.NVarChar(60), requestId)
        .query(`
UPDATE [finance].[CashAdvanceWaivers]
SET [Status] = N'Revoked',
    [ConsumedAt] = SYSUTCDATETIME(),
    [ConsumedByRequestId] = @RequestId
WHERE [WaiverId] = @WaiverId
  AND [Status] = N'Active'
`);
    }
  }

  return {
    request: (await listRows()).find((row) => row.requestId === requestId) || null,
    workspace: await buildCashAdvanceControlsWorkspace(),
    paymentWorkspace: await buildPaymentRequestsWorkspace({ paymentType: 'Cash Advance Payment' }),
  };
};

/** Document type code kept for legacy lookups only — new numbers are site+yymm+serial. */
const normalizeSiteCode = (value?: string | null) => {
  const code = compact(value).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code === 'DLENG' || code === 'DLE') return 'DLE';
  if (code === 'DLPCG' || code === 'DLPC') return 'DLPC';
  return code || 'DLE';
};

/**
 * Site-scoped document number: {SITE}{yy}{mm}{serial}
 * e.g. DLE26081, DLPC26082 — serial is not zero-padded; resets per site + calendar month.
 */
const nextRequestNumber = async (input: {
  paymentType: PaymentRequestType | string;
  paymentSiteCode?: string | null;
}) => {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const site = normalizeSiteCode(input.paymentSiteCode);
  const prefix = `${site}${yy}${month}`;
  const format = (seq: number) => `${prefix}${seq}`;

  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return format(1);
  try {
    // Match both new format (DLE26081) and any legacy numbers that share this site+month stem.
    const result = await pool.request()
      .input('prefix', sql.NVarChar(40), prefix)
      .query(`
SELECT TOP 50 [RequestNumber]
FROM [finance].[PaymentRequests]
WHERE [RequestNumber] LIKE @prefix + N'%'
ORDER BY LEN([RequestNumber]) DESC, [RequestNumber] DESC
`);
    let maxSeq = 0;
    for (const row of result.recordset || []) {
      const latest = compact(row.RequestNumber);
      if (!latest.startsWith(prefix)) continue;
      const trailing = latest.slice(prefix.length);
      if (!/^\d+$/.test(trailing)) continue;
      const seq = Number(trailing);
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    }
    return format(maxSeq + 1);
  } catch {
    return format(1);
  }
};

const logAction = async (input: {
  requestId: string;
  actionType: string;
  stage?: string;
  actorCode?: string;
  actorName: string;
  comment?: string;
  reason?: string;
  createdAt?: string;
  actionId?: string;
}) => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return;
  try {
    await pool.request()
      .input('ActionId', sql.NVarChar(60), input.actionId || `PRA-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`)
      .input('RequestId', sql.NVarChar(60), input.requestId)
      .input('ActionType', sql.NVarChar(40), input.actionType)
      .input('Stage', sql.NVarChar(80), input.stage || null)
      .input('ActorCode', sql.NVarChar(60), input.actorCode || null)
      .input('ActorName', sql.NVarChar(200), input.actorName)
      .input('Comment', sql.NVarChar(sql.MAX), input.comment || null)
      .input('Reason', sql.NVarChar(sql.MAX), input.reason || null)
      .input('CreatedAt', sql.DateTime2, input.createdAt ? new Date(input.createdAt) : null)
      .query(`
INSERT INTO [finance].[PaymentRequestActions]
  ([ActionId], [RequestId], [ActionType], [Stage], [ActorCode], [ActorName], [Comment], [Reason], [CreatedAt])
VALUES
  (@ActionId, @RequestId, @ActionType, @Stage, @ActorCode, @ActorName, @Comment, @Reason, COALESCE(@CreatedAt, SYSUTCDATETIME()))
`);
  } catch {
    // audit best-effort
  }
};

export const migrateLegacyExpensePayments = async () => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return { updated: 0 };
  try {
    const result = await pool.request().query(`
UPDATE [finance].[PaymentRequests]
SET [PaymentType] = N'Expense Payment',
    [RequestCategory] = COALESCE(NULLIF(LTRIM(RTRIM([RequestCategory])), N''), N'Expense (No PO)'),
    [PurchaseOrderNo] = NULL,
    [DeliveryNoteNo] = NULL,
    [GrnNo] = NULL,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [PaymentType] = N'Supplier Invoice Payment'
  AND (
    LOWER(COALESCE([RequestCategory], N'')) LIKE N'%expense%'
    OR LOWER(COALESCE([RequestCategory], N'')) LIKE N'%no po%'
    OR LOWER(COALESCE([PayloadJson], N'')) LIKE N'%"invoicecategory":"expense-no-po"%'
  )
`);
    return { updated: Number(result.rowsAffected?.[0] || 0) };
  } catch (error) {
    console.error('[payment-requests] migrateLegacyExpensePayments failed', error);
    return { updated: 0 };
  }
};

let paymentListRepairsStartedAt = 0;

const schedulePaymentListRepairs = () => {
  if (Date.now() - paymentListRepairsStartedAt < 10 * 60 * 1000) return;
  paymentListRepairsStartedAt = Date.now();
  setTimeout(() => {
    void buildPaymentRequestsWorkspace({ runRepairs: true }).catch((error) => {
      console.error('[payment-requests] background repair failed', error);
    });
  }, 20_000);
};

export const buildPaymentRequestsWorkspace = async (input?: {
  paymentType?: string;
  mineFor?: string;
  /** Non-elevated users: only own / assigned / beneficiary rows. */
  scopedToActorCode?: string;
  teamEmployeeCodes?: string[];
  awaitingApproverCode?: string;
  includeMdCeoStage?: boolean;
  /** When true, never return the unscoped enterprise queue (missing actor code → empty). */
  restrictToActor?: boolean;
  /** Background reconciliation only. Page loads must not wait for it. */
  runRepairs?: boolean;
}): Promise<PaymentRequestsWorkspace> => {
  if (input?.runRepairs) {
    await migrateLegacyExpensePayments();
    try {
      await repairPendingMissingApproverCodes({ notify: false });
    } catch (error) {
      console.error('[payment-requests] missing approver-code repair failed', error);
    }
  } else {
    schedulePaymentListRepairs();
  }
  const mineFor = compact(input?.mineFor);
  const scopedToActorCode = compact(input?.scopedToActorCode);
  const awaitingApproverCode = compact(input?.awaitingApproverCode);
  let rows = await listRows({
    paymentType: input?.paymentType,
    mineFor: mineFor || undefined,
    scopedToActorCode: scopedToActorCode || undefined,
    teamEmployeeCodes: Array.isArray(input?.teamEmployeeCodes) ? input.teamEmployeeCodes : undefined,
    awaitingApproverCode: awaitingApproverCode || undefined,
    includeMdCeoStage: Boolean(input?.includeMdCeoStage),
    requireActorScope: Boolean(input?.restrictToActor),
  });

  if (awaitingApproverCode) {
    const leftInbox = new Set<string>();
    for (let index = 0; index < rows.length; index += 1) {
      if (!isCostCentreManagerStage(rows[index]?.currentStage)) continue;
      const beforeStage = rows[index].currentStage;
      try {
        rows[index] = await repairDuplicateCostCentreApproval(rows[index]);
      } catch (error) {
        console.error('[payment-requests] inbox duplicate cost-centre repair failed', rows[index]?.requestNumber, error);
        continue;
      }
      if (compact(rows[index].currentStage).toLowerCase() !== compact(beforeStage).toLowerCase()
        && !paymentEmployeeCodesMatch(rows[index].currentApproverCode, awaitingApproverCode)) {
        leftInbox.add(rows[index].requestId);
      }
    }
    for (let index = 0; index < rows.length; index += 1) {
      if (leftInbox.has(rows[index]?.requestId) || !/hr\s*manager/i.test(compact(rows[index]?.currentStage))) continue;
      const beforeCode = rows[index].currentApproverCode;
      try {
        rows[index] = await repairMisroutedHrManager(rows[index]);
      } catch (error) {
        console.error('[payment-requests] inbox HR manager reroute failed', rows[index]?.requestNumber, error);
        continue;
      }
      if (!paymentEmployeeCodesMatch(beforeCode, rows[index].currentApproverCode)
        && !paymentEmployeeCodesMatch(rows[index].currentApproverCode, awaitingApproverCode)) {
        leftInbox.add(rows[index].requestId);
      }
    }
    if (leftInbox.size) rows = rows.filter((row) => !leftInbox.has(row.requestId));
  }

  if (input?.runRepairs) {
  // New project submissions still sitting with the PM (no approval yet) get line manager first.
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (!/project manager/i.test(compact(row.currentStage))) continue;
    try {
      rows[index] = await repairMissingProjectLineManager(row);
    } catch (error) {
      console.error('[payment-requests] project line-manager repair failed', row.requestNumber, error);
    }
  }

  // No project selected → Non-project path (do not keep PM because department is PROJECT).
  for (let index = 0; index < rows.length; index += 1) {
    try {
      rows[index] = await repairMisroutedProjectPathWithoutProject(rows[index]);
    } catch (error) {
      console.error('[payment-requests] non-project path repair failed', rows[index]?.requestNumber, error);
    }
  }

  for (let index = 0; index < rows.length; index += 1) {
    try {
      rows[index] = await repairMisroutedDepartmentHatReportingManager(rows[index]);
    } catch (error) {
      console.error('[payment-requests] dual-hat reporting manager repair failed', rows[index]?.requestNumber, error);
    }
  }

  for (let index = 0; index < rows.length; index += 1) {
    if (!/hr\s*manager/i.test(compact(rows[index]?.currentStage))) continue;
    try {
      rows[index] = await repairMisroutedHrManager(rows[index]);
    } catch (error) {
      console.error('[payment-requests] HR manager reroute failed', rows[index]?.requestNumber, error);
    }
  }

  for (let index = 0; index < rows.length; index += 1) {
    if (!compact(rows[index]?.costCentre)) continue;
    try {
      rows[index] = await repairMissingCostCentreGm(rows[index]);
    } catch (error) {
      console.error('[payment-requests] cost-centre GM repair failed', rows[index]?.requestNumber, error);
    }
  }

  for (let index = 0; index < rows.length; index += 1) {
    if (!isCostCentreManagerStage(rows[index]?.currentStage)) continue;
    try {
      rows[index] = await repairDuplicateCostCentreApproval(rows[index]);
    } catch (error) {
      console.error('[payment-requests] duplicate cost-centre approval repair failed', rows[index]?.requestNumber, error);
    }
  }

  // Travelling Expense/Allowance must include HR Manager after Reporting/Line Manager.
  for (const row of rows) {
    if (!['Pending Approval', 'Submitted', 'Finance Review'].includes(row.status)) continue;
    if (!isTravellingExpenseNature(compact(row.payload?.expenseNature))) continue;
    const stages = stagesFromPayload(row.payload);
    if (stages.some((stage) => /hr\s*manager/i.test(stage))) continue;
    try {
      await ensureApprovalStages(row);
    } catch (error) {
      console.error('[payment-requests] travelling HR stage repair failed', row.requestNumber, error);
    }
  }

  // Repair stored chains so Project > ₦5m / Non-project > ₦1m (and CFO > ₦5m) cannot skip MD/CEO.
  for (const row of rows) {
    if (!['Pending Approval', 'Submitted', 'Finance Review'].includes(row.status)) continue;
    const stages = stagesFromPayload(row.payload);
    const hasMd = stages.some((stage) => /md\s*\/?\s*ceo|managing director/i.test(stage));
    if (hasMd) continue;
    let amountNgn = Number(row.payload?.amountNgn || 0);
    if (!(amountNgn > 0)) {
      const currency = compact(row.currencyCode).toUpperCase() || 'NGN';
      if (currency !== 'NGN') {
        try {
          const converted = await convertAmountToNgn(row.netAmount, currency);
          amountNgn = Number(converted.amountNgn || 0);
        } catch {
          amountNgn = Number(row.netAmount || 0);
        }
      } else {
        amountNgn = Number(row.netAmount || 0);
      }
    }
    const pathType = compact(row.payload?.pathType) || (compact(row.projectCode) ? 'Project' : 'Non-project');
    const atCfoOver5m = /cfo/i.test(row.currentStage) && amountNgn > 5000000;
    if (!bandRequiresMdCeo(pathType, amountNgn) && !atCfoOver5m) continue;
    try {
      await ensureApprovalStages(row);
    } catch (error) {
      console.error('[payment-requests] MD/CEO chain repair failed', row.requestNumber, error);
    }
  }

  // Backfill prevailing FX metadata for foreign-currency rows missing conversion fields
  // (or still on obsolete system seed rates).
  for (const row of rows) {
    const currency = compact(row.currencyCode).toUpperCase() || 'NGN';
    if (currency === 'NGN') continue;
    const fxSource = compact(row.payload?.fxSource);
    const hasLiveFx = Number(row.payload?.fxRate) > 0
      && Number(row.payload?.amountNgn) > 0
      && compact(row.payload?.fxRateDate)
      && fxSource
      && !/seed|fallback/i.test(fxSource);
    if (hasLiveFx) continue;
    try {
      await ensureApprovalStages(row);
    } catch (error) {
      console.error('[payment-requests] FX backfill failed', row.requestNumber, error);
    }
  }
  }

  const workspace = emptyWorkspace();
  workspace.source = rows.length || (await ensureFinanceDb().catch(() => null))
    ? 'DLE Enterprise · finance.PaymentRequests'
    : 'Local finance workspace (DB offline)';
  workspace.rows = rows;
  workspace.generatedAt = nowIso();

  const now = new Date();
  const amountNgnOf = (row: PaymentRequestRow) => {
    const fromPayload = Number(row.payload?.amountNgn);
    if (Number.isFinite(fromPayload) && fromPayload > 0) return fromPayload;
    return Number(row.netAmount || 0);
  };
  const sum = (list: PaymentRequestRow[]) => list.reduce((total, row) => total + amountNgnOf(row), 0);
  const pending = rows.filter((row) => /pending|submitted|finance review/i.test(row.status));
  const returned = rows.filter((row) => /returned/i.test(row.status));
  const approved = rows.filter((row) => /^approved$/i.test(row.status));
  const ready = rows.filter((row) => /ready for treasury|^partially paid$/i.test(row.status));
  const inProgress = rows.filter((row) => /payment scheduled|payment processing|awaiting retirement|retirement submitted|treasury verification|finance verification/i.test(row.status));
  const paidMonth = rows.filter((row) => {
    if (!/^(paid|completed|retired|closed)$/i.test(row.status)) return false;
    const paidAt = row.paidAt ? new Date(row.paidAt) : row.updatedAt ? new Date(row.updatedAt) : null;
    return Boolean(paidAt && paidAt.getMonth() === now.getMonth() && paidAt.getFullYear() === now.getFullYear());
  });
  const rejected = rows.filter((row) => /rejected|cancelled/i.test(row.status));
  const drafts = rows.filter((row) => /draft/i.test(row.status));
  const actorCode = compact(input?.mineFor || input?.scopedToActorCode).toLowerCase();
  const mine = actorCode
    ? rows.filter((row) => row.requesterCode.toLowerCase() === actorCode)
    : [];

  workspace.summary = {
    totalRequests: rows.length,
    totalValue: sum(rows),
    pendingApproval: pending.length,
    pendingValue: sum(pending),
    returned: returned.length,
    returnedValue: sum(returned),
    approved: approved.length,
    approvedValue: sum(approved),
    readyForTreasury: ready.length,
    readyValue: sum(ready),
    inProgress: inProgress.length,
    inProgressValue: sum(inProgress),
    paidThisMonth: paidMonth.length,
    paidValue: sum(paidMonth),
    rejected: rejected.length,
    rejectedValue: sum(rejected),
  };
  const awaitingRetirement = rows.filter((row) => /^awaiting retirement$/i.test(row.status));
  const retirementSubmitted = rows.filter((row) =>
    /retirement submitted|treasury verification|finance verification/i.test(row.status));
  workspace.tabCounts = {
    all: rows.length,
    mine: mine.length,
    drafts: drafts.length,
    pending: pending.length,
    returned: returned.length,
    approved: approved.length,
    ready: ready.length,
    paid: paidMonth.length,
    rejected: rejected.length,
    retirement: awaitingRetirement.length + retirementSubmitted.length,
    awaitingRetirement: awaitingRetirement.length,
  };
  return workspace;
};

export type EmployeePaymentDashboard = {
  generatedAt: string;
  employeeCode: string;
  summary: {
    myRequests: number;
    drafts: number;
    pendingApproval: number;
    returned: number;
    awaitingMyApproval: number;
    paidThisMonth: number;
    outstandingAdvances: number;
    teamPayments: number;
    teamPending: number;
    teamSize: number;
  };
  recentMine: PaymentRequestRow[];
  awaitingMyApproval: PaymentRequestRow[];
  outstandingAdvances: PaymentRequestRow[];
  recentTeam: PaymentRequestRow[];
  eligibility: CashAdvanceEligibility | null;
};

export const buildEmployeePaymentDashboard = async (employeeCode: string): Promise<EmployeePaymentDashboard> => {
  const code = compact(employeeCode);
  const { listDirectReportsForLineManager } = await import('@/lib/finance-intelligence/payment-team-scope');
  const reports = code ? await listDirectReportsForLineManager(code).catch(() => []) : [];
  const [mineWorkspace, scopedWorkspace, eligibility, teamWorkspace] = await Promise.all([
    buildPaymentRequestsWorkspace({ mineFor: code || undefined, restrictToActor: true }),
    buildPaymentRequestsWorkspace({ scopedToActorCode: code || undefined, restrictToActor: true }),
    code ? getCashAdvanceEligibility(code).catch(() => null) : Promise.resolve(null),
    reports.length
      ? buildPaymentRequestsWorkspace({
        teamEmployeeCodes: reports.map((row) => row.employeeCode),
        restrictToActor: true,
      })
      : Promise.resolve(emptyWorkspace()),
  ]);

  const mine = mineWorkspace.rows;
  const awaitingMyApproval = scopedWorkspace.rows.filter((row) =>
    code
    && paymentEmployeeCodesMatch(code, row.currentApproverCode)
    && /pending|submitted|finance review/i.test(row.status));
  const outstandingAdvances = (eligibility?.outstanding || []).map((item) =>
    mine.find((row) => row.requestId === item.requestId)
    || scopedWorkspace.rows.find((row) => row.requestId === item.requestId)
    || null).filter(Boolean) as PaymentRequestRow[];

  const now = new Date();
  const paidThisMonth = mine.filter((row) => {
    if (!/^(paid|completed|retired|closed)$/i.test(row.status)) return false;
    const paidAt = row.paidAt ? new Date(row.paidAt) : row.updatedAt ? new Date(row.updatedAt) : null;
    return Boolean(paidAt && paidAt.getMonth() === now.getMonth() && paidAt.getFullYear() === now.getFullYear());
  });

  const teamRows = teamWorkspace.rows;
  const teamPending = teamRows.filter((row) => /pending|submitted|finance review/i.test(row.status));

  return {
    generatedAt: nowIso(),
    employeeCode: code,
    summary: {
      myRequests: mine.length,
      drafts: mine.filter((row) => /draft/i.test(row.status)).length,
      pendingApproval: mine.filter((row) => /pending|submitted|finance review/i.test(row.status)).length,
      returned: mine.filter((row) => /returned/i.test(row.status)).length,
      awaitingMyApproval: awaitingMyApproval.length,
      paidThisMonth: paidThisMonth.length,
      outstandingAdvances: eligibility?.outstandingCount || outstandingAdvances.length,
      teamPayments: teamRows.length,
      teamPending: teamPending.length,
      teamSize: reports.length,
    },
    recentMine: mine.slice(0, 8),
    awaitingMyApproval: awaitingMyApproval.slice(0, 8),
    outstandingAdvances,
    recentTeam: teamRows.slice(0, 8),
    eligibility,
  };
};

/** Durable finance data root (site/data/finance). Survives IIS republish. */
export { paymentAttachmentsRoot, describePaymentAttachmentStorage, ensurePaymentAttachmentsStorage };
/** @deprecated Prefer paymentAttachmentsRoot() — kept for older imports. */
export const PAYMENT_ATTACHMENTS_ROOT = paymentAttachmentsRoot();
export const PAYMENT_ATTACHMENT_MAX_BYTES = 8 * 1024 * 1024;
export const PAYMENT_ATTACHMENT_MAX_FILES = 8;
const PAYMENT_ATTACHMENT_ALLOWED_EXT = new Set([
  '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.doc', '.docx', '.xls', '.xlsx', '.csv', '.txt',
]);

const safeAttachmentName = (fileName: string) =>
  String(fileName || 'attachment.bin').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'attachment.bin';

export const normalizePaymentAttachmentUpload = (input: {
  fileName: string;
  mimeType?: string;
  contentBase64: string;
  uploadedBy?: string;
  kind?: 'supporting' | 'payment-evidence' | 'retirement-evidence';
}): { meta: PaymentRequestAttachment; bytes: Buffer } => {
  const originalName = compact(input.fileName) || 'attachment.bin';
  const ext = path.extname(originalName).toLowerCase();
  if (ext && !PAYMENT_ATTACHMENT_ALLOWED_EXT.has(ext)) {
    throw new Error(`Unsupported file type for ${originalName}. Use PDF, image, Word, Excel, CSV or TXT.`);
  }
  const bytes = Buffer.from(String(input.contentBase64 || ''), 'base64');
  if (!bytes.length) throw new Error(`Attachment ${originalName} is empty or invalid.`);
  if (bytes.length > PAYMENT_ATTACHMENT_MAX_BYTES) {
    throw new Error(`Attachment ${originalName} exceeds the 8 MB limit.`);
  }
  const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const fileName = `${id}-${safeAttachmentName(originalName)}`;
  return {
    bytes,
    meta: {
      id,
      fileName,
      originalName,
      mimeType: compact(input.mimeType) || 'application/octet-stream',
      size: bytes.length,
      uploadedAt: nowIso(),
      uploadedBy: compact(input.uploadedBy) || 'System',
      kind: input.kind || 'supporting',
    },
  };
};

export const savePaymentAttachmentFile = async (requestId: string, fileName: string, bytes: Buffer) => {
  const saved = await savePaymentAttachmentFileToStore(requestId, fileName, bytes);
  return saved.fileName;
};

export const readPaymentAttachmentFile = async (requestId: string, fileName: string) => {
  const result = await readPaymentAttachmentFileFromStore(requestId, fileName);
  return { bytes: result.bytes, fileName: result.fileName };
};

export const appendPaymentRequestAttachments = async (
  requestId: string,
  attachments: PaymentRequestAttachment[],
) => {
  const pool = await ensureFinanceDb();
  if (!pool) throw new Error('Finance database is unavailable.');
  const existing = await getPaymentRequestById(requestId);
  if (!existing) throw new Error('Payment request not found.');
  const merged = [...(existing.attachments || []), ...attachments];
  await pool.request()
    .input('RequestId', sql.NVarChar(60), requestId)
    .input('AttachmentsJson', sql.NVarChar(sql.MAX), JSON.stringify(merged))
    .query(`
UPDATE [finance].[PaymentRequests]
SET [AttachmentsJson] = @AttachmentsJson,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
  return merged;
};

export const createPaymentRequest = async (input: CreatePaymentRequestInput) => {
  if (!PAYMENT_TYPES.includes(input.paymentType)) {
    throw new Error('Only Cash Advance, Supplier Invoice, and Expense payments are enabled.');
  }
  const title = compact(input.title);
  const beneficiaryName = compact(input.beneficiaryName);
  const beneficiaryCode = compact(input.beneficiaryCode);
  const amount = moneyRound(Number(input.amount || 0));
  const paymentSiteCode = normalizeSiteCode(input.paymentSiteCode || input.companyCode);
  const paymentSiteName = compact(input.paymentSiteName);
  const expenseCode = compact(input.expenseCode);
  const requesterCodeForHats = compact(input.requesterCode) || beneficiaryCode;
  let department = compact(input.department);
  if (paymentUsesProcurementHat({
    employeeCode: requesterCodeForHats,
    department,
    paymentType: input.paymentType,
  })) {
    department = 'PROCUREMENT';
  }
  const location = compact(input.location);
  let waiverIdToConsume: string | null = null;

  if (!title) throw new Error('Request title is required.');
  if (!beneficiaryName) throw new Error('Employee / beneficiary is required.');
  if (!(amount > 0)) throw new Error('Amount must be greater than zero.');

  if (input.paymentType === 'Cash Advance Payment') {
    if (!beneficiaryCode) throw new Error('Employee code is required.');
    if (!paymentSiteCode) throw new Error('Payment site is required.');
    if (!expenseCode) throw new Error('Request title (expense code) is required.');
    if (!department) throw new Error('Department is required.');
    if (!location) throw new Error('Location is required.');
    if (!compact(input.businessJustification) || compact(input.businessJustification).length < 10) {
      throw new Error('Business justification must be at least 10 characters.');
    }
    const currency = compact(input.currencyCode || 'NGN').toUpperCase();
    if (!ALLOWED_PAYMENT_CURRENCIES.includes(currency as typeof ALLOWED_PAYMENT_CURRENCIES[number])) {
      throw new Error('Currency must be NGN, USD, EUR or GBP.');
    }
    input.currencyCode = currency;
    if (!(amount >= 1)) throw new Error('Amount must be at least 1.00.');

    const outstanding = await countOutstandingCashAdvances(beneficiaryCode);
    const allowance = cashAdvanceOpenAllowance(beneficiaryCode);
    if (outstanding >= allowance) {
      const waiver = await findActiveCashAdvanceWaiver(beneficiaryCode);
      if (!waiver) {
        throw new Error(
          allowance > 1
            ? `${beneficiaryCode} already has ${outstanding} open cash advances. The allowance is ${allowance} without retirement. Retire one before raising another.`
            : `${beneficiaryCode} has ${outstanding} outstanding cash advance${outstanding === 1 ? '' : 's'} awaiting retirement. Retire the previous advance, or ask Finance/CFO to cancel or waive it before raising a new one.`,
        );
      }
      waiverIdToConsume = waiver.waiverId;
      input.overrideOutstandingAdvance = true;
      input.overrideReason = `CFO waiver ${waiver.waiverId}: ${waiver.reason}`;
    }
  } else {
    const currency = compact(input.currencyCode || 'NGN').toUpperCase();
    if (!ALLOWED_PAYMENT_CURRENCIES.includes(currency as typeof ALLOWED_PAYMENT_CURRENCIES[number])) {
      throw new Error('Currency must be NGN, USD, EUR or GBP.');
    }
    input.currencyCode = currency;
  }

  if (!compact(input.costCentre)) {
    throw new Error('Cost Centre is required. Select a department as the cost centre.');
  }

  if (input.paymentType === 'Supplier Invoice Payment') {
    if (!compact(input.invoiceNumber)) throw new Error('Invoice number is required for supplier payments.');
    if (!beneficiaryCode && !beneficiaryName) throw new Error('Select a supplier from the supplier master.');
    const uploadCount = (input.attachmentUploads?.length || 0) + (input.attachments?.length || 0);
    if (uploadCount < 1) {
      throw new Error('Supporting documents are required for supplier invoice payments.');
    }
    input.invoiceCategory = 'po-backed';
    input.requestCategory = compact(input.requestCategory) || 'PO-backed Invoice';
    input.expenseNature = '';
  }

  if (input.paymentType === 'Expense Payment') {
    if (!compact(input.invoiceNumber)) throw new Error('Bill / invoice number is required for expense payments.');
    if (!beneficiaryCode && !beneficiaryName) throw new Error('Payee / supplier name is required.');
    const uploadCount = (input.attachmentUploads?.length || 0) + (input.attachments?.length || 0);
    if (uploadCount < 1) {
      throw new Error('Supporting documents are required for expense payments.');
    }
    if (!compact(input.expenseNature)) {
      throw new Error('Expense nature is required (e.g. Utility, LAWMA).');
    }
    input.invoiceCategory = 'expense-no-po';
    input.requestCategory = 'Expense (No PO)';
    input.purchaseOrderNo = '';
    input.deliveryNoteNo = '';
    input.grnNo = '';
  }

  const pool = await ensureFinanceDb();
  if (!pool) throw new Error('Finance database is unavailable.');

  const requestId = `PREQ-${Date.now()}`;
  const preparedUploads = (input.attachmentUploads || []).map((item) =>
    normalizePaymentAttachmentUpload({ ...item, uploadedBy: input.actor }));
  if (preparedUploads.length > PAYMENT_ATTACHMENT_MAX_FILES) {
    throw new Error(`You can attach up to ${PAYMENT_ATTACHMENT_MAX_FILES} supporting documents.`);
  }
  for (const item of preparedUploads) {
    await savePaymentAttachmentFile(requestId, item.meta.fileName, item.bytes);
  }
  const attachments = [
    ...(input.attachments || []),
    ...preparedUploads.map((item) => item.meta),
  ];
  if (isVendorPaymentType(input.paymentType) && attachments.length < 1) {
    throw new Error('Supporting documents are required for supplier and expense payments.');
  }

  const requestNumber = await nextRequestNumber({
    paymentType: input.paymentType,
    paymentSiteCode,
  });
  const vatAmount = moneyRound(Number(input.vatAmount || 0));
  const whtAmount = moneyRound(Number(input.whtAmount || 0));
  const retentionAmount = moneyRound(Number(input.retentionAmount || 0));
  const grossAmount = amount;
  const netAmount = moneyRound(grossAmount + vatAmount - whtAmount - retentionAmount);
  const submit = Boolean(input.submit);
  const fixedStages = (input.fixedApprovalStages || []).map((stage) => compact(stage)).filter(Boolean);
  const stageInfo = submit && fixedStages.length
    ? await (async () => {
      const converted = await convertAmountToNgn(amount, compact(input.currencyCode) || 'NGN').catch(() => ({
        amountNgn: amount,
        fxRate: 1,
        fxRateDate: new Date().toISOString().slice(0, 10),
        fxSource: 'Telephone allowance',
      }));
      return {
        stage: fixedStages[0],
        status: 'Pending Approval' as const,
        matrixRuleName: input.sourceModule === 'telephone-allowance' ? 'TELEPHONE_ALLOWANCE' : 'FIXED_APPROVAL_CHAIN',
        approvalLevel: fixedStages.length,
        stages: fixedStages,
        pathType: 'Non-project' as const,
        amountNgn: converted.amountNgn,
        fxRate: converted.fxRate,
        fxRateDate: converted.fxRateDate,
        fxSource: converted.fxSource,
      };
    })()
    : submit
    ? await resolveInitialStage(netAmount, input.paymentType, {
      currencyCode: compact(input.currencyCode) || 'NGN',
      department,
      projectCode: compact(input.projectCode),
      requesterCode: compact(input.requesterCode) || beneficiaryCode,
      supervisorName: compact(input.supervisorName),
      expenseNature: input.paymentType === 'Expense Payment' ? compact(input.expenseNature) : undefined,
      costCentre: compact(input.costCentre),
      location: compact(input.location),
      paymentSiteCode: compact(input.paymentSiteCode),
      companyCode: compact(input.companyCode),
    })
    : {
      stage: 'Draft',
      status: 'Draft' as const,
      matrixRuleName: null as string | null,
      approvalLevel: 0,
      stages: [] as string[],
      pathType: 'Non-project' as const,
      amountNgn: netAmount,
      fxRate: 1,
    };

  // Refuse to create a submitted request that has nowhere valid to route.
  if (submit) {
    await assertReportingManagerRoutable({
      stage: stageInfo.stage,
      requesterCode: compact(input.requesterCode) || beneficiaryCode,
      requesterName: compact(input.requesterName) || beneficiaryName,
      department,
    });
  }

  await pool.request()
    .input('RequestId', sql.NVarChar(60), requestId)
    .input('RequestNumber', sql.NVarChar(60), requestNumber)
    .input('PaymentType', sql.NVarChar(80), input.paymentType)
    .input('RequestCategory', sql.NVarChar(80), compact(input.requestCategory) || input.paymentType)
    .input('Title', sql.NVarChar(250), title)
    .input('Purpose', sql.NVarChar(sql.MAX), compact(input.purpose) || expenseCode || null)
    .input('BusinessJustification', sql.NVarChar(sql.MAX), compact(input.businessJustification) || null)
    .input('BeneficiaryType', sql.NVarChar(40), isVendorPaymentType(input.paymentType) ? 'Supplier' : 'Employee')
    .input('BeneficiaryCode', sql.NVarChar(80), beneficiaryCode || null)
    .input('BeneficiaryName', sql.NVarChar(250), beneficiaryName)
    .input('BeneficiaryBankSummary', sql.NVarChar(500), compact(input.beneficiaryBankSummary) || null)
    .input('Description', sql.NVarChar(sql.MAX), compact(input.description) || title)
    .input('GrossAmount', sql.Decimal(19, 4), grossAmount)
    .input('VatAmount', sql.Decimal(19, 4), vatAmount)
    .input('WhtAmount', sql.Decimal(19, 4), whtAmount)
    .input('RetentionAmount', sql.Decimal(19, 4), retentionAmount)
    .input('NetAmount', sql.Decimal(19, 4), netAmount)
    .input('CurrencyCode', sql.NVarChar(10), compact(input.currencyCode) || 'NGN')
    .input('CompanyCode', sql.NVarChar(40), paymentSiteCode || 'DLE')
    .input('PaymentSiteCode', sql.NVarChar(40), paymentSiteCode || null)
    .input('PaymentSiteName', sql.NVarChar(200), paymentSiteName || null)
    .input('ExpenseCode', sql.NVarChar(40), expenseCode || null)
    .input('Department', sql.NVarChar(150), department || null)
    .input('Location', sql.NVarChar(150), location || null)
    .input('CostCentre', sql.NVarChar(80), compact(input.costCentre) || null)
    .input('ProjectCode', sql.NVarChar(80), compact(input.projectCode) || null)
    .input('Priority', sql.NVarChar(40), compact(input.priority) || 'Normal')
    .input('RequiredDate', sql.Date, input.requiredDate ? new Date(input.requiredDate) : null)
    .input('RequesterCode', sql.NVarChar(60), compact(input.requesterCode) || beneficiaryCode || null)
    .input('RequesterName', sql.NVarChar(200), compact(input.requesterName) || input.actor)
    .input('RequesterJobTitle', sql.NVarChar(150), compact(input.requesterJobTitle) || null)
    .input('SupervisorName', sql.NVarChar(200), compact(input.supervisorName) || null)
    .input('SubmittedAt', sql.DateTime2, submit ? new Date() : null)
    .input('CurrentStage', sql.NVarChar(80), stageInfo.stage)
    .input('Status', sql.NVarChar(40), stageInfo.status)
    .input('OverrideOutstandingAdvance', sql.Bit, Boolean(input.overrideOutstandingAdvance))
    .input('OverrideReason', sql.NVarChar(sql.MAX), compact(input.overrideReason) || null)
    .input('InvoiceNumber', sql.NVarChar(120), compact(input.invoiceNumber) || null)
    .input('InvoiceDate', sql.Date, input.invoiceDate ? new Date(input.invoiceDate) : null)
    .input('DueDate', sql.Date, input.dueDate ? new Date(input.dueDate) : null)
    .input('PurchaseOrderNo', sql.NVarChar(120), compact(input.purchaseOrderNo) || null)
    .input('DeliveryNoteNo', sql.NVarChar(120), compact(input.deliveryNoteNo) || null)
    .input('GrnNo', sql.NVarChar(120), compact(input.grnNo) || null)
    .input('ContractNo', sql.NVarChar(120), compact(input.contractNo) || null)
    .input('PayloadJson', sql.NVarChar(sql.MAX), JSON.stringify({
      matrixRuleName: stageInfo.matrixRuleName,
      approvalLevel: stageInfo.approvalLevel,
      stages: 'stages' in stageInfo ? stageInfo.stages : [],
      pathType: 'pathType' in stageInfo ? stageInfo.pathType : null,
      amountNgn: 'amountNgn' in stageInfo ? stageInfo.amountNgn : netAmount,
      fxRate: 'fxRate' in stageInfo ? stageInfo.fxRate : 1,
      fxRateDate: 'fxRateDate' in stageInfo ? stageInfo.fxRateDate : null,
      fxSource: 'fxSource' in stageInfo ? stageInfo.fxSource : null,
      expenseCode,
      paymentSiteCode,
      paymentSiteName,
      location,
      invoiceCategory: invoiceCategoryForPaymentType(input.paymentType),
      expenseNature: input.paymentType === 'Expense Payment'
        ? (compact(input.expenseNature) || null)
        : null,
      approvalChainLocked: Boolean(input.lockApprovalChain || fixedStages.length),
      sourceModule: compact(input.sourceModule) || null,
      telephoneCycleId: compact(input.telephoneCycleId) || null,
      telephoneCycleCode: compact(input.telephoneCycleCode) || null,
    }))
    .input('AttachmentsJson', sql.NVarChar(sql.MAX), JSON.stringify(attachments))
    .query(`
INSERT INTO [finance].[PaymentRequests] (
  [RequestId], [RequestNumber], [PaymentType], [RequestCategory], [Title], [Purpose], [BusinessJustification],
  [BeneficiaryType], [BeneficiaryCode], [BeneficiaryName], [BeneficiaryBankSummary], [Description],
  [GrossAmount], [VatAmount], [WhtAmount], [RetentionAmount], [NetAmount], [CurrencyCode],
  [CompanyCode], [PaymentSiteCode], [PaymentSiteName], [ExpenseCode], [Department], [Location], [CostCentre], [ProjectCode], [Priority], [RequiredDate],
  [RequesterCode], [RequesterName], [RequesterJobTitle], [SupervisorName], [SubmittedAt],
  [CurrentStage], [Status], [OverrideOutstandingAdvance], [OverrideReason],
  [InvoiceNumber], [InvoiceDate], [DueDate], [PurchaseOrderNo], [DeliveryNoteNo], [GrnNo], [ContractNo], [PayloadJson], [AttachmentsJson]
) VALUES (
  @RequestId, @RequestNumber, @PaymentType, @RequestCategory, @Title, @Purpose, @BusinessJustification,
  @BeneficiaryType, @BeneficiaryCode, @BeneficiaryName, @BeneficiaryBankSummary, @Description,
  @GrossAmount, @VatAmount, @WhtAmount, @RetentionAmount, @NetAmount, @CurrencyCode,
  @CompanyCode, @PaymentSiteCode, @PaymentSiteName, @ExpenseCode, @Department, @Location, @CostCentre, @ProjectCode, @Priority, @RequiredDate,
  @RequesterCode, @RequesterName, @RequesterJobTitle, @SupervisorName, @SubmittedAt,
  @CurrentStage, @Status, @OverrideOutstandingAdvance, @OverrideReason,
  @InvoiceNumber, @InvoiceDate, @DueDate, @PurchaseOrderNo, @DeliveryNoteNo, @GrnNo, @ContractNo, @PayloadJson, @AttachmentsJson
)
`);

  const waiverId = waiverIdToConsume;
  if (waiverId) {
    await consumeCashAdvanceWaiver(waiverId, requestId);
  }
  if (input.openingHistory?.length) {
    for (const item of input.openingHistory) {
      await logAction({
        requestId,
        actionType: item.actionType,
        stage: item.stage,
        actorName: item.actorName,
        actorCode: item.actorCode,
        comment: item.comment,
        createdAt: item.createdAt,
      });
    }
  } else {
    await logAction({
      requestId,
      actionType: submit ? 'Submitted' : 'Created',
      stage: stageInfo.stage,
      actorName: input.actor,
      actorCode: input.requesterCode,
      comment: submit ? 'Payment request submitted for approval.' : 'Payment request saved as draft.',
      reason: input.overrideReason,
    });
  }

  if (submit && stageInfo.stage && stageInfo.stage !== 'Draft') {
    await assignCurrentApprover({
      requestId,
      stage: stageInfo.stage,
      requesterCode: compact(input.requesterCode) || beneficiaryCode,
      projectCode: compact(input.projectCode),
      department: compact(input.department),
      costCentre: compact(input.costCentre),
      supervisorName: compact(input.supervisorName),
      paymentType: input.paymentType,
    });
  }

  const workspace = await buildPaymentRequestsWorkspace();
  const request = workspace.rows.find((row) => row.requestId === requestId) || null;

  if (submit && request) {
    await notifyPaymentApprovalRequired({
      request,
      stage: request.currentStage || stageInfo.stage,
      actorName: input.actor,
      baseUrl: resolveWorkflowLinkOrigin(),
    }).catch((error) => console.error('[payment-requests] submit notification failed', error));
  }

  refreshProjectPaymentCosts();
  return { request, workspace };
};

/** Expense payment already raised from a telephone allowance cycle, if any. */
export const findTelephoneAllowancePaymentRequest = async (cycleId: string) => {
  const id = compact(cycleId);
  if (!id) return null;
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return null;
  try {
    const result = await pool.request()
      .input('CycleId', sql.NVarChar(120), id)
      .query(`
SELECT TOP 1 [RequestId], [RequestNumber]
FROM [finance].[PaymentRequests]
WHERE JSON_VALUE([PayloadJson], '$.telephoneCycleId') = @CycleId
ORDER BY [CreatedAt] DESC
`);
    const row = result.recordset?.[0];
    if (!row) return null;
    return {
      requestId: compact(row.RequestId),
      requestNumber: compact(row.RequestNumber),
    };
  } catch (error) {
    console.error('[payment-requests] telephone cycle lookup failed', error);
    return null;
  }
};

export type UpdateReturnedPaymentRequestInput = CreatePaymentRequestInput & {
  requestId: string;
  actorCode?: string;
  /** When true (default), send back into approval. When false, keep Returned after saving edits. */
  resubmit?: boolean;
  /**
   * Supporting attachment IDs to retain. When provided, other supporting docs are removed.
   * Payment/retirement evidence is always retained.
   */
  keepAttachmentIds?: string[];
};

/** Edit a draft, returned, or not-yet-approved pending payment request; optionally submit / resubmit. */
export const updateReturnedPaymentRequest = async (input: UpdateReturnedPaymentRequestInput) => {
  const requestId = compact(input.requestId);
  if (!requestId) throw new Error('requestId is required.');

  const existing = await getPaymentRequestById(requestId);
  if (!existing) throw new Error('Payment request not found.');
  const wasDraft = /^draft$/i.test(existing.status);
  const wasReturned = /^returned$/i.test(existing.status);
  const wasPending = /pending|submitted|finance review/i.test(existing.status);
  if (!wasDraft && !wasReturned && !wasPending) {
    throw new Error('Only draft, returned, or not-yet-approved payment requests can be edited.');
  }
  const submittedProjectCode = input.projectCode === undefined || input.projectCode === null
    ? compact(existing.projectCode)
    : compact(input.projectCode);
  const projectCode = !submittedProjectCode || isCorporateOrPlaceholderProjectCode(submittedProjectCode)
    ? ''
    : submittedProjectCode;
  if (wasPending) {
    const hasApproval = await paymentRequestHasApprovalAction(requestId);
    if (hasApproval) {
      throw new Error('This payment request can no longer be edited because an approver has already acted.');
    }
  }

  const actorCode = compact(input.actorCode || input.requesterCode);
  const isOwner = actorCode
    && (
      actorCode.toLowerCase() === compact(existing.requesterCode).toLowerCase()
      || (
        existing.paymentType === 'Cash Advance Payment'
        && actorCode.toLowerCase() === compact(existing.beneficiaryCode).toLowerCase()
      )
    );
  if (!isOwner) {
    throw new Error('Only the requester can edit this payment request.');
  }

  if (existing.paymentType !== input.paymentType) {
    throw new Error('Payment type cannot be changed when editing this request.');
  }

  const title = compact(input.title) || existing.title;
  const beneficiaryName = compact(input.beneficiaryName) || existing.beneficiaryName;
  const beneficiaryCode = compact(input.beneficiaryCode) || existing.beneficiaryCode;
  const amount = moneyRound(Number(input.amount || 0));
  const paymentSiteCode = normalizeSiteCode(input.paymentSiteCode || input.companyCode) || existing.paymentSiteCode;
  const paymentSiteName = compact(input.paymentSiteName) || existing.paymentSiteName;
  const expenseCode = compact(input.expenseCode) || existing.expenseCode;
  let department = compact(input.department) || existing.department;
  const requesterCodeForHats = compact(input.requesterCode) || existing.requesterCode || beneficiaryCode;
  if (paymentUsesProcurementHat({
    employeeCode: requesterCodeForHats,
    department,
    paymentType: existing.paymentType,
  })) {
    department = 'PROCUREMENT';
  }
  const location = compact(input.location) || existing.location;
  // Pending (not-yet-approved) edits always stay in the approval queue from stage 1.
  const resubmit = wasPending ? true : input.resubmit !== false;

  if (!title) throw new Error('Request title is required.');
  if (!beneficiaryName) throw new Error('Employee / beneficiary is required.');
  if (!(amount > 0)) throw new Error('Amount must be greater than zero.');
  if (!compact(input.costCentre) && !compact(existing.costCentre)) {
    throw new Error('Cost Centre is required. Select a department as the cost centre.');
  }

  if (existing.paymentType === 'Cash Advance Payment') {
    if (!beneficiaryCode) throw new Error('Employee code is required.');
    if (!paymentSiteCode) throw new Error('Payment site is required.');
    if (!expenseCode) throw new Error('Request title (expense code) is required.');
    if (!department) throw new Error('Department is required.');
    if (!location) throw new Error('Location is required.');
    if (!compact(input.businessJustification) || compact(input.businessJustification).length < 10) {
      throw new Error('Business justification must be at least 10 characters.');
    }
  }

  const currency = compact(input.currencyCode || existing.currencyCode || 'NGN').toUpperCase();
  if (!ALLOWED_PAYMENT_CURRENCIES.includes(currency as typeof ALLOWED_PAYMENT_CURRENCIES[number])) {
    throw new Error('Currency must be NGN, USD, EUR or GBP.');
  }

  let requestCategory = compact(input.requestCategory) || existing.requestCategory;
  let invoiceCategory = compact(input.invoiceCategory) || compact(existing.payload?.invoiceCategory) || '';
  let expenseNature = compact(input.expenseNature) || compact(existing.payload?.expenseNature);
  let purchaseOrderNo = compact(input.purchaseOrderNo);
  let deliveryNoteNo = compact(input.deliveryNoteNo);
  let grnNo = compact(input.grnNo);

  if (existing.paymentType === 'Supplier Invoice Payment') {
    if (!compact(input.invoiceNumber) && !existing.invoiceNumber) {
      throw new Error('Invoice number is required for supplier payments.');
    }
    invoiceCategory = 'po-backed';
    requestCategory = compact(input.requestCategory) || 'PO-backed Invoice';
    expenseNature = '';
  }

  if (existing.paymentType === 'Expense Payment' || isExpenseNoPoPayment(existing)) {
    if (!compact(input.invoiceNumber) && !existing.invoiceNumber) {
      throw new Error('Bill / invoice number is required for expense payments.');
    }
    invoiceCategory = 'expense-no-po';
    purchaseOrderNo = '';
    deliveryNoteNo = '';
    grnNo = '';
    requestCategory = 'Expense (No PO)';
    if (!expenseNature) {
      throw new Error('Expense nature is required (e.g. Utility, LAWMA).');
    }
  }

  const preparedUploads = (input.attachmentUploads || []).map((item) =>
    normalizePaymentAttachmentUpload({ ...item, uploadedBy: input.actor }));
  for (const item of preparedUploads) {
    await savePaymentAttachmentFile(requestId, item.meta.fileName, item.bytes);
  }
  const existingList = Array.isArray(existing.attachments) ? existing.attachments : [];
  const protectedKinds = new Set(['payment-evidence', 'retirement-evidence']);
  const keepIds = Array.isArray(input.keepAttachmentIds)
    ? new Set(input.keepAttachmentIds.map((id) => compact(id)).filter(Boolean))
    : null;
  const keepExisting = keepIds
    ? existingList.filter((att) => {
      const kind = compact(att.kind) || 'supporting';
      if (protectedKinds.has(kind)) return true;
      return keepIds.has(compact(att.id)) || keepIds.has(compact(att.fileName));
    })
    : existingList;
  const attachments = [...keepExisting, ...preparedUploads.map((item) => item.meta)];
  if (isVendorPaymentType(existing.paymentType) && attachments.filter((att) => !protectedKinds.has(compact(att.kind) || 'supporting')).length < 1) {
    throw new Error('Supporting documents are required for supplier and expense payments.');
  }

  const vatAmount = moneyRound(Number(input.vatAmount ?? existing.vatAmount ?? 0));
  const whtAmount = moneyRound(Number(input.whtAmount ?? existing.whtAmount ?? 0));
  const retentionAmount = moneyRound(Number(input.retentionAmount ?? existing.retentionAmount ?? 0));
  const grossAmount = amount;
  const netAmount = moneyRound(grossAmount + vatAmount - whtAmount - retentionAmount);

  const lockedStages = existing.payload?.approvalChainLocked === true
    ? stagesFromPayload(existing.payload)
    : [];
  const stageInfo = resubmit && lockedStages.length
    ? {
      stage: lockedStages[0],
      status: 'Pending Approval' as const,
      matrixRuleName: compact(existing.payload?.matrixRuleName) || 'TELEPHONE_ALLOWANCE',
      approvalLevel: lockedStages.length,
      stages: lockedStages,
      pathType: 'Non-project' as const,
      amountNgn: Number(existing.payload?.amountNgn || netAmount),
      fxRate: Number(existing.payload?.fxRate || 1),
      fxRateDate: compact(existing.payload?.fxRateDate) || null,
      fxSource: compact(existing.payload?.fxSource) || null,
    }
    : resubmit
    ? await resolveInitialStage(netAmount, existing.paymentType, {
      currencyCode: currency,
      department,
      projectCode,
      requesterCode: compact(input.requesterCode) || existing.requesterCode || beneficiaryCode,
      supervisorName: compact(input.supervisorName) || existing.supervisorName,
      expenseNature: (existing.paymentType === 'Expense Payment' || isExpenseNoPoPayment(existing))
        ? expenseNature
        : undefined,
      costCentre: compact(input.costCentre) || existing.costCentre,
      location: compact(input.location) || existing.location,
      paymentSiteCode: compact(input.paymentSiteCode) || existing.paymentSiteCode,
      companyCode: compact(input.companyCode) || existing.companyCode,
    })
    : wasDraft
      ? {
        stage: 'Draft',
        status: 'Draft' as const,
        matrixRuleName: compact(existing.payload?.matrixRuleName) || null,
        approvalLevel: Number(existing.payload?.approvalLevel || 0),
        stages: Array.isArray(existing.payload?.stages)
          ? (existing.payload.stages as unknown[]).map((item) => compact(item)).filter(Boolean)
          : [],
        pathType: (compact(existing.payload?.pathType) || 'Non-project') as 'Project' | 'Non-project',
        amountNgn: Number(existing.payload?.amountNgn || netAmount),
        fxRate: Number(existing.payload?.fxRate || 1),
        fxRateDate: compact(existing.payload?.fxRateDate) || null,
        fxSource: compact(existing.payload?.fxSource) || null,
      }
      : {
        stage: 'Returned for Correction',
        status: 'Returned' as const,
        matrixRuleName: compact(existing.payload?.matrixRuleName) || null,
        approvalLevel: Number(existing.payload?.approvalLevel || 0),
        stages: Array.isArray(existing.payload?.stages)
          ? (existing.payload.stages as unknown[]).map((item) => compact(item)).filter(Boolean)
          : [],
        pathType: (compact(existing.payload?.pathType) || 'Non-project') as 'Project' | 'Non-project',
        amountNgn: Number(existing.payload?.amountNgn || netAmount),
        fxRate: Number(existing.payload?.fxRate || 1),
        fxRateDate: compact(existing.payload?.fxRateDate) || null,
        fxSource: compact(existing.payload?.fxSource) || null,
      };

  const pool = await ensureFinanceDb();
  if (!pool) throw new Error('Finance database is unavailable.');

  const payload = {
    ...(existing.payload || {}),
    matrixRuleName: stageInfo.matrixRuleName,
    approvalLevel: stageInfo.approvalLevel,
    stages: 'stages' in stageInfo ? stageInfo.stages : [],
    pathType: 'pathType' in stageInfo ? stageInfo.pathType : null,
    amountNgn: 'amountNgn' in stageInfo ? stageInfo.amountNgn : netAmount,
    fxRate: 'fxRate' in stageInfo ? stageInfo.fxRate : 1,
    fxRateDate: 'fxRateDate' in stageInfo ? stageInfo.fxRateDate : null,
    fxSource: 'fxSource' in stageInfo ? stageInfo.fxSource : null,
    expenseCode,
    paymentSiteCode,
    paymentSiteName,
    location,
    invoiceCategory: isVendorPaymentType(existing.paymentType)
      ? (invoiceCategory || invoiceCategoryForPaymentType(existing.paymentType))
      : null,
    expenseNature: (existing.paymentType === 'Expense Payment' || isExpenseNoPoPayment(existing))
      ? (expenseNature || null)
      : null,
  };

  await pool.request()
    .input('RequestId', sql.NVarChar(60), requestId)
    .input('RequestCategory', sql.NVarChar(80), requestCategory || existing.paymentType)
    .input('Title', sql.NVarChar(250), title)
    .input('Purpose', sql.NVarChar(sql.MAX), compact(input.purpose) || expenseCode || existing.purpose || null)
    .input('BusinessJustification', sql.NVarChar(sql.MAX), compact(input.businessJustification) || existing.businessJustification || null)
    .input('BeneficiaryCode', sql.NVarChar(80), beneficiaryCode || null)
    .input('BeneficiaryName', sql.NVarChar(250), beneficiaryName)
    .input('BeneficiaryBankSummary', sql.NVarChar(500), compact(input.beneficiaryBankSummary) || existing.beneficiaryBankSummary || null)
    .input('Description', sql.NVarChar(sql.MAX), compact(input.description) || title)
    .input('GrossAmount', sql.Decimal(19, 4), grossAmount)
    .input('VatAmount', sql.Decimal(19, 4), vatAmount)
    .input('WhtAmount', sql.Decimal(19, 4), whtAmount)
    .input('RetentionAmount', sql.Decimal(19, 4), retentionAmount)
    .input('NetAmount', sql.Decimal(19, 4), netAmount)
    .input('CurrencyCode', sql.NVarChar(10), currency)
    .input('CompanyCode', sql.NVarChar(40), paymentSiteCode || existing.companyCode || 'DLE')
    .input('PaymentSiteCode', sql.NVarChar(40), paymentSiteCode || null)
    .input('PaymentSiteName', sql.NVarChar(200), paymentSiteName || null)
    .input('ExpenseCode', sql.NVarChar(40), expenseCode || null)
    .input('Department', sql.NVarChar(150), department || null)
    .input('Location', sql.NVarChar(150), location || null)
    .input('CostCentre', sql.NVarChar(80), compact(input.costCentre) || existing.costCentre || null)
    .input('ProjectCode', sql.NVarChar(80), projectCode || null)
    .input('Priority', sql.NVarChar(40), compact(input.priority) || existing.priority || 'Normal')
    .input('RequiredDate', sql.Date, input.requiredDate ? new Date(input.requiredDate) : (existing.requiredDate ? new Date(existing.requiredDate) : null))
    .input('SubmittedAt', sql.DateTime2, resubmit ? new Date() : (existing.submittedAt ? new Date(existing.submittedAt) : null))
    .input('CurrentStage', sql.NVarChar(80), stageInfo.stage)
    .input('Status', sql.NVarChar(40), stageInfo.status)
    .input('InvoiceNumber', sql.NVarChar(120), compact(input.invoiceNumber) || existing.invoiceNumber || null)
    .input('InvoiceDate', sql.Date, input.invoiceDate ? new Date(input.invoiceDate) : (existing.invoiceDate ? new Date(existing.invoiceDate) : null))
    .input('DueDate', sql.Date, input.dueDate ? new Date(input.dueDate) : (existing.dueDate ? new Date(existing.dueDate) : null))
    .input('PurchaseOrderNo', sql.NVarChar(120), isVendorPaymentType(existing.paymentType) ? (purchaseOrderNo || null) : (existing.purchaseOrderNo || null))
    .input('DeliveryNoteNo', sql.NVarChar(120), isVendorPaymentType(existing.paymentType) ? (deliveryNoteNo || null) : (existing.deliveryNoteNo || null))
    .input('GrnNo', sql.NVarChar(120), isVendorPaymentType(existing.paymentType) ? (grnNo || null) : (existing.grnNo || null))
    .input('ContractNo', sql.NVarChar(120), compact(input.contractNo) || existing.contractNo || null)
    .input('PayloadJson', sql.NVarChar(sql.MAX), JSON.stringify(payload))
    .input('AttachmentsJson', sql.NVarChar(sql.MAX), JSON.stringify(attachments))
    .query(`
UPDATE [finance].[PaymentRequests]
SET [RequestCategory] = @RequestCategory,
    [Title] = @Title,
    [Purpose] = @Purpose,
    [BusinessJustification] = @BusinessJustification,
    [BeneficiaryCode] = @BeneficiaryCode,
    [BeneficiaryName] = @BeneficiaryName,
    [BeneficiaryBankSummary] = @BeneficiaryBankSummary,
    [Description] = @Description,
    [GrossAmount] = @GrossAmount,
    [VatAmount] = @VatAmount,
    [WhtAmount] = @WhtAmount,
    [RetentionAmount] = @RetentionAmount,
    [NetAmount] = @NetAmount,
    [CurrencyCode] = @CurrencyCode,
    [CompanyCode] = @CompanyCode,
    [PaymentSiteCode] = @PaymentSiteCode,
    [PaymentSiteName] = @PaymentSiteName,
    [ExpenseCode] = @ExpenseCode,
    [Department] = @Department,
    [Location] = @Location,
    [CostCentre] = @CostCentre,
    [ProjectCode] = @ProjectCode,
    [Priority] = @Priority,
    [RequiredDate] = @RequiredDate,
    [SubmittedAt] = COALESCE(@SubmittedAt, [SubmittedAt]),
    [CurrentStage] = @CurrentStage,
    [Status] = @Status,
    [InvoiceNumber] = @InvoiceNumber,
    [InvoiceDate] = @InvoiceDate,
    [DueDate] = @DueDate,
    [PurchaseOrderNo] = @PurchaseOrderNo,
    [DeliveryNoteNo] = @DeliveryNoteNo,
    [GrnNo] = @GrnNo,
    [ContractNo] = @ContractNo,
    [PayloadJson] = @PayloadJson,
    [AttachmentsJson] = @AttachmentsJson,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);

  await logAction({
    requestId,
    actionType: resubmit ? (wasDraft ? 'Submitted' : 'Resubmitted') : 'Updated',
    stage: stageInfo.stage,
    actorName: input.actor,
    actorCode,
    comment: resubmit
      ? (wasDraft
        ? 'Draft payment request submitted for approval.'
        : wasPending
          ? 'Payment request updated before approval and re-queued from the first stage.'
          : 'Payment request corrected and resent for approval.')
      : (wasDraft
        ? 'Draft payment request updated.'
        : 'Returned payment request updated.'),
  });

  if (resubmit && stageInfo.stage && stageInfo.stage !== 'Draft' && stageInfo.stage !== 'Returned for Correction') {
    await assignCurrentApprover({
      requestId,
      stage: stageInfo.stage,
      requesterCode: compact(input.requesterCode) || existing.requesterCode || beneficiaryCode,
      projectCode,
      department: compact(input.department) || existing.department,
      costCentre: compact(input.costCentre) || existing.costCentre,
      supervisorName: compact(input.supervisorName) || existing.supervisorName,
      paymentType: existing.paymentType,
    });
  } else if (!resubmit) {
    await pool.request()
      .input('RequestId', sql.NVarChar(60), requestId)
      .query(`
UPDATE [finance].[PaymentRequests]
SET [CurrentApproverCode] = NULL,
    [CurrentApproverName] = NULL,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
  }

  const workspace = await buildPaymentRequestsWorkspace();
  const request = workspace.rows.find((row) => row.requestId === requestId)
    || (await getPaymentRequestById(requestId));

  if (resubmit && request) {
    await notifyPaymentApprovalRequired({
      request,
      stage: request.currentStage || stageInfo.stage,
      actorName: input.actor,
      baseUrl: resolveWorkflowLinkOrigin(),
    }).catch((error) => console.error('[payment-requests] resubmit notification failed', error));
  }

  refreshProjectPaymentCosts();
  return {
    request,
    workspace,
    message: resubmit
      ? (wasDraft
        ? 'Payment request submitted for approval.'
        : wasPending
          ? 'Payment request updated and re-queued for approval.'
          : 'Payment request updated and resent for approval.')
      : (wasDraft ? 'Draft payment request saved.' : 'Returned payment request saved.'),
  };
};

/** Requester cancels a draft or not-yet-approved pending payment request. */
export const cancelOwnPaymentRequest = async (input: {
  requestId: string;
  actor: string;
  actorCode?: string;
  reason?: string;
}) => {
  const requestId = compact(input.requestId);
  if (!requestId) throw new Error('requestId is required.');

  const existing = await getPaymentRequestById(requestId);
  if (!existing) throw new Error('Payment request not found.');

  const actorCode = compact(input.actorCode);
  const isOwner = actorCode
    && (
      actorCode.toLowerCase() === compact(existing.requesterCode).toLowerCase()
      || (
        existing.paymentType === 'Cash Advance Payment'
        && actorCode.toLowerCase() === compact(existing.beneficiaryCode).toLowerCase()
      )
    );
  if (!isOwner) {
    throw new Error('Only the requester can cancel this payment request.');
  }

  const wasDraft = /^draft$/i.test(existing.status);
  const wasPending = /pending|submitted|finance review/i.test(existing.status);
  if (!wasDraft && !wasPending) {
    throw new Error('Only draft or not-yet-approved payment requests can be cancelled.');
  }
  if (wasPending) {
    const hasApproval = await paymentRequestHasApprovalAction(requestId);
    if (hasApproval) {
      throw new Error('This payment request can no longer be cancelled because an approver has already acted.');
    }
  }

  const pool = await ensureFinanceDb();
  if (!pool) throw new Error('Finance database is unavailable.');

  const reason = compact(input.reason) || 'Cancelled by requester before approval.';

  await pool.request()
    .input('RequestId', sql.NVarChar(60), requestId)
    .input('Status', sql.NVarChar(40), 'Cancelled')
    .input('CurrentStage', sql.NVarChar(80), 'Cancelled by Requester')
    .query(`
UPDATE [finance].[PaymentRequests]
SET [Status] = @Status,
    [CurrentStage] = @CurrentStage,
    [CurrentApproverCode] = NULL,
    [CurrentApproverName] = NULL,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);

  await logAction({
    requestId,
    actionType: 'Cancelled',
    stage: 'Cancelled by Requester',
    actorName: input.actor,
    actorCode,
    comment: 'Payment request cancelled by requester before approval began.',
    reason,
  });

  const request = await getPaymentRequestById(requestId);
  const workspace = await buildPaymentRequestsWorkspace();

  // Notify the assigned approver (if any) that the item left their inbox.
  const approverCode = compact(existing.currentApproverCode);
  if (approverCode && wasPending) {
    try {
      const { createEnterpriseNotification } = await import('@/lib/enterprise-notifications-store');
      const session = {
        sub: 'system-finance-workflow',
        username: 'system-finance-workflow',
        fullName: input.actor || 'Finance Workflow',
        roles: ['System'],
        permissions: ['*'],
        status: 'Active' as const,
        firstLoginRequired: false,
        passwordResetRequired: false,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      };
      await createEnterpriseNotification(session, {
        kind: 'Approval',
        module: 'Finance Approvals',
        title: 'Payment request cancelled',
        body: `${existing.requestNumber} was cancelled by the requester before approval. It is no longer in your inbox.`,
        severity: 'info',
        recipientEmployeeCode: approverCode,
        href: `/finance/approvals/request/${requestId}`,
        channels: ['In-App'],
        metadata: { requestId, event: 'cancelled' },
        actor: input.actor,
      });
    } catch (error) {
      console.error('[payment-requests] cancel approver notify failed', error);
    }
  }

  refreshProjectPaymentCosts();
  return {
    request,
    workspace,
    message: `${existing.requestNumber} cancelled.`,
  };
};

export type TreasuryWorkspace = {
  generatedAt: string;
  source: string;
  summary: {
    readyToPay: number;
    readyValue: number;
    paidToday: number;
    paidTodayValue: number;
    awaitingRetirement: number;
    retirementToVerify: number;
    history: number;
  };
  readyToPay: PaymentRequestRow[];
  paidToday: PaymentRequestRow[];
  awaitingRetirement: PaymentRequestRow[];
  retirementToVerify: PaymentRequestRow[];
  history: PaymentRequestRow[];
};

export type FinancePostingWorkspace = {
  generatedAt: string;
  source: string;
  summary: {
    readyToPost: number;
    readyValue: number;
    posted: number;
    notReady: number;
    failed: number;
    withDocuments: number;
  };
  rows: PaymentRequestRow[];
  readyToPost: PaymentRequestRow[];
  posted: PaymentRequestRow[];
  notReady: PaymentRequestRow[];
};

const isSameDay = (iso: string | null | undefined, now = new Date()) => {
  if (!iso) return false;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  return date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
};

export const buildTreasuryWorkspace = async (): Promise<TreasuryWorkspace> => {
  const rows = await listRows();
  const sum = (list: PaymentRequestRow[]) => list.reduce((total, row) => total + Number(row.netAmount || 0), 0);
  const readyToPay = rows.filter((row) => /^(ready for treasury|approved|partially paid)$/i.test(row.status) && !row.paidAt);
  const readyValue = readyToPay.reduce((total, row) => total + paymentBalance(Number(row.netAmount || 0), row.treasury), 0);
  const paidToday = rows.filter((row) => Boolean(row.paidAt) && isSameDay(row.paidAt));
  const awaitingRetirement = rows.filter((row) => /^awaiting retirement$/i.test(row.status));
  const retirementToVerify = rows.filter((row) =>
    /retirement submitted|treasury verification|finance verification/i.test(row.status));
  const history = rows.filter((row) =>
    /^(paid|completed|retired|closed|cancelled)$/i.test(row.status)
    || (Boolean(row.paidAt) && !isSameDay(row.paidAt)));

  return {
    generatedAt: nowIso(),
    source: 'DLE Enterprise · finance.PaymentRequests · Treasury',
    summary: {
      readyToPay: readyToPay.length,
      readyValue,
      paidToday: paidToday.length,
      paidTodayValue: sum(paidToday),
      awaitingRetirement: awaitingRetirement.length,
      retirementToVerify: retirementToVerify.length,
      history: history.length,
    },
    readyToPay,
    paidToday,
    awaitingRetirement,
    retirementToVerify,
    history: history.slice(0, 200),
  };
};

export const buildFinancePostingWorkspace = async (): Promise<FinancePostingWorkspace> => {
  // Worklist only: payments due for books acknowledgement. Marked Posted items leave this desk.
  const candidates = (await listRows()).filter((row) => {
    if (row.postingStatus === 'Posted') return false;
    if (row.postedAt) return false;
    return /^(approved|ready for treasury|paid|awaiting retirement|retirement submitted|treasury verification|retired|completed|closed)$/i.test(row.status)
      || row.postingStatus === 'ReadyToPost'
      || row.postingStatus === 'PostingFailed';
  });

  const derivePosting = (row: PaymentRequestRow): PaymentPostingStatus => {
    if (row.postingStatus === 'Posted') return 'Posted';
    if (row.postingStatus === 'ReadyToPost' || row.postingStatus === 'PostingFailed') return row.postingStatus;
    if (/^(paid|completed|retired|closed)$/i.test(row.status)) return 'ReadyToPost';
    return row.postingStatus || 'NotReady';
  };

  const enriched = candidates
    .map((row) => ({ ...row, postingStatus: derivePosting(row) }))
    .filter((row) => row.postingStatus !== 'Posted');

  const sum = (list: PaymentRequestRow[]) => list.reduce((total, row) => total + Number(row.netAmount || 0), 0);
  const readyToPost = enriched.filter((row) => row.postingStatus === 'ReadyToPost');
  const notReady = enriched.filter((row) => row.postingStatus === 'NotReady' || row.postingStatus === 'PostingFailed');
  const failed = enriched.filter((row) => row.postingStatus === 'PostingFailed');

  return {
    generatedAt: nowIso(),
    source: 'DLE Enterprise · finance.PaymentRequests · Finance Posting',
    summary: {
      readyToPost: readyToPost.length,
      readyValue: sum(readyToPost),
      posted: 0,
      notReady: notReady.length,
      failed: failed.length,
      withDocuments: enriched.filter((row) => (row.attachments?.length || 0) > 0).length,
    },
    rows: enriched,
    readyToPost,
    posted: [],
    notReady,
  };
};

export const transitionPaymentRequest = async (input: {
  requestId: string;
  action: 'approve' | 'reject' | 'return' | 'clarify' | 'delegate' | 'escalate' | 'mark-ready-treasury' | 'mark-paid' | 'do-not-pay' | 'submit-retirement' | 'acknowledge-retirement' | 'return-retirement' | 'mark-posted' | 'ready-to-post';
  actor: string;
  actorCode?: string;
  comment?: string;
  reason?: string;
  paymentReference?: string;
  sageReference?: string;
  baseUrl?: string | null;
  delegateToCode?: string;
  delegateToName?: string;
  delegateEndsAt?: string | null;
  /** Treasury disbursement proof (PDF/image) required for mark-paid. */
  paymentEvidenceUpload?: {
    fileName: string;
    mimeType?: string;
    contentBase64: string;
  } | null;
  /** full pays the remaining balance. partial records one transfer and leaves the balance with Treasury. */
  settlement?: 'full' | 'partial' | string | null;
  paymentAmount?: number | null;
  /** Cash advance retirement receipts (one or more). */
  retirementEvidenceUploads?: Array<{
    fileName: string;
    mimeType?: string;
    contentBase64: string;
  }> | null;
  /** Finance Manager may correct the request title when approving. */
  expenseCode?: string | null;
  title?: string | null;
  description?: string | null;
}) => {
  const pool = await ensureFinanceDb();
  if (!pool) throw new Error('Finance database is unavailable.');

  const existingRaw = (await listRows()).find((row) => row.requestId === input.requestId)
    || await getPaymentRequestById(input.requestId);
  if (!existingRaw) throw new Error('Payment request not found.');
  const existing = await repairMisroutedHrManager(
    await repairMissingCostCentreGm(
      await repairMisroutedDepartmentHatReportingManager(
        await repairMisroutedProjectPathWithoutProject(
          await repairMissingProjectLineManager(await repairPrematureTreasuryHandoff(existingRaw)),
        ),
      ),
    ),
  );
  if (['approve', 'reject', 'return', 'clarify', 'delegate', 'escalate'].includes(input.action)) {
    const actorCode = compact(input.actorCode).toLowerCase();
    const assigned = compact(existing.currentApproverCode).toLowerCase();
    if (actorCode && assigned && actorCode !== assigned) {
      throw new Error('This request was routed to the requester\'s line manager first. Only the assigned approver can action it.');
    }
  }

  if (input.action === 'approve' && isCostCentreManagerStage(existing.currentStage)) {
    const satisfied = await repairDuplicateCostCentreApproval(existing);
    if (compact(satisfied.currentStage).toLowerCase() !== compact(existing.currentStage).toLowerCase()) {
      return { request: satisfied };
    }
  }

  const requiresReason = ['reject', 'return', 'delegate', 'escalate', 'clarify', 'return-retirement', 'do-not-pay'].includes(input.action);
  if (requiresReason && !compact(input.reason || input.comment)) {
    throw new Error('A reason is required for this action.');
  }

  let nextStatus = existing.status;
  let nextStage = existing.currentStage;
  let paidAt: Date | null = null;
  let paymentReference = existing.paymentReference || null;
  let sageReference = existing.sageReference || null;
  let postingStatus: PaymentPostingStatus | null = null;
  let postedAt: Date | null = null;
  let postedBy: string | null = null;
  let treasuryJson: Record<string, unknown> | null = existing.treasury;
  let retirementJson: Record<string, unknown> | null = existing.retirement;
  let postingJson: Record<string, unknown> | null = existing.posting;
  let attachmentsJson: PaymentRequestAttachment[] | null = null;
  let notifyEvent: 'approved' | 'rejected' | 'returned' | 'cancelled' | 'stage-advanced' | 'paid' | 'partial-paid' | 'posted' | 'retirement-submitted' | 'retirement-acknowledged' | null = null;
  let actionComment = compact(input.comment);
  let loggedAction: string = input.action;
  let completedStage = existing.currentStage;
  let advancedTo: string | undefined;
  const skippedDuplicateStages: string[] = [];
  let assignedApprover: Awaited<ReturnType<typeof assignCurrentApprover>> | null = null;

  switch (input.action) {
    case 'approve': {
      if (/finance\s*manager/i.test(compact(existing.currentStage))) {
        const nextExpenseCode = compact(input.expenseCode).toUpperCase();
        const nextTitle = compact(input.title);
        const nextDescription = compact(input.description);
        if (nextExpenseCode || nextTitle) {
          if (!nextExpenseCode) {
            throw new Error('Select a request title before approving.');
          }
          const titleChanged = nextExpenseCode !== compact(existing.expenseCode).toUpperCase()
            || nextTitle !== compact(existing.title)
            || (nextDescription || nextTitle) !== compact(existing.description);
          if (titleChanged) {
            const correctedTitle = nextTitle || nextExpenseCode;
            const correctedDescription = nextDescription || correctedTitle;
            await pool.request()
              .input('RequestId', sql.NVarChar(60), input.requestId)
              .input('Title', sql.NVarChar(250), correctedTitle)
              .input('Purpose', sql.NVarChar(sql.MAX), nextExpenseCode)
              .input('Description', sql.NVarChar(sql.MAX), correctedDescription)
              .input('ExpenseCode', sql.NVarChar(40), nextExpenseCode)
              .query(`
UPDATE [finance].[PaymentRequests]
SET [Title] = @Title,
    [Purpose] = @Purpose,
    [Description] = @Description,
    [ExpenseCode] = @ExpenseCode,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
            await logAction({
              requestId: input.requestId,
              actionType: 'title-corrected',
              stage: existing.currentStage,
              actorName: input.actor,
              actorCode: input.actorCode,
              comment: `Request title corrected from "${existing.title || existing.expenseCode || '—'}" to "${correctedTitle}".`,
              reason: 'Finance Manager title confirmation',
            });
            existing.title = correctedTitle;
            existing.purpose = nextExpenseCode;
            existing.description = correctedDescription;
            existing.expenseCode = nextExpenseCode;
          }
        }
      }
      let stages = await ensureApprovalStages(existing);
      const stageKey = (stage: string) => compact(stage).toLowerCase();
      let currentIdx = stages.findIndex((stage) => stageKey(stage) === stageKey(existing.currentStage));
      // Stage label drift (e.g. "Line Manager" vs "Reporting Manager") — treat as first pending stage.
      if (currentIdx < 0 && stages.length && !isCostCentreManagerStage(existing.currentStage)) {
        currentIdx = 0;
      }
      let anchor: Awaited<ReturnType<typeof resolvePaymentStageApprover>> | null = null;
      try {
        anchor = await resolveRowStagePrincipal(existing, existing.currentStage);
      } catch (error) {
        console.error('[payment-requests] same-approver skip lookup failed', error);
      }
      let nextIndex = currentIdx + 1;
      while (nextIndex < stages.length) {
        const candidate = stages[nextIndex];
        if (!anchor || (!anchor.code && !principalNameOf(anchor))) break;
        try {
          const nextPrincipal = await resolveRowStagePrincipal(existing, candidate);
          if (!samePaymentPrincipal(anchor, nextPrincipal)) break;
        } catch (error) {
          console.error('[payment-requests] same-approver skip lookup failed', candidate, error);
          break;
        }
        skippedDuplicateStages.push(candidate);
        nextIndex += 1;
      }
      if (nextIndex < stages.length) {
        nextStage = stages[nextIndex];
        nextStatus = 'Pending Approval';
        notifyEvent = 'stage-advanced';
        advancedTo = nextStage;
      } else if (existing.paidAt && existing.paymentType === 'Cash Advance Payment') {
        // Already disbursed — never send back to Ready for Treasury after a late chain repair.
        if (existing.retirement?.submittedAt || existing.retirement?.evidenceCount) {
          nextStatus = 'Retirement Submitted';
          nextStage = 'Treasury Verification';
          notifyEvent = 'retirement-submitted';
          actionComment = compact(input.comment)
            || 'Approval completed after disbursement; request restored to retirement verification.';
        } else {
          nextStatus = 'Awaiting Retirement';
          nextStage = 'Awaiting Retirement';
          notifyEvent = 'paid';
          actionComment = compact(input.comment)
            || 'Approval completed after disbursement; request restored to awaiting retirement.';
        }
      } else if (/pending|submitted|finance review|approved/i.test(existing.status) || stages.length > 0) {
        // Final approval hands off directly to Treasury queue.
        nextStatus = 'Ready for Treasury';
        nextStage = 'Treasury';
        notifyEvent = 'approved';
      }
      break;
    }
    case 'reject':
      nextStatus = 'Rejected';
      nextStage = 'Rejected';
      notifyEvent = 'rejected';
      break;
    case 'return':
      nextStatus = 'Returned';
      nextStage = 'Returned for Correction';
      notifyEvent = 'returned';
      break;
    case 'mark-ready-treasury':
      nextStatus = 'Ready for Treasury';
      nextStage = 'Treasury';
      break;
    case 'do-not-pay': {
      if (!isUnpaidTreasuryPayable(existing)) {
        throw new Error('Only unpaid Approved / Ready for Treasury payments can be closed without paying.');
      }
      if (paymentAmountPaid(existing.treasury) > 0) {
        throw new Error('This request already has a partial payment. Record the remaining balance instead of closing it without paying.');
      }
      const reason = compact(input.reason || input.comment);
      if (reason.length < 10) {
        throw new Error('Provide a reason of at least 10 characters. This request will not be paid and will stay on the audit trail.');
      }
      nextStatus = 'Cancelled';
      nextStage = 'Do not pay';
      treasuryJson = {
        ...(existing.treasury || {}),
        doNotPayAt: nowIso(),
        doNotPayBy: input.actor,
        doNotPayByCode: input.actorCode || null,
        doNotPayReason: reason,
      };
      notifyEvent = 'cancelled';
      break;
    }
    case 'mark-paid': {
      if (!isUnpaidTreasuryPayable(existing)) {
        throw new Error('Only Approved / Ready for Treasury payments with a balance can be paid.');
      }
      const evidenceUpload = input.paymentEvidenceUpload;
      if (!evidenceUpload?.contentBase64) {
        throw new Error('Upload payment evidence (bank receipt / transfer proof) to mark as paid.');
      }
      const prepared = normalizePaymentAttachmentUpload({
        ...evidenceUpload,
        uploadedBy: input.actor,
        kind: 'payment-evidence',
      });
      await savePaymentAttachmentFile(input.requestId, prepared.meta.fileName, prepared.bytes);
      attachmentsJson = [...(existing.attachments || []), prepared.meta];
      const reference = compact(input.paymentReference)
        || `Evidence: ${prepared.meta.originalName}`.slice(0, 120);
      const payable = roundPaymentMoney(existing.netAmount);
      const paidSoFar = paymentAmountPaid(existing.treasury);
      const remaining = paymentBalance(existing.netAmount, existing.treasury);
      if (payable <= 0) throw new Error('This request has no amount to pay.');
      if (remaining <= 0) throw new Error('This request is already fully paid.');
      const settlement = compact(input.settlement).toLowerCase() === 'partial' ? 'partial' : 'full';
      if (settlement === 'partial' && (input.paymentAmount == null || !Number.isFinite(Number(input.paymentAmount)))) {
        throw new Error('Enter the partial payment amount.');
      }
      const requested = settlement === 'full'
        ? remaining
        : roundPaymentMoney(Number(input.paymentAmount));
      if (!Number.isFinite(requested) || requested <= 0) {
        throw new Error('Enter a payment amount greater than zero.');
      }
      if (requested - remaining > 0.009) {
        throw new Error(`Amount cannot exceed the balance of ${remaining.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${existing.currencyCode || 'NGN'}.`);
      }
      const completes = settlement === 'full' || requested >= remaining - 0.009;
      const amount = completes ? remaining : requested;
      const balanceAfter = roundPaymentMoney(remaining - amount);
      const disbursement = {
        id: `pay-${Date.now()}`,
        amount,
        currencyCode: existing.currencyCode || 'NGN',
        paidAt: new Date().toISOString(),
        paidBy: input.actor,
        paidByCode: input.actorCode || '',
        note: compact(input.comment),
        reference,
        evidenceFileName: prepared.meta.fileName,
        evidenceOriginalName: prepared.meta.originalName,
        evidenceId: prepared.meta.id,
        kind: completes ? 'final' : 'partial',
      };
      const amountPaid = roundPaymentMoney(paidSoFar + amount);
      treasuryJson = {
        ...(existing.treasury || {}),
        disbursements: [...readPaymentDisbursements(existing.treasury), disbursement],
        amountPaid,
        balance: balanceAfter,
        paidBy: input.actor,
        paidByCode: input.actorCode || null,
        paymentReference: reference,
        paymentEvidenceFileName: prepared.meta.fileName,
        paymentEvidenceOriginalName: prepared.meta.originalName,
        paymentEvidenceId: prepared.meta.id,
        channel: compact(input.comment) || 'Treasury disbursement',
      };
      paymentReference = reference;
      const moneyLabel = `${amount.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${existing.currencyCode || 'NGN'}`;
      if (completes) {
        const isAdvance = existing.paymentType === 'Cash Advance Payment';
        nextStatus = isAdvance ? 'Awaiting Retirement' : 'Paid';
        nextStage = isAdvance ? 'Awaiting Retirement' : 'Paid';
        paidAt = new Date();
        postingStatus = isAdvance ? 'NotReady' : 'ReadyToPost';
        treasuryJson.paidAt = paidAt.toISOString();
        actionComment = `Full payment ${moneyLabel}. ${compact(input.comment)}`.trim();
        notifyEvent = 'paid';
      } else {
        nextStatus = 'Partially Paid';
        nextStage = 'Treasury';
        actionComment = `Partial payment ${moneyLabel}. Balance ${balanceAfter.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${existing.currencyCode || 'NGN'}. ${compact(input.comment)}`.trim();
        loggedAction = 'partial-payment';
        notifyEvent = 'partial-paid';
      }
      break;
    }
    case 'submit-retirement': {
      if (existing.paymentType !== 'Cash Advance Payment') {
        throw new Error('Only cash advances require retirement.');
      }
      if (!/^awaiting retirement$/i.test(existing.status)) {
        throw new Error('This cash advance is not awaiting retirement.');
      }
      const note = compact(input.comment || input.reason);
      if (note.length < 10) {
        throw new Error('Provide a retirement note (at least 10 characters) describing how the advance was used.');
      }
      const uploads = input.retirementEvidenceUploads || [];
      if (!uploads.length) {
        throw new Error('Upload at least one retirement receipt / supporting document.');
      }
      // Supporting docs and treasury payment proof do not use the retirement quota.
      const existingRetirementCount = (existing.attachments || [])
        .filter((item) => (compact(item.kind) || 'supporting') === 'retirement-evidence')
        .length;
      if (existingRetirementCount + uploads.length > PAYMENT_ATTACHMENT_MAX_FILES) {
        const remaining = Math.max(0, PAYMENT_ATTACHMENT_MAX_FILES - existingRetirementCount);
        throw new Error(
          remaining
            ? `You can attach up to ${PAYMENT_ATTACHMENT_MAX_FILES} retirement receipts. ${existingRetirementCount} already on this request — add at most ${remaining} more.`
            : `This request already has ${PAYMENT_ATTACHMENT_MAX_FILES} retirement receipts. Ask Treasury to return it after clearing older receipts, or submit fewer files.`,
        );
      }
      const prepared = uploads.map((item) => normalizePaymentAttachmentUpload({
        ...item,
        uploadedBy: input.actor,
        kind: 'retirement-evidence',
      }));
      for (const item of prepared) {
        await savePaymentAttachmentFile(input.requestId, item.meta.fileName, item.bytes);
      }
      attachmentsJson = [...(existing.attachments || []), ...prepared.map((item) => item.meta)];
      nextStatus = 'Retirement Submitted';
      nextStage = 'Treasury Verification';
      retirementJson = {
        ...(existing.retirement || {}),
        submittedAt: nowIso(),
        submittedBy: input.actor,
        submittedByCode: input.actorCode || null,
        note,
        evidenceCount: prepared.length,
        evidenceFileNames: prepared.map((item) => item.meta.fileName),
      };
      notifyEvent = 'retirement-submitted';
      break;
    }
    case 'acknowledge-retirement': {
      if (!/retirement submitted|treasury verification|finance verification/i.test(existing.status)) {
        throw new Error('This payment is not awaiting retirement acknowledgement.');
      }
      nextStatus = 'Retired';
      nextStage = 'Retired';
      postingStatus = 'ReadyToPost';
      retirementJson = {
        ...(existing.retirement || {}),
        acknowledgedAt: nowIso(),
        acknowledgedBy: input.actor,
        acknowledgedByCode: input.actorCode || null,
        note: compact(input.comment || input.reason) || 'Retirement acknowledged by Treasury',
      };
      notifyEvent = 'retirement-acknowledged';
      break;
    }
    case 'return-retirement':
      nextStatus = 'Awaiting Retirement';
      nextStage = 'Returned for Retirement Fix';
      notifyEvent = 'returned';
      retirementJson = {
        ...(existing.retirement || {}),
        returnedAt: nowIso(),
        returnedBy: input.actor,
        returnReason: compact(input.reason || input.comment),
      };
      break;
    case 'ready-to-post':
      if (!existing.paidAt && !/^(paid|completed|retired|closed)$/i.test(existing.status)) {
        throw new Error('Payment must be paid or retired before it is ready to post.');
      }
      postingStatus = 'ReadyToPost';
      break;
    case 'mark-posted': {
      // Acknowledge-only: Finance marks the payment posted in their books; no Sage write from Connect.
      const voucher = compact(input.sageReference);
      sageReference = voucher || existing.sageReference || null;
      postingStatus = 'Posted';
      postedAt = new Date();
      postedBy = input.actor;
      postingJson = {
        ...(existing.posting || {}),
        postedAt: postedAt.toISOString(),
        postedBy: input.actor,
        sageReference: sageReference || null,
        notes: compact(input.comment || input.reason),
        acknowledgedInConnectOnly: true,
      };
      notifyEvent = 'posted';
      break;
    }
    case 'clarify':
      nextStatus = 'Returned';
      nextStage = 'Clarification Requested';
      notifyEvent = 'returned';
      break;
    case 'delegate': {
      const delegateToCode = compact(input.delegateToCode);
      const delegateToName = compact(input.delegateToName) || delegateToCode;
      if (!delegateToCode) {
        throw new Error('delegateToCode is required to reassign this approval.');
      }
      const principalCode = compact(existing.currentApproverCode) || compact(input.actorCode);
      const principalName = compact(existing.currentApproverName).replace(/\s*\(Delegated.*$/i, '') || compact(input.actor);
      if (principalCode) {
        const { upsertApprovalDelegation } = await import('@/lib/finance-intelligence/approval-delegation-service');
        const endsAt = input.delegateEndsAt
          ? input.delegateEndsAt
          : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
        await upsertApprovalDelegation({
          fromEmployeeCode: principalCode,
          fromEmployeeName: principalName,
          toEmployeeCode: delegateToCode,
          toEmployeeName: delegateToName,
          approverRole: existing.currentStage || 'All Stages',
          scope: existing.paymentType,
          startsAt: new Date().toISOString(),
          endsAt,
          reason: compact(input.reason || input.comment) || `Ad-hoc delegation for ${existing.requestNumber}`,
          actor: input.actor,
        });
      }
      nextStage = existing.currentStage;
      nextStatus = existing.status;
      await pool.request()
        .input('RequestId', sql.NVarChar(60), input.requestId)
        .input('ApproverCode', sql.NVarChar(60), delegateToCode)
        .input('ApproverName', sql.NVarChar(200), `${delegateToName} (Delegated from ${principalName || 'current approver'})`)
        .query(`
UPDATE [finance].[PaymentRequests]
SET [CurrentApproverCode] = @ApproverCode,
    [CurrentApproverName] = @ApproverName,
    [StageEnteredAt] = SYSUTCDATETIME(),
    [LastReminderAt] = NULL,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
      break;
    }
    case 'escalate':
      nextStage = 'Escalated';
      break;
    default:
      break;
  }

  const pendingStatuses = ['Pending Approval', 'Submitted', 'Finance Review'];
  const stageChanged = nextStage !== existing.currentStage || nextStatus !== existing.status;
  const enteringPending = pendingStatuses.some((status) => status.toLowerCase() === nextStatus.toLowerCase());

  await pool.request()
    .input('RequestId', sql.NVarChar(60), input.requestId)
    .input('Status', sql.NVarChar(40), nextStatus)
    .input('CurrentStage', sql.NVarChar(80), nextStage)
    .input('PaidAt', sql.DateTime2, paidAt)
    .input('PaymentReference', sql.NVarChar(120), paymentReference)
    .input('SageReference', sql.NVarChar(120), sageReference)
    .input('PostingStatus', sql.NVarChar(40), postingStatus)
    .input('PostedAt', sql.DateTime2, postedAt)
    .input('PostedBy', sql.NVarChar(120), postedBy)
    .input('TreasuryJson', sql.NVarChar(sql.MAX), treasuryJson ? JSON.stringify(treasuryJson) : null)
    .input('RetirementJson', sql.NVarChar(sql.MAX), retirementJson ? JSON.stringify(retirementJson) : null)
    .input('PostingJson', sql.NVarChar(sql.MAX), postingJson ? JSON.stringify(postingJson) : null)
    .input('AttachmentsJson', sql.NVarChar(sql.MAX), attachmentsJson ? JSON.stringify(attachmentsJson) : null)
    .input('ResetStageClock', sql.Bit, stageChanged && enteringPending ? 1 : 0)
    .input('ClearStageClock', sql.Bit, stageChanged && !enteringPending ? 1 : 0)
    .query(`
UPDATE [finance].[PaymentRequests]
SET [Status] = @Status,
    [CurrentStage] = @CurrentStage,
    [PaidAt] = COALESCE(@PaidAt, [PaidAt]),
    [PaymentReference] = COALESCE(@PaymentReference, [PaymentReference]),
    [SageReference] = COALESCE(@SageReference, [SageReference]),
    [PostingStatus] = COALESCE(@PostingStatus, [PostingStatus]),
    [PostedAt] = COALESCE(@PostedAt, [PostedAt]),
    [PostedBy] = COALESCE(@PostedBy, [PostedBy]),
    [TreasuryJson] = COALESCE(@TreasuryJson, [TreasuryJson]),
    [RetirementJson] = COALESCE(@RetirementJson, [RetirementJson]),
    [PostingJson] = COALESCE(@PostingJson, [PostingJson]),
    [AttachmentsJson] = COALESCE(@AttachmentsJson, [AttachmentsJson]),
    [StageEnteredAt] = CASE
      WHEN @ResetStageClock = 1 THEN SYSUTCDATETIME()
      WHEN @ClearStageClock = 1 THEN NULL
      ELSE [StageEnteredAt]
    END,
    [LastReminderAt] = CASE
      WHEN @ResetStageClock = 1 THEN NULL
      ELSE [LastReminderAt]
    END,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);

  if (notifyEvent === 'stage-advanced' && advancedTo) {
    assignedApprover = await assignCurrentApprover({
      requestId: input.requestId,
      stage: advancedTo,
      requesterCode: existing.requesterCode,
      projectCode: existing.projectCode,
      department: existing.department,
      costCentre: existing.costCentre,
      supervisorName: existing.supervisorName,
      paymentType: existing.paymentType,
    });
  } else if (notifyEvent === 'approved' || notifyEvent === 'rejected' || notifyEvent === 'returned' || notifyEvent === 'cancelled' || notifyEvent === 'paid' || notifyEvent === 'partial-paid' || notifyEvent === 'retirement-acknowledged') {
    await pool.request()
      .input('RequestId', sql.NVarChar(60), input.requestId)
      .query(`
UPDATE [finance].[PaymentRequests]
SET [CurrentApproverCode] = NULL,
    [CurrentApproverName] = NULL,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);
  }

  await logAction({
    requestId: input.requestId,
    actionType: loggedAction,
    stage: input.action === 'approve' ? completedStage : nextStage,
    actorName: input.actor,
    actorCode: input.actorCode,
    comment: actionComment || input.comment,
    reason: input.reason,
  });

  if (skippedDuplicateStages.length) {
    await logAction({
      requestId: input.requestId,
      actionType: 'repair-stages',
      stage: skippedDuplicateStages.join(', '),
      actorName: 'System',
      actorCode: 'system',
      comment: `Skipped ${skippedDuplicateStages.join(', ')} because ${input.actor} already approved this request as ${completedStage}.`,
    });
  }

  // Always reload the persisted row so notification uses the assigned Finance Manager code/name.
  const request = (await getPaymentRequestById(input.requestId)) || existing;
  if (assignedApprover) {
    request.currentApproverCode = assignedApprover.code || request.currentApproverCode;
    request.currentApproverName = assignedApprover.name || request.currentApproverName;
    request.currentStage = advancedTo || request.currentStage;
    request.status = nextStatus;
  }

  if (notifyEvent && request) {
    void notifyPaymentDecision({
      request,
      event: notifyEvent,
      actorName: input.actor,
      stage: completedStage,
      nextStage: advancedTo,
      reason: notifyEvent === 'partial-paid'
        ? (actionComment || input.reason || input.comment)
        : (input.reason || input.comment || (notifyEvent === 'paid'
          ? (existing.paymentType === 'Cash Advance Payment'
            ? `Payment evidence uploaded (${paymentReference}). Please submit retirement with receipts.`
            : `Payment evidence uploaded (${paymentReference}).`)
          : undefined)),
      baseUrl: resolveWorkflowLinkOrigin(input.baseUrl),
    }).catch((error) => console.error('[payment-requests] transition notification failed', error));
  }

  refreshProjectPaymentCosts();
  await attachProjectCostAnalysis(request);
  return { request };
};
