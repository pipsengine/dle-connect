'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  Clock3,
  CreditCard,
  Download,
  FileText,
  Filter,
  Inbox,
  MessageSquare,
  Paperclip,
  Plus,
  RefreshCcw,
  RotateCcw,
  Search,
  Settings2,
  Send,
  Trash2,
  Upload,
  Wallet,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  ActionToolbar,
  DesktopOnlyTable,
  FilterToolbar,
  MobileCardList,
  PageFrame,
  ScrollTable,
} from '@/components/ui/responsive';
import {
  FINANCE_PAGE_SIZE,
  FinanceListPagination,
  matchesPaymentSearch,
  paginateRows,
} from './finance-list-controls';
import type {
  CashAdvanceEligibility,
  PaymentRequestAttachment,
  PaymentRequestRow,
  PaymentRequestType,
  PaymentRequestsWorkspace,
} from '@/lib/finance-intelligence/payment-requests-service';
import {
  EXPENSE_NATURE_OPTIONS,
  isExpenseNoPoPayment,
  supplierInvoiceCategoryLabel,
  type SupplierInvoiceCategory,
} from '@/lib/finance-intelligence/payment-invoice-category';
import type { PaymentRequestLookups, PaymentSupplierOption } from '@/lib/finance-intelligence/payment-request-lookups';
import {
  CORPORATE_PROJECT_LABEL,
  formatPaymentProjectLabel,
  paymentProjectSelectOptions,
  preferredPaymentDepartment,
} from '@/lib/finance-intelligence/payment-request-departments';
import {
  preferredPaymentDepartmentForHats,
  previewPaymentReportingManager,
} from '@/lib/finance-intelligence/payment-department-hats';
import { downloadExcelWorkbook } from '@/lib/excel-export';
import PaymentRequestCommentsThread from './PaymentRequestCommentsThread';
import {
  PaymentColumnHeader,
  comparePaymentColumn,
  isDateColumn,
  isHeaderFilterActive,
  isNumericColumn,
  matchesHeaderFilters,
  uniqueColumnValues,
  PAYMENT_COLUMN_LABELS,
  type HeaderFilters,
  type PaymentColumnKey,
  type SortDir,
} from './payment-requests-column-header';
import {
  armPaymentListRestore,
  consumePaymentListRestore,
  defaultPaymentListTab,
  emptyPaymentListView,
  listReturnPath,
  loadPaymentListView,
  parsePaymentListView,
  paymentListQueryHasView,
  paymentRequestHref,
  savePaymentListView,
  serializePaymentListView,
  type PaymentListViewState,
} from '@/lib/finance-intelligence/payment-list-return';

type Props = {
  initialWorkspace: PaymentRequestsWorkspace;
  /** Hide finance-ops shortcuts for employee self-service users. */
  selfServiceMode?: boolean;
  /**
   * inbox — pending approvals only (My Approval Inbox)
   * approved — approved / post-approval lifecycle (Payment Requests)
   * mine — requester-owned items (My Requests)
   * default — full list (legacy type deep-links)
   */
  listMode?: 'default' | 'inbox' | 'mine' | 'approved' | 'team';
  /** Prefill Payment Type filter (from ?type= or legacy redirects). */
  initialPaymentType?: 'All' | PaymentRequestType;
  /** Current list query, including filters used to return from a payment. */
  initialListQuery?: Record<string, string | string[] | undefined>;
};

type ComposerForm = {
  employeeCode: string;
  employeeName: string;
  department: string;
  location: string;
  projectCode: string;
  costCentre: string;
  paymentSiteCode: string;
  expenseCode: string;
  title: string;
  requestDetail: string;
  businessJustification: string;
  beneficiaryName: string;
  beneficiaryCode: string;
  amount: string;
  currencyCode: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  vatAmount: string;
  whtAmount: string;
  purchaseOrderNo: string;
  deliveryNoteNo: string;
  invoiceCategory: SupplierInvoiceCategory;
  expenseNature: string;
  submit: boolean;
};

type SignedInRequester = {
  name: string;
  employeeCode: string;
  department: string;
  jobTitle: string;
};

const emptyForm = (): ComposerForm => ({
  employeeCode: '',
  employeeName: '',
  department: '',
  location: '',
  projectCode: '',
  costCentre: '',
  paymentSiteCode: '',
  expenseCode: '',
  title: '',
  requestDetail: '',
  businessJustification: '',
  beneficiaryName: '',
  beneficiaryCode: '',
  amount: '',
  currencyCode: 'NGN',
  invoiceNumber: '',
  invoiceDate: '',
  dueDate: '',
  vatAmount: '',
  whtAmount: '',
  purchaseOrderNo: '',
  deliveryNoteNo: '',
  invoiceCategory: 'po-backed',
  expenseNature: '',
  submit: true,
});

type SearchableOption = {
  value: string;
  label: string;
};

function SearchableSelect({
  label,
  required,
  value,
  options,
  placeholder,
  onChange,
  disabled,
}: {
  label: string;
  required?: boolean;
  value: string;
  options: SearchableOption[];
  placeholder: string;
  onChange: (value: string, option?: SearchableOption) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = options.find((option) => option.value === value) || null;

  useEffect(() => {
    if (!open) setQuery(selected?.label || '');
  }, [open, selected?.label, value]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || (selected && query === selected.label)) return options;
    return options.filter((option) =>
      option.label.toLowerCase().includes(q)
      || option.value.toLowerCase().includes(q));
  }, [options, query, selected]);

  return (
    <label className="relative block text-sm">
      <span className="mb-1 block font-medium text-slate-700">
        {label}{required ? ' *' : ''}
      </span>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
        <input
          value={open ? query : (selected?.label || '')}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            if (!e.target.value) onChange('');
          }}
          onFocus={() => {
            setOpen(true);
            setQuery('');
          }}
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
          className="w-full rounded-xl border border-slate-200 py-2.5 pl-9 pr-9 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE] disabled:bg-slate-50"
          autoComplete="off"
          inputMode="search"
        />
        <ChevronDown className={`pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 transition ${open ? 'rotate-180' : ''}`} />
      </div>
      {open ? (
        <div className="absolute z-30 mt-1 max-h-52 w-full overflow-auto rounded-xl border border-slate-200 bg-white shadow-lg">
          {filtered.length ? filtered.map((option) => (
            <button
              key={option.value || '__corporate__'}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange(option.value, option);
                setQuery(option.label);
                setOpen(false);
              }}
              className={`block w-full px-3 py-2.5 text-left text-sm hover:bg-slate-50 ${
                option.value === value ? 'bg-[#F0F9FF] font-semibold text-[#008FD5]' : 'text-slate-700'
              }`}
            >
              {option.label}
            </button>
          )) : (
            <p className="px-3 py-3 text-xs text-slate-500">No matches. Try another search.</p>
          )}
        </div>
      ) : null}
    </label>
  );
}

function SupplierSearchFields({
  codeLabel,
  nameLabel,
  namePlaceholder,
  code,
  name,
  suppliers,
  onSelect,
  onNameChange,
}: {
  codeLabel: string;
  nameLabel: string;
  namePlaceholder: string;
  code: string;
  name: string;
  suppliers: PaymentSupplierOption[];
  onSelect: (supplier: PaymentSupplierOption) => void;
  onNameChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const query = name.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!query) return suppliers.slice(0, 12);
    return suppliers
      .filter((row) =>
        row.name.toLowerCase().includes(query)
        || row.code.toLowerCase().includes(query)
        || row.sageCode.toLowerCase().includes(query)
        || row.supplierId.toLowerCase().includes(query))
      .slice(0, 12);
  }, [suppliers, query]);

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block text-sm">
        <span className="mb-1 block font-medium text-slate-700">{codeLabel}</span>
        <input
          value={code}
          readOnly
          placeholder="Filled from supplier"
          className="w-full cursor-default rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-600"
        />
      </label>
      <label className="relative block text-sm">
        <span className="mb-1 block font-medium text-slate-700">{nameLabel}</span>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            value={name}
            onChange={(e) => {
              onNameChange(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => window.setTimeout(() => setOpen(false), 150)}
            placeholder={namePlaceholder}
            className="w-full rounded-xl border border-slate-200 py-2.5 pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]"
            autoComplete="off"
            inputMode="search"
          />
        </div>
        {open ? (
          <div className="absolute z-30 mt-1 max-h-52 w-full overflow-auto rounded-xl border border-slate-200 bg-white shadow-lg">
            {filtered.length ? filtered.map((supplier) => (
              <button
                key={supplier.supplierId || supplier.code}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onSelect(supplier);
                  setOpen(false);
                }}
                className="block w-full px-3 py-2.5 text-left hover:bg-slate-50"
              >
                <span className="block text-sm font-semibold text-slate-900">{supplier.name}</span>
                <span className="block text-xs text-slate-500">
                  {[supplier.code, supplier.sageCode && supplier.sageCode !== supplier.code ? `Sage ${supplier.sageCode}` : '']
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </button>
            )) : (
              <p className="px-3 py-3 text-xs text-slate-500">
                {suppliers.length ? 'No suppliers match that search.' : 'No suppliers are loaded from the register yet.'}
              </p>
            )}
          </div>
        ) : null}
      </label>
    </div>
  );
}

function PaymentProjectField({
  projectCode,
  projects,
  onChange,
}: {
  projectCode: string;
  projects?: Array<{ code: string; name: string; label: string; projectManager: string }>;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <SearchableSelect
        label="Project"
        value={projectCode}
        placeholder={CORPORATE_PROJECT_LABEL}
        options={paymentProjectSelectOptions(projects)}
        onChange={onChange}
      />
      <ProjectManagerConfirmation projectCode={projectCode} projects={projects} />
    </div>
  );
}

function ProjectManagerConfirmation({
  projectCode,
  projects,
}: {
  projectCode: string;
  projects?: Array<{ code: string; name: string; label: string; projectManager: string }>;
}) {
  if (!projectCode) {
    return (
      <p className="mt-1.5 text-xs text-slate-500">
        {CORPORATE_PROJECT_LABEL} is the default for Cash Advance, Supplier Invoice, and Expense. Project Manager is only added when a project is selected.
      </p>
    );
  }
  const selected = (projects || []).find((item) => item.code === projectCode);
  const manager = String(selected?.projectManager || '').trim();
  if (manager && !/^unassigned$/i.test(manager)) {
    return (
      <p className="mt-1.5 text-xs text-slate-600">
        Project Manager: <span className="font-semibold text-slate-900">{manager}</span>
      </p>
    );
  }
  return (
    <p className="mt-1.5 text-xs font-medium text-amber-700">
      No Project Manager is assigned on this project. Update the project master before routing for PM approval.
    </p>
  );
}


const moneyCompact = (value: number) => {
  if (!value) return '₦0.00';
  if (Math.abs(value) >= 1_000_000) {
    return `₦${(value / 1_000_000).toFixed(2)}M`;
  }
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
};

const moneyFull = (value: number, currency = 'NGN') => {
  const code = String(currency || 'NGN').trim().toUpperCase() || 'NGN';
  try {
    return new Intl.NumberFormat('en-NG', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value || 0);
  } catch {
    return `${code} ${Number(value || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
};

const moneyNgn = (value: number) => moneyFull(value, 'NGN');

const rowAmountNgn = (row: { netAmount: number; currencyCode?: string; payload?: Record<string, unknown> | null }) => {
  const fromPayload = Number(row.payload?.amountNgn);
  if (Number.isFinite(fromPayload) && fromPayload > 0) return fromPayload;
  return Number(row.netAmount || 0);
};

const rowFxRate = (row: { currencyCode?: string; payload?: Record<string, unknown> | null }) => {
  const rate = Number(row.payload?.fxRate);
  if (Number.isFinite(rate) && rate > 0) return rate;
  return String(row.currencyCode || 'NGN').toUpperCase() === 'NGN' ? 1 : null;
};

const rowFxRateDate = (row: { payload?: Record<string, unknown> | null }) =>
  String(row.payload?.fxRateDate || '').trim() || null;

const isForeignCurrency = (currencyCode?: string | null) =>
  String(currencyCode || 'NGN').trim().toUpperCase() !== 'NGN';

const fmtDateTime = (value?: string | null) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const statusTone = (status: string) => {
  if (/approved|paid|completed|retired|closed/i.test(status)) return 'bg-emerald-50 text-emerald-700';
  if (/awaiting retirement|retirement submitted|treasury verification/i.test(status)) return 'bg-amber-50 text-amber-800';
  if (/pending|submitted|finance review/i.test(status)) return 'bg-blue-50 text-[#1D4ED8]';
  if (/returned|clarification/i.test(status)) return 'bg-violet-50 text-violet-700';
  if (/ready for treasury|payment scheduled|payment processing/i.test(status)) return 'bg-teal-50 text-teal-700';
  if (/rejected|cancelled/i.test(status)) return 'bg-rose-50 text-rose-700';
  if (/draft/i.test(status)) return 'bg-slate-100 text-slate-600';
  return 'bg-slate-100 text-slate-600';
};

const typeIcon = (paymentType: string) => {
  if (/cash advance/i.test(paymentType)) return CreditCard;
  if (/expense payment/i.test(paymentType)) return Wallet;
  if (/supplier/i.test(paymentType)) return Building2;
  return FileText;
};

type TabId = 'all' | 'mine' | 'drafts' | 'pending' | 'returned' | 'approved' | 'ready' | 'paid' | 'rejected' | 'retirement';
type KpiId = 'total' | 'pending' | 'returned' | 'approved' | 'ready' | 'progress' | 'paid' | 'rejected';

const KPI_STATUS_MATCH: Record<Exclude<KpiId, 'total' | 'paid'>, RegExp> = {
  pending: /pending|submitted|finance review/i,
  returned: /returned/i,
  approved: /^approved$/i,
  ready: /ready for treasury|^partially paid$/i,
  progress: /payment scheduled|payment processing|awaiting retirement|retirement submitted|treasury verification|finance verification/i,
  rejected: /rejected|cancelled/i,
};

const isPaidThisMonth = (row: PaymentRequestRow) => {
  if (!/^(paid|completed|retired|closed)$/i.test(row.status)) return false;
  const paidAt = row.paidAt ? new Date(row.paidAt) : row.updatedAt ? new Date(row.updatedAt) : null;
  if (!paidAt || Number.isNaN(paidAt.getTime())) return false;
  const now = new Date();
  return paidAt.getMonth() === now.getMonth() && paidAt.getFullYear() === now.getFullYear();
};

const isTabId = (value?: string | null): value is TabId =>
  ['all', 'mine', 'drafts', 'pending', 'returned', 'approved', 'ready', 'paid', 'rejected', 'retirement'].includes(String(value || ''));

const isKpiId = (value?: string | null): value is KpiId =>
  ['total', 'pending', 'returned', 'approved', 'ready', 'progress', 'paid', 'rejected'].includes(String(value || ''));

const isPaymentColumn = (value?: string | null): value is PaymentColumnKey =>
  ['requestNumber', 'paymentType', 'beneficiary', 'description', 'grossAmount', 'netAmount', 'amountNgn', 'currency', 'department', 'project', 'submitted', 'currentStage', 'approver', 'status'].includes(String(value || ''));

const viewFromQuery = (
  listMode: Props['listMode'],
  initialPaymentType: 'All' | PaymentRequestType,
  query: Record<string, string | string[] | undefined> | undefined,
  saved?: PaymentListViewState | null,
) => {
  const base = emptyPaymentListView(defaultPaymentListTab(listMode));
  const parsed = query && paymentListQueryHasView(query) ? parsePaymentListView(query) : {};
  const source = Object.keys(parsed).length ? parsed : (saved || {});
  const paymentType = (source.paymentType || initialPaymentType) as 'All' | PaymentRequestType;
  return {
    tab: isTabId(source.tab) ? source.tab : base.tab,
    kpi: isKpiId(source.kpi) ? source.kpi : null,
    q: source.q || '',
    paymentType: paymentType === 'Cash Advance Payment' || paymentType === 'Supplier Invoice Payment' || paymentType === 'Expense Payment' || paymentType === 'All'
      ? paymentType
      : initialPaymentType,
    status: source.status || 'All',
    department: source.department || 'All',
    project: source.project || 'All',
    currency: source.currency || 'All',
    approver: source.approver || 'All',
    location: source.location || 'All',
    submittedFrom: source.submittedFrom || '',
    submittedTo: source.submittedTo || '',
    sort: isPaymentColumn(source.sort) ? source.sort : null,
    dir: source.dir === 'desc' ? 'desc' as const : 'asc' as const,
    page: source.page && source.page > 0 ? source.page : 1,
    pageSize: source.pageSize || FINANCE_PAGE_SIZE,
    headers: (source.headers || {}) as HeaderFilters,
  };
};

export default function PaymentRequestsClient({
  initialWorkspace,
  selfServiceMode = false,
  listMode = 'default',
  initialPaymentType = 'All',
  initialListQuery,
}: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const openingView = viewFromQuery(listMode, initialPaymentType, initialListQuery);
  const hasOpeningQuery = Boolean(initialListQuery && paymentListQueryHasView(initialListQuery));
  const [workspace, setWorkspace] = useState(initialWorkspace);
  // Prefer server flag; fall back to selfServiceMode prop from SSR.
  const restrictedToOwnPayments = selfServiceMode || workspace.viewer?.canViewAll === false;
  const [tab, setTab] = useState<TabId>(openingView.tab as TabId);
  const [detailFocus, setDetailFocus] = useState<KpiId | null>(openingView.kpi);
  const [query, setQuery] = useState(openingView.q);
  const [paymentTypeFilter, setPaymentTypeFilter] = useState<'All' | PaymentRequestType>(openingView.paymentType);
  const [statusFilter, setStatusFilter] = useState(openingView.status);
  const [departmentFilter, setDepartmentFilter] = useState(openingView.department);
  const [projectFilter, setProjectFilter] = useState(openingView.project);
  const [currencyFilter, setCurrencyFilter] = useState(openingView.currency);
  const [approverFilter, setApproverFilter] = useState(openingView.approver);
  const [locationFilter, setLocationFilter] = useState(openingView.location);
  const [submittedFrom, setSubmittedFrom] = useState(openingView.submittedFrom);
  const [submittedTo, setSubmittedTo] = useState(openingView.submittedTo);
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [sortKey, setSortKey] = useState<PaymentColumnKey | null>(openingView.sort);
  const [sortDir, setSortDir] = useState<SortDir>(openingView.dir);
  const [headerFilters, setHeaderFilters] = useState<HeaderFilters>(openingView.headers);
  const [page, setPage] = useState(openingView.page);
  const [pageSize, setPageSize] = useState(openingView.pageSize);
  const [loading, setLoading] = useState(false);
  const [viewHydrated, setViewHydrated] = useState(hasOpeningQuery);
  const pageResetReady = useRef(false);

  const applyRememberedView = (saved: PaymentListViewState) => {
    const next = viewFromQuery(listMode, initialPaymentType, undefined, saved);
    setTab(next.tab as TabId);
    setDetailFocus(next.kpi);
    setQuery(next.q);
    setPaymentTypeFilter(next.paymentType);
    setStatusFilter(next.status);
    setDepartmentFilter(next.department);
    setProjectFilter(next.project);
    setCurrencyFilter(next.currency);
    setApproverFilter(next.approver);
    setLocationFilter(next.location);
    setSubmittedFrom(next.submittedFrom);
    setSubmittedTo(next.submittedTo);
    setSortKey(next.sort);
    setSortDir(next.dir);
    setHeaderFilters(next.headers);
    setPage(next.page);
    setPageSize(next.pageSize);
  };

  useEffect(() => {
    const armed = consumePaymentListRestore(pathname);
    if (!hasOpeningQuery && armed) {
      const saved = loadPaymentListView(pathname);
      if (saved) applyRememberedView(saved);
    }
    setViewHydrated(true);
    // Restore once for this list. Later filter edits are written from the current state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  const [toast, setToast] = useState('');
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerType, setComposerType] = useState<PaymentRequestType>('Cash Advance Payment');
  const [editingRequestId, setEditingRequestId] = useState<string | null>(null);
  const [editingRequestNumber, setEditingRequestNumber] = useState('');
  const [editingIsDraft, setEditingIsDraft] = useState(false);
  const [editingIsPending, setEditingIsPending] = useState(false);
  const [existingAttachments, setExistingAttachments] = useState<PaymentRequestAttachment[]>([]);
  const [typeMenuOpen, setTypeMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lookups, setLookups] = useState<PaymentRequestLookups | null>(null);
  const [employeeSearch, setEmployeeSearch] = useState('');
  const [employeePickerOpen, setEmployeePickerOpen] = useState(false);
  const [form, setForm] = useState<ComposerForm>(emptyForm());
  const [signedInRequester, setSignedInRequester] = useState<SignedInRequester | null>(null);
  const [eligibility, setEligibility] = useState<CashAdvanceEligibility | null>(null);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [supportingFiles, setSupportingFiles] = useState<File[]>([]);
  const [rowAction, setRowAction] = useState<{
    requestId: string;
    requestNumber: string;
    title: string;
    description: string;
    expenseCode: string;
    currentStage: string;
    action: 'approve' | 'reject' | 'return';
  } | null>(null);
  const [rowActionReason, setRowActionReason] = useState('');
  const [rowActionBusy, setRowActionBusy] = useState(false);
  const [chatTarget, setChatTarget] = useState<{
    requestId: string;
    requestNumber: string;
    canComment: boolean;
  } | null>(null);

  const fileToBase64 = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const base64 = result.includes(',') ? result.split(',')[1] || '' : result;
        resolve(base64);
      };
      reader.onerror = () => reject(new Error(`Unable to read ${file.name}`));
      reader.readAsDataURL(file);
    });

  const paymentSubmitErrorMessage = (error: unknown) => {
    const message = error instanceof Error ? error.message : 'Unable to create request.';
    if (/failed to fetch|networkerror|load failed/i.test(message)) {
      return 'The payment request could not reach the server. Keep each supporting document under 8 MB and try again.';
    }
    return message;
  };

  const addSupportingFiles = (fileList: FileList | null) => {
    if (!fileList?.length) return;
    const next = Array.from(fileList);
    const oversized = next.filter((file) => file.size > 8 * 1024 * 1024);
    if (oversized.length) {
      const message = `${oversized[0].name} exceeds the 8 MB limit.`;
      setFormErrors([message]);
      setToast(message);
    }
    setSupportingFiles((current) => {
      const merged = [...current];
      for (const file of next) {
        if (file.size > 8 * 1024 * 1024) continue;
        if (merged.some((item) => item.name === file.name && item.size === file.size)) continue;
        if (merged.length >= 8) break;
        merged.push(file);
      }
      return merged;
    });
  };

  const loadEligibility = async (employeeCode: string) => {
    if (!employeeCode) {
      setEligibility(null);
      return null;
    }
    try {
      const res = await fetch(`/api/finance/payment-requests?view=eligibility&employeeCode=${encodeURIComponent(employeeCode)}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok || json.status !== 'success') throw new Error(json.error || 'Unable to check eligibility');
      const next = json.data as CashAdvanceEligibility;
      setEligibility(next);
      return next;
    } catch (error) {
      setEligibility(null);
      return null;
    }
  };

  useEffect(() => {
    if (!composerOpen) return;
    let cancelled = false;
    const load = async () => {
      try {
        const [lookupsRes, userRes] = await Promise.all([
          fetch('/api/finance/payment-request-lookups', { cache: 'no-store' }),
          fetch('/api/current-user?context=enterprise', { cache: 'no-store' }),
        ]);
        const lookupsJson = await lookupsRes.json();
        const userJson = await userRes.json();
        if (cancelled) return;
        if (lookupsRes.ok && lookupsJson.status === 'success') {
          setLookups(lookupsJson.data as PaymentRequestLookups);
        }
        const departmentOptions = (lookupsRes.ok && lookupsJson.status === 'success'
          ? (lookupsJson.data as PaymentRequestLookups).departments
          : []) as string[];
        if (userRes.ok && userJson.status === 'success') {
          const user = userJson.data as {
            name?: string;
            employeeCode?: string;
            department?: string;
            location?: string;
            role?: string;
            jobTitle?: string;
          };
          const resolvedDepartment = preferredPaymentDepartment({
            department: user.department,
            jobTitle: user.jobTitle || user.role,
            departments: departmentOptions,
          });
          const preferredDept = preferredPaymentDepartmentForHats({
            paymentType: composerType,
            employeeCode: user.employeeCode,
            homeDepartment: resolvedDepartment || user.department || '',
          });
          setSignedInRequester({
            name: user.name || '',
            employeeCode: user.employeeCode || '',
            department: preferredDept || resolvedDepartment || user.department || '',
            jobTitle: user.jobTitle || user.role || '',
          });
          if (composerType === 'Cash Advance Payment') {
            const nextCode = user.employeeCode || '';
            setForm((prev) => ({
              ...prev,
              employeeName: prev.employeeName || user.name || '',
              employeeCode: prev.employeeCode || nextCode,
              department: editingRequestId
                ? prev.department
                : (preferredDept || prev.department || resolvedDepartment || user.department || ''),
              location: prev.location || user.location || '',
              beneficiaryName: prev.beneficiaryName || user.name || '',
              beneficiaryCode: prev.beneficiaryCode || nextCode,
            }));
            setEmployeeSearch(user.name || '');
            if (nextCode) void loadEligibility(nextCode);
          } else {
            setForm((prev) => ({
              ...prev,
              department: editingRequestId
                ? prev.department
                : (preferredDept || prev.department || resolvedDepartment || user.department || ''),
              location: prev.location || user.location || '',
            }));
          }
        }
      } catch {
        // keep empty lookups; submit will still validate server-side
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [composerOpen, composerType, editingRequestId]);

  const filteredEmployees = useMemo(() => {
    const q = employeeSearch.trim().toLowerCase();
    const rows = lookups?.employees || [];
    if (!q) return rows.slice(0, 12);
    return rows
      .filter((employee) =>
        employee.fullName.toLowerCase().includes(q)
        || employee.employeeCode.toLowerCase().includes(q)
        || employee.department.toLowerCase().includes(q))
      .slice(0, 12);
  }, [lookups?.employees, employeeSearch]);

  const firstApproverPreview = useMemo(() => {
    const routingCode = signedInRequester?.employeeCode || form.employeeCode || '';
    const fallback = (lookups?.employees || []).find((employee) =>
      employee.employeeCode.toUpperCase() === routingCode.toUpperCase())?.reportingManager || '';
    return previewPaymentReportingManager({
      employeeCode: routingCode,
      department: form.department,
      fallbackManager: fallback,
    });
  }, [signedInRequester?.employeeCode, form.employeeCode, form.department, lookups?.employees]);

  const listScopeForPost = listMode === 'inbox' ? 'inbox' : listMode === 'team' ? 'team' : 'mine';

  const refresh = async () => {
    setLoading(true);
    setToast('');
    try {
      const params = new URLSearchParams();
      if (listMode === 'team') {
        params.set('team', '1');
      } else if (restrictedToOwnPayments) {
        // Non-finance: Payment Requests = own raised only; Inbox = assigned scope.
        if (listMode === 'inbox') params.set('inbox', '1');
        else params.set('mine', '1');
      } else if (listMode === 'inbox') {
        params.set('inbox', '1');
      } else if (listMode === 'mine') {
        params.set('mine', '1');
      }
      // Finance / Global Super Admin on Payment Requests: no mine/inbox → full queue.
      const query = params.toString();
      const res = await fetch(`/api/finance/payment-requests${query ? `?${query}` : ''}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok || json.status !== 'success') throw new Error(json.error || 'Refresh failed');
      setWorkspace(json.data as PaymentRequestsWorkspace);
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Refresh failed');
    } finally {
      setLoading(false);
    }
  };

  const filterOptions = useMemo(() => {
    const statuses = new Set<string>();
    const departments = new Set<string>();
    const projects = new Set<string>();
    const currencies = new Set<string>();
    const approvers = new Set<string>();
    const locations = new Set<string>();
    for (const row of workspace.rows) {
      if (row.status) statuses.add(row.status);
      if (row.department) departments.add(row.department);
      if (row.projectCode) projects.add(row.projectCode);
      if (row.currencyCode) currencies.add(row.currencyCode);
      if (row.currentApproverName) approvers.add(row.currentApproverName);
      else if (row.currentApproverCode) approvers.add(row.currentApproverCode);
      if (row.location) locations.add(row.location);
    }
    const sort = (values: Set<string>) => Array.from(values).sort((a, b) => a.localeCompare(b));
    return {
      statuses: sort(statuses),
      departments: sort(departments),
      projects: sort(projects),
      currencies: sort(currencies),
      approvers: sort(approvers),
      locations: sort(locations),
    };
  }, [workspace.rows]);

  const searchAcrossStatuses = Boolean(query.trim()) && listMode !== 'inbox';

  const listRows = useMemo(() => {
    const actor = String(workspace.viewer?.actorCode || '').trim().toLowerCase();
    return workspace.rows.filter((row) => {
      // Defense in depth: non–Finance / non–Super-Admin never see other employees' raised payments
      // (Inbox may still include items where they are current approver or beneficiary).
      if (restrictedToOwnPayments && actor && listMode !== 'inbox' && listMode !== 'team') {
        const requester = String(row.requesterCode || '').trim().toLowerCase();
        if (requester !== actor) return false;
      }
      if (listMode === 'inbox' && !(workspace.viewer?.approvableRequestIds || []).includes(row.requestId)) {
        return false;
      }

      if (paymentTypeFilter !== 'All' && row.paymentType !== paymentTypeFilter) return false;
      if (statusFilter !== 'All' && row.status !== statusFilter) return false;
      if (departmentFilter !== 'All' && row.department !== departmentFilter) return false;
      if (projectFilter !== 'All' && row.projectCode !== projectFilter) return false;
      if (currencyFilter !== 'All' && row.currencyCode !== currencyFilter) return false;
      if (locationFilter !== 'All' && row.location !== locationFilter) return false;
      if (approverFilter !== 'All') {
        const approver = row.currentApproverName || row.currentApproverCode || '';
        if (approver !== approverFilter) return false;
      }
      if (submittedFrom || submittedTo) {
        const stamp = row.submittedAt || row.createdAt;
        if (!stamp) return false;
        const submittedDay = new Date(stamp);
        if (Number.isNaN(submittedDay.getTime())) return false;
        const localDay = [
          submittedDay.getFullYear(),
          String(submittedDay.getMonth() + 1).padStart(2, '0'),
          String(submittedDay.getDate()).padStart(2, '0'),
        ].join('-');
        if (submittedFrom && localDay < submittedFrom) return false;
        if (submittedTo && localDay > submittedTo) return false;
      }

      if (!searchAcrossStatuses && detailFocus) {
        if (detailFocus === 'paid') {
          if (!isPaidThisMonth(row)) return false;
        } else if (detailFocus !== 'total') {
          if (!KPI_STATUS_MATCH[detailFocus].test(row.status)) return false;
        }
      } else if (!searchAcrossStatuses && listMode === 'inbox') {
        if (tab === 'returned') {
          if (!/returned/i.test(row.status)) return false;
        } else if (!/pending|submitted|finance review/i.test(row.status)) {
          return false;
        }
      } else if (!searchAcrossStatuses && listMode === 'approved' && tab === 'all') {
        // Payment Requests hub: keep drafts/returned/approved+; pending lives in Inbox.
        if (/^(pending approval|submitted|finance review)$/i.test(row.status)) return false;
      }

      if (!searchAcrossStatuses && !detailFocus) {
        if (tab === 'drafts' && !/draft/i.test(row.status)) return false;
        if (tab === 'pending' && !/pending|submitted|finance review/i.test(row.status)) return false;
        if (tab === 'returned' && !/returned/i.test(row.status)) return false;
        if (tab === 'approved') {
          if (listMode === 'approved') {
            if (!/^approved$/i.test(row.status) && !/ready for treasury/i.test(row.status)) return false;
          } else if (!/^approved$/i.test(row.status)) {
            return false;
          }
        }
        if (tab === 'ready' && !/ready for treasury|^partially paid$/i.test(row.status)) return false;
        if (tab === 'paid' && !/^(paid|completed|retired|closed)$/i.test(row.status)) return false;
        if (tab === 'retirement' && !/awaiting retirement|retirement submitted|treasury verification|finance verification/i.test(row.status)) return false;
        if (tab === 'rejected' && !/rejected|cancelled/i.test(row.status)) return false;
        if (tab === 'mine' && listMode !== 'mine') {
          const actor = String(workspace.viewer?.actorCode || '').trim().toLowerCase();
          if (actor && String(row.requesterCode || '').trim().toLowerCase() !== actor) return false;
        }
      }
      return matchesPaymentSearch(row, query);
    });
  }, [
    workspace.rows,
    tab,
    query,
    paymentTypeFilter,
    statusFilter,
    departmentFilter,
    projectFilter,
    currencyFilter,
    approverFilter,
    locationFilter,
    submittedFrom,
    submittedTo,
    detailFocus,
    listMode,
    workspace.viewer?.actorCode,
    workspace.viewer?.approvableRequestIds,
    restrictedToOwnPayments,
    searchAcrossStatuses,
  ]);

  const columnFilterOptions = useMemo(() => {
    const textColumns: PaymentColumnKey[] = [
      'requestNumber',
      'paymentType',
      'beneficiary',
      'description',
      'currency',
      'department',
      'project',
      'currentStage',
      'approver',
      'status',
    ];
    const options: Record<PaymentColumnKey, string[]> = {
      requestNumber: [],
      paymentType: [],
      beneficiary: [],
      description: [],
      grossAmount: [],
      netAmount: [],
      amountNgn: [],
      currency: [],
      department: [],
      project: [],
      submitted: [],
      currentStage: [],
      approver: [],
      status: [],
    };
    for (const column of textColumns) {
      const withoutColumn = { ...headerFilters };
      delete withoutColumn[column];
      const rows = listRows.filter((row) => matchesHeaderFilters(row, withoutColumn));
      options[column] = uniqueColumnValues(rows, column);
    }
    return options;
  }, [headerFilters, listRows]);

  const filteredRows = useMemo(() => {
    const next = listRows.filter((row) => matchesHeaderFilters(row, headerFilters));
    if (!sortKey) return next;
    return [...next].sort((a, b) => comparePaymentColumn(a, b, sortKey, sortDir));
  }, [headerFilters, listRows, sortDir, sortKey]);

  const toggleColumnSort = (column: PaymentColumnKey) => {
    if (sortKey === column) {
      setSortDir((current) => (current === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setSortKey(column);
    setSortDir(isNumericColumn(column) || isDateColumn(column) ? 'desc' : 'asc');
  };

  const setColumnSortDir = (column: PaymentColumnKey, dir: SortDir) => {
    setSortKey(column);
    setSortDir(dir);
  };

  const setColumnFilter = (column: PaymentColumnKey, next: HeaderFilters[PaymentColumnKey]) => {
    setHeaderFilters((current) => {
      const copy = { ...current };
      if (!next || !isHeaderFilterActive(next)) delete copy[column];
      else copy[column] = next;
      return copy;
    });
  };

  const renderColumnHeader = (
    column: PaymentColumnKey,
    label: string,
    extraClass = '',
    align: 'left' | 'right' = 'left',
  ) => (
    <th key={column} className={`whitespace-nowrap px-2.5 py-2 font-semibold ${extraClass}`}>
      <PaymentColumnHeader
        label={label}
        column={column}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={toggleColumnSort}
        onSortDir={setColumnSortDir}
        filter={headerFilters[column]}
        options={columnFilterOptions[column]}
        onFilterChange={setColumnFilter}
        align={align}
      />
    </th>
  );

  const headerFilterCount = Object.values(headerFilters).filter((item) => isHeaderFilterActive(item)).length;

  const currentListView = (): PaymentListViewState => ({
    tab,
    kpi: detailFocus || '',
    q: query,
    paymentType: paymentTypeFilter,
    status: statusFilter,
    department: departmentFilter,
    project: projectFilter,
    currency: currencyFilter,
    approver: approverFilter,
    location: locationFilter,
    submittedFrom,
    submittedTo,
    sort: sortKey || '',
    dir: sortDir,
    page,
    pageSize,
    headers: headerFilters,
  });

  const rememberListReturn = () => {
    const view = currentListView();
    savePaymentListView(pathname, view);
    armPaymentListRestore(pathname);
  };

  const requestHref = (requestId: string) => paymentRequestHref(
    requestId,
    listReturnPath(pathname, currentListView(), defaultPaymentListTab(listMode)),
  );

  const openRequest = (requestId: string) => {
    rememberListReturn();
    router.push(requestHref(requestId));
  };

  useEffect(() => {
    if (!viewHydrated) return;
    const view = currentListView();
    savePaymentListView(pathname, view);
    const params = serializePaymentListView(view, defaultPaymentListTab(listMode));
    const edit = new URLSearchParams(window.location.search).get('edit');
    if (edit) params.set('edit', edit);
    const qs = params.toString();
    const nextUrl = `${pathname}${qs ? `?${qs}` : ''}`;
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (currentUrl !== nextUrl) window.history.replaceState(window.history.state, '', nextUrl);
    // currentListView is derived from the dependencies below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    viewHydrated,
    pathname,
    listMode,
    tab,
    detailFocus,
    query,
    paymentTypeFilter,
    statusFilter,
    departmentFilter,
    projectFilter,
    currencyFilter,
    approverFilter,
    locationFilter,
    submittedFrom,
    submittedTo,
    sortKey,
    sortDir,
    page,
    pageSize,
    headerFilters,
  ]);

  useEffect(() => {
    if (!viewHydrated) return;
    if (!pageResetReady.current) {
      pageResetReady.current = true;
      return;
    }
    setPage(1);
  }, [
    viewHydrated,
    query,
    tab,
    paymentTypeFilter,
    statusFilter,
    departmentFilter,
    projectFilter,
    currencyFilter,
    approverFilter,
    locationFilter,
    submittedFrom,
    submittedTo,
    detailFocus,
    listMode,
    pageSize,
    headerFilters,
    sortKey,
    sortDir,
  ]);

  const { pageRows, totalPages } = useMemo(
    () => paginateRows(filteredRows, page, pageSize),
    [filteredRows, page, pageSize],
  );

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const activeFilterCount = [
    paymentTypeFilter !== 'All',
    statusFilter !== 'All',
    departmentFilter !== 'All',
    projectFilter !== 'All',
    currencyFilter !== 'All',
    approverFilter !== 'All',
    locationFilter !== 'All',
    Boolean(submittedFrom),
    Boolean(submittedTo),
    Boolean(query.trim()),
    headerFilterCount,
    Boolean(sortKey),
  ].filter(Boolean).length;

  const clearListFilters = () => {
    setPaymentTypeFilter('All');
    setStatusFilter('All');
    setDepartmentFilter('All');
    setProjectFilter('All');
    setCurrencyFilter('All');
    setApproverFilter('All');
    setLocationFilter('All');
    setSubmittedFrom('');
    setSubmittedTo('');
    setQuery('');
    setHeaderFilters({});
    setSortKey(null);
    setSortDir('asc');
  };

  const exportFilteredRows = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const columns = [
      'Request No.',
      'Payment Type',
      'Beneficiary',
      'Description',
      'Gross Amount',
      'VAT',
      'WHT',
      'Net Amount',
      'Currency',
      'Department',
      'Project',
      'Location',
      'Submitted',
      'Current Stage',
      'Approver',
      'Status',
      'Requester',
    ];
    // Gross = base amount; Net = Gross + VAT − WHT − Retention (payable). Keep columns aligned 1:1 with fields.
    const rows = filteredRows.map((row) => [
      row.requestNumber,
      row.paymentType,
      row.beneficiaryName,
      row.description || row.title || '',
      Number(row.grossAmount || 0),
      Number(row.vatAmount || 0),
      Number(row.whtAmount || 0),
      Number(row.netAmount || 0),
      row.currencyCode || 'NGN',
      row.department || '',
      row.projectCode || '',
      row.location || '',
      row.submittedAt ? new Date(row.submittedAt).toLocaleString('en-GB') : '',
      row.currentStage || '',
      row.currentApproverName || row.currentApproverCode || '',
      row.status,
      row.requesterName || row.requesterCode || '',
    ]);
    downloadExcelWorkbook({
      fileName: `payment-requests-${stamp}.xls`,
      generatedAt: new Date().toISOString(),
      worksheets: [{
        title: 'Payment Requests',
        sheetName: 'Payment Requests',
        subtitle: activeFilterCount
          ? `Filtered export · ${filteredRows.length} row(s) · ${activeFilterCount} active filter(s)`
          : `Full current view · ${filteredRows.length} row(s)`,
        columns,
        rows,
      }],
    });
    setToast(`Exported ${filteredRows.length} payment request${filteredRows.length === 1 ? '' : 's'} to Excel.`);
  };

  const showFxColumn = useMemo(
    () => filteredRows.some((row) => isForeignCurrency(row.currencyCode)),
    [filteredRows],
  );

  const openComposer = (type: PaymentRequestType) => {
    setComposerType(type);
    setEditingRequestId(null);
    setEditingRequestNumber('');
    setEditingIsDraft(false);
    setEditingIsPending(false);
    setExistingAttachments([]);
    setTypeMenuOpen(false);
    setForm({
      ...emptyForm(),
      invoiceCategory: type === 'Expense Payment' ? 'expense-no-po' : 'po-backed',
    });
    setEmployeeSearch('');
    setEmployeePickerOpen(false);
    setEligibility(null);
    setFormErrors([]);
    setSupportingFiles([]);
    setComposerOpen(true);
  };

  const openEditReturned = (row: PaymentRequestRow) => {
    const type = (/expense payment/i.test(row.paymentType) || isExpenseNoPoPayment(row)
      ? 'Expense Payment'
      : /supplier/i.test(row.paymentType)
        ? 'Supplier Invoice Payment'
        : 'Cash Advance Payment') as PaymentRequestType;
    const isDraft = /^draft$/i.test(row.status);
    const isPending = /pending|submitted|finance review/i.test(row.status);
    setComposerType(type);
    setEditingRequestId(row.requestId);
    setEditingRequestNumber(row.requestNumber);
    setEditingIsDraft(isDraft);
    setEditingIsPending(isPending);
    setExistingAttachments(
      (row.attachments || []).filter((file) => file.kind !== 'payment-evidence' && file.kind !== 'retirement-evidence'),
    );
    setTypeMenuOpen(false);
    setForm({
      ...emptyForm(),
      employeeCode: type === 'Cash Advance Payment' ? row.beneficiaryCode || row.requesterCode : '',
      employeeName: type === 'Cash Advance Payment' ? row.beneficiaryName || row.requesterName : '',
      department: row.department || '',
      costCentre: row.costCentre || '',
      location: row.location || '',
      projectCode: row.projectCode || '',
      paymentSiteCode: row.paymentSiteCode || row.companyCode || '',
      expenseCode: row.expenseCode || '',
      title: row.title || '',
      requestDetail: row.description && row.description !== row.title ? row.description : '',
      businessJustification: row.businessJustification || '',
      beneficiaryName: row.beneficiaryName || '',
      beneficiaryCode: row.beneficiaryCode || '',
      amount: String(row.grossAmount || row.netAmount || ''),
      currencyCode: row.currencyCode || 'NGN',
      invoiceNumber: row.invoiceNumber || '',
      invoiceDate: row.invoiceDate ? String(row.invoiceDate).slice(0, 10) : '',
      dueDate: row.dueDate ? String(row.dueDate).slice(0, 10) : '',
      vatAmount: String(row.vatAmount || ''),
      whtAmount: String(row.whtAmount || ''),
      purchaseOrderNo: type === 'Expense Payment' ? '' : (row.purchaseOrderNo || ''),
      deliveryNoteNo: type === 'Expense Payment' ? '' : (row.deliveryNoteNo || ''),
      invoiceCategory: type === 'Expense Payment' ? 'expense-no-po' : 'po-backed',
      expenseNature: String(row.payload?.expenseNature || ''),
      submit: true,
    });
    setEmployeeSearch(type === 'Cash Advance Payment' ? (row.beneficiaryName || row.requesterName || '') : '');
    setEmployeePickerOpen(false);
    setEligibility(null);
    setFormErrors([]);
    setSupportingFiles([]);
    setComposerOpen(true);
    setTab(isDraft ? 'drafts' : isPending ? 'pending' : 'returned');
    if (type === 'Cash Advance Payment' && (row.beneficiaryCode || row.requesterCode)) {
      void loadEligibility(row.beneficiaryCode || row.requesterCode);
    }
  };

  useEffect(() => {
    const editId = typeof window !== 'undefined'
      ? String(new URLSearchParams(window.location.search).get('edit') || '').trim()
      : '';
    if (!editId || composerOpen) return;
    const row = workspace.rows.find((item) => item.requestId === editId);
    if (!row) return;
    if (workspace.viewer?.editableReturnedRequestIds?.includes(row.requestId)) {
      openEditReturned(row);
      const params = new URLSearchParams(window.location.search);
      params.delete('edit');
      const qs = params.toString();
      window.history.replaceState(window.history.state, '', `${pathname}${qs ? `?${qs}` : ''}`);
      return;
    }
    const ownsRequest = Boolean(
      workspace.viewer?.actorCode
      && workspace.viewer.actorCode.toLowerCase() === String(row.requesterCode || '').toLowerCase(),
    );
    if (ownsRequest && /pending|submitted|finance review/i.test(row.status)) {
      setToast('This payment request can no longer be edited because an approver has already acted.');
      return;
    }
    setToast('You can only edit your own draft, returned, or not-yet-approved payment requests.');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace.rows, workspace.viewer?.editableReturnedRequestIds, workspace.viewer?.actorCode]);

  const cancelOwnRequest = async (row: PaymentRequestRow) => {
    const confirmed = window.confirm(
      `Cancel ${row.requestNumber}? This withdraws it from the approval queue. You can raise a new request later if needed.`,
    );
    if (!confirmed) return;
    setRowActionBusy(true);
    setToast('');
    try {
      const res = await fetch('/api/finance/payment-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'cancel-own',
          requestId: row.requestId,
          listScope: listScopeForPost,
        }),
      });
      const json = await res.json().catch(() => ({ status: 'error', error: 'Unable to cancel request.' }));
      if (!res.ok || json.status !== 'success') {
        throw new Error(json.error || 'Unable to cancel request.');
      }
      if (json.data?.workspace) setWorkspace(json.data.workspace as PaymentRequestsWorkspace);
      setToast(json.data?.message || `${row.requestNumber} cancelled.`);
      await refresh();
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Unable to cancel request.');
    } finally {
      setRowActionBusy(false);
    }
  };

  const selectEmployee = (employee: PaymentRequestLookups['employees'][number]) => {
    const resolvedDepartment = preferredPaymentDepartment({
      department: employee.department,
      jobTitle: employee.jobTitle,
      departments: lookups?.departments,
    });
    const preferredDept = preferredPaymentDepartmentForHats({
      paymentType: composerType,
      employeeCode: employee.employeeCode,
      homeDepartment: resolvedDepartment || employee.department,
    });
    setForm((prev) => ({
      ...prev,
      employeeCode: employee.employeeCode,
      employeeName: employee.fullName,
      department: preferredDept || resolvedDepartment || employee.department || prev.department,
      costCentre: prev.costCentre || preferredDept || resolvedDepartment || employee.department || prev.costCentre,
      location: employee.location || prev.location,
      beneficiaryCode: employee.employeeCode,
      beneficiaryName: employee.fullName,
    }));
    setEmployeeSearch(employee.fullName);
    setEmployeePickerOpen(false);
    void loadEligibility(employee.employeeCode);
  };

  const selectSupplier = (supplier: PaymentSupplierOption) => {
    setForm((prev) => ({
      ...prev,
      beneficiaryCode: supplier.code,
      beneficiaryName: supplier.name,
      currencyCode: supplier.currency || prev.currencyCode || 'NGN',
    }));
  };

  const validateComposer = () => {
    const errors: string[] = [];
    if (composerType === 'Cash Advance Payment') {
      if (!form.employeeCode.trim()) errors.push('Select an employee.');
      if (!form.department.trim()) errors.push('Department is required.');
      if (!form.costCentre.trim()) errors.push('Cost Centre is required.');
      if (!form.location.trim()) errors.push('Location is required.');
      if (!form.paymentSiteCode.trim()) errors.push('Payment site is required.');
      if (!form.expenseCode.trim()) errors.push('Request title is required.');
      if (!(Number(form.amount) >= 1)) errors.push('Amount must be at least 1.00.');
      if (form.businessJustification.trim().length < 10) errors.push('Business justification must be at least 10 characters.');
      if (!editingRequestId && eligibility?.blocked) errors.push(eligibility.message);
    } else {
      if (!form.expenseCode.trim()) errors.push('Request title is required.');
      if (!form.beneficiaryName.trim()) {
        errors.push(composerType === 'Expense Payment' ? 'Payee / supplier name is required.' : 'Supplier name is required.');
      }
      if (!form.invoiceNumber.trim()) {
        errors.push(composerType === 'Expense Payment' ? 'Bill / invoice number is required.' : 'Invoice number is required.');
      }
      if (!(Number(form.amount) >= 1)) errors.push('Amount must be at least 1.00.');
      if (!supportingFiles.length && !(editingRequestId && existingAttachments.length)) {
        errors.push('Supporting documents are required.');
      }
      if (composerType === 'Expense Payment' && !form.expenseNature.trim()) {
        errors.push('Select the expense nature (e.g. Utility, LAWMA).');
      }
      if (!form.costCentre.trim()) errors.push('Cost Centre is required.');
    }
    setFormErrors(errors);
    return errors.length === 0;
  };

  const submitRequest = async () => {
    setFormErrors([]);
    setToast('');

    let latestEligibility = eligibility;
    if (composerType === 'Cash Advance Payment' && form.employeeCode.trim() && !editingRequestId) {
      latestEligibility = await loadEligibility(form.employeeCode.trim());
    }

    const errors: string[] = [];
    if (composerType === 'Cash Advance Payment') {
      if (!form.employeeCode.trim()) errors.push('Select an employee.');
      if (!form.department.trim()) errors.push('Department is required.');
      if (!form.costCentre.trim()) errors.push('Cost Centre is required.');
      if (!form.location.trim()) errors.push('Location is required.');
      if (!form.paymentSiteCode.trim()) errors.push('Payment site is required.');
      if (!form.expenseCode.trim()) errors.push('Request title is required.');
      if (!(Number(form.amount) >= 1)) errors.push('Amount must be at least 1.00.');
      if (form.businessJustification.trim().length < 10) errors.push('Business justification must be at least 10 characters.');
      if (!editingRequestId && latestEligibility?.blocked) errors.push(latestEligibility.message);
    } else {
      if (!form.expenseCode.trim()) errors.push('Request title is required.');
      if (!form.beneficiaryName.trim()) {
        errors.push(composerType === 'Expense Payment' ? 'Payee / supplier name is required.' : 'Supplier name is required.');
      }
      if (!form.invoiceNumber.trim()) {
        errors.push(composerType === 'Expense Payment' ? 'Bill / invoice number is required.' : 'Invoice number is required.');
      }
      if (!(Number(form.amount) >= 1)) errors.push('Amount must be at least 1.00.');
      if (!supportingFiles.length && !(editingRequestId && existingAttachments.length)) {
        errors.push('Supporting documents are required.');
      }
      if (composerType === 'Expense Payment' && !form.expenseNature.trim()) {
        errors.push('Select the expense nature (e.g. Utility, LAWMA).');
      }
      if (!form.costCentre.trim()) errors.push('Cost Centre is required.');
    }
    const oversized = supportingFiles.find((file) => file.size > 8 * 1024 * 1024);
    if (oversized) errors.push(`${oversized.name} exceeds the 8 MB limit.`);
    const totalAttachmentBytes = supportingFiles.reduce((sum, file) => sum + file.size, 0);
    if (totalAttachmentBytes > 48 * 1024 * 1024) {
      errors.push('Supporting documents together must stay under 48 MB.');
    }
    setFormErrors(errors);
    if (errors.length) return;

    setBusy(true);
    try {
      const selectedExpense = lookups?.expenseCodes.find((item) => item.expenseCode === form.expenseCode);
      const selectedSite = lookups?.paymentSites.find((item) => item.siteCode === form.paymentSiteCode);
      const isVendorComposer = composerType === 'Supplier Invoice Payment' || composerType === 'Expense Payment';
      const shouldUploadFiles = isVendorComposer || composerType === 'Cash Advance Payment' || Boolean(editingRequestId);
      const attachmentUploads = shouldUploadFiles && supportingFiles.length
        ? await Promise.all(supportingFiles.map(async (file) => ({
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          contentBase64: await fileToBase64(file),
        })))
        : undefined;
      const res = await fetch('/api/finance/payment-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: editingRequestId ? 'update-returned' : 'create',
          requestId: editingRequestId || undefined,
          resubmit: editingRequestId ? true : undefined,
          paymentType: composerType,
          title: selectedExpense?.label || form.title,
          expenseCode: form.expenseCode,
          purpose: selectedExpense?.description || '',
          description: form.requestDetail.trim(),
          businessJustification: form.businessJustification,
          beneficiaryCode: form.employeeCode || form.beneficiaryCode,
          beneficiaryName: form.employeeName || form.beneficiaryName,
          amount: Number(form.amount || 0),
          currencyCode: form.currencyCode,
          paymentSiteCode: form.paymentSiteCode,
          paymentSiteName: selectedSite?.siteName,
          companyCode: form.paymentSiteCode,
          department: form.department,
          costCentre: form.costCentre,
          location: form.location,
          projectCode: form.projectCode,
          requesterCode: signedInRequester?.employeeCode || undefined,
          requesterName: signedInRequester?.name || undefined,
          requesterJobTitle: signedInRequester?.jobTitle || undefined,
          invoiceNumber: form.invoiceNumber,
          invoiceDate: form.invoiceDate,
          dueDate: form.dueDate,
          vatAmount: Number(form.vatAmount || 0),
          whtAmount: Number(form.whtAmount || 0),
          retentionAmount: 0,
          invoiceCategory: composerType === 'Expense Payment'
            ? 'expense-no-po'
            : composerType === 'Supplier Invoice Payment'
              ? 'po-backed'
              : undefined,
          expenseNature: composerType === 'Expense Payment' ? form.expenseNature : undefined,
          purchaseOrderNo: composerType === 'Expense Payment' ? '' : form.purchaseOrderNo,
          deliveryNoteNo: composerType === 'Expense Payment' ? '' : form.deliveryNoteNo,
          submit: form.submit,
          listScope: listScopeForPost,
          attachmentUploads,
          keepAttachmentIds: editingRequestId
            ? existingAttachments.map((file) => file.id || file.fileName).filter(Boolean)
            : undefined,
        }),
      });
      const json = await res.json().catch(() => ({ status: 'error', error: 'Unable to create request.' }));
      if (!res.ok || json.status !== 'success') {
        throw new Error(json.error || `Unable to create request (${res.status}).`);
      }
      setWorkspace(json.data.workspace as PaymentRequestsWorkspace);
      setComposerOpen(false);
      setEditingRequestId(null);
      setEditingRequestNumber('');
      setEditingIsDraft(false);
      setExistingAttachments([]);
      setSupportingFiles([]);
      setFormErrors([]);
      setToast(json.data.message || (editingRequestId ? 'Payment request resent for approval.' : 'Payment request saved.'));
    } catch (error) {
      const message = paymentSubmitErrorMessage(error);
      setFormErrors([message]);
      setToast(message);
      if (form.employeeCode) void loadEligibility(form.employeeCode);
    } finally {
      setBusy(false);
    }
  };

  const canApproveRow = (requestId: string) =>
    Boolean(workspace.viewer?.approvableRequestIds?.includes(requestId));
  const canEditReturnedRow = (requestId: string) =>
    Boolean(workspace.viewer?.editableReturnedRequestIds?.includes(requestId));
  const canCancelOwnRow = (requestId: string) =>
    Boolean(workspace.viewer?.cancellableRequestIds?.includes(requestId));
  const editActionLabel = (status: string) => {
    if (/^draft$/i.test(status)) return 'Edit & submit';
    if (/pending|submitted|finance review/i.test(status)) return 'Edit';
    return 'Edit & resend';
  };
  const canRemindRow = (row: PaymentRequestRow) => {
    if (!/pending approval|submitted|finance review/i.test(row.status)) return false;
    if (!row.currentApproverCode && !row.currentApproverName) return false;
    const actorCode = String(workspace.viewer?.actorCode || '').trim().toLowerCase();
    if (!actorCode) return false;
    return actorCode === String(row.requesterCode || '').trim().toLowerCase()
      || actorCode === String(row.beneficiaryCode || '').trim().toLowerCase();
  };
  const canCommentOnRow = (row: PaymentRequestRow) => canApproveRow(row.requestId) || canRemindRow(row);
  const openChat = (row: PaymentRequestRow) => {
    setChatTarget({
      requestId: row.requestId,
      requestNumber: row.requestNumber,
      canComment: canCommentOnRow(row),
    });
  };

  const sendReminder = async (row: PaymentRequestRow) => {
    setRowActionBusy(true);
    setToast('');
    try {
      const res = await fetch('/api/finance/payment-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send-reminder',
          requestId: row.requestId,
        }),
      });
      const json = await res.json().catch(() => ({ status: 'error', error: 'Unable to send reminder.' }));
      if (!res.ok || json.status !== 'success') {
        throw new Error(json.error || 'Unable to send reminder.');
      }
      setToast(json.data?.message || `Reminder sent for ${row.requestNumber}.`);
      await refresh();
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Unable to send reminder.');
    } finally {
      setRowActionBusy(false);
    }
  };

  const openRowAction = (
    row: {
      requestId: string;
      requestNumber: string;
      title?: string;
      description?: string;
      expenseCode?: string;
      currentStage?: string;
    },
    action: 'approve' | 'reject' | 'return',
  ) => {
    const title = String(row.title || '').trim();
    const description = String(row.description || '').trim();
    setRowAction({
      requestId: row.requestId,
      requestNumber: row.requestNumber,
      title,
      description: description && description !== title ? description : '',
      expenseCode: String(row.expenseCode || '').trim(),
      currentStage: String(row.currentStage || '').trim(),
      action,
    });
    setRowActionReason('');
    setToast('');
  };

  const submitRowAction = async () => {
    if (!rowAction) return;
    const needsReason = rowAction.action === 'reject' || rowAction.action === 'return';
    if (needsReason && rowActionReason.trim().length < 3) {
      setToast(`Please enter a reason for ${rowAction.action}.`);
      return;
    }
    const fmApprove = rowAction.action === 'approve' && /finance\s*manager/i.test(rowAction.currentStage);
    if (fmApprove && !rowAction.expenseCode.trim()) {
      setToast('Select a request title before approving.');
      return;
    }
    setRowActionBusy(true);
    setToast('');
    try {
      const res = await fetch('/api/finance/payment-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'transition',
          requestId: rowAction.requestId,
          transition: rowAction.action,
          reason: needsReason ? rowActionReason.trim() : undefined,
          comment: rowActionReason.trim() || undefined,
          listScope: listScopeForPost,
          ...(fmApprove
            ? {
              expenseCode: rowAction.expenseCode.trim(),
              title: rowAction.title.trim() || rowAction.expenseCode.trim(),
              description: rowAction.description.trim(),
            }
            : {}),
        }),
      });
      const json = await res.json().catch(() => ({ status: 'error', error: `Unable to ${rowAction.action}.` }));
      if (!res.ok || json.status !== 'success') {
        throw new Error(json.error || `Unable to ${rowAction.action} request.`);
      }
      const updated = json.data?.request as {
        requestId?: string;
        status?: string;
        currentStage?: string;
        currentApproverCode?: string | null;
        currentApproverName?: string | null;
        title?: string;
        expenseCode?: string;
        description?: string;
      } | undefined;
      if (json.data?.workspace) {
        setWorkspace(json.data.workspace as PaymentRequestsWorkspace);
      } else if (updated?.requestId) {
        setWorkspace((current) => {
          const rows = current.rows.map((row) => row.requestId === updated.requestId
            ? {
              ...row,
              status: updated.status || row.status,
              currentStage: updated.currentStage || row.currentStage,
              currentApproverCode: updated.currentApproverCode ?? row.currentApproverCode,
              currentApproverName: updated.currentApproverName ?? row.currentApproverName,
              title: updated.title || row.title,
              expenseCode: updated.expenseCode || row.expenseCode,
              description: updated.description || row.description,
            }
            : row);
          const amountOf = (row: PaymentRequestRow) => {
            const fromPayload = Number(row.payload?.amountNgn);
            if (Number.isFinite(fromPayload) && fromPayload > 0) return fromPayload;
            return Number(row.netAmount || 0);
          };
          const sum = (list: PaymentRequestRow[]) => list.reduce((total, row) => total + amountOf(row), 0);
          const now = new Date();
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
          const awaitingRetirement = rows.filter((row) => /^awaiting retirement$/i.test(row.status));
          const retirementSubmitted = rows.filter((row) => /retirement submitted|treasury verification|finance verification/i.test(row.status));
          return {
            ...current,
            rows,
            summary: {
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
            },
            tabCounts: {
              ...current.tabCounts,
              all: rows.length,
              drafts: drafts.length,
              pending: pending.length,
              returned: returned.length,
              approved: approved.length,
              ready: ready.length,
              paid: paidMonth.length,
              rejected: rejected.length,
              retirement: awaitingRetirement.length + retirementSubmitted.length,
              awaitingRetirement: awaitingRetirement.length,
            },
            viewer: current.viewer
              ? {
                ...current.viewer,
                approvableRequestIds: current.viewer.approvableRequestIds.filter((id) => id !== updated.requestId),
              }
              : current.viewer,
          };
        });
      }
      setToast(
        rowAction.action === 'approve'
          ? `${rowAction.requestNumber} approved.`
          : rowAction.action === 'reject'
            ? `${rowAction.requestNumber} rejected.`
            : `${rowAction.requestNumber} returned.`,
      );
      setRowAction(null);
      setRowActionReason('');
    } catch (error) {
      setToast(error instanceof Error ? error.message : `Unable to ${rowAction.action} request.`);
    } finally {
      setRowActionBusy(false);
    }
  };

  const kpis: Array<{
    id: KpiId;
    label: string;
    count: number;
    value: number;
    icon: typeof FileText;
    wrap: string;
    color: string;
  }> = [
    { id: 'total', label: 'Total Requests', count: workspace.summary.totalRequests, value: workspace.summary.totalValue, icon: FileText, wrap: 'bg-slate-100', color: 'text-slate-600' },
    { id: 'pending', label: listMode === 'inbox' ? 'Awaiting my approval' : 'Pending Approval', count: workspace.summary.pendingApproval, value: workspace.summary.pendingValue, icon: Clock3, wrap: 'bg-orange-50', color: 'text-orange-500' },
    { id: 'returned', label: 'Returned', count: workspace.summary.returned, value: workspace.summary.returnedValue, icon: RotateCcw, wrap: 'bg-violet-50', color: 'text-violet-600' },
    { id: 'approved', label: 'Approved', count: workspace.summary.approved, value: workspace.summary.approvedValue, icon: CheckCircle2, wrap: 'bg-emerald-50', color: 'text-emerald-600' },
    { id: 'ready', label: 'Ready for Treasury', count: workspace.summary.readyForTreasury, value: workspace.summary.readyValue, icon: Building2, wrap: 'bg-teal-50', color: 'text-teal-600' },
    { id: 'progress', label: 'Payment in Progress', count: workspace.summary.inProgress, value: workspace.summary.inProgressValue, icon: CreditCard, wrap: 'bg-blue-50', color: 'text-[#008FD5]' },
    { id: 'paid', label: 'Paid This Month', count: workspace.summary.paidThisMonth, value: workspace.summary.paidValue, icon: CalendarDays, wrap: 'bg-emerald-50', color: 'text-emerald-600' },
    { id: 'rejected', label: 'Rejected', count: workspace.summary.rejected, value: workspace.summary.rejectedValue, icon: XCircle, wrap: 'bg-rose-50', color: 'text-rose-600' },
  ];

  const selectKpi = (kpiId: KpiId) => {
    setDetailFocus(kpiId);
    setStatusFilter('All');
    if (kpiId === 'total') setTab('all');
    else if (kpiId === 'pending') setTab(listMode === 'approved' ? 'all' : 'pending');
    else if (kpiId === 'returned') setTab('returned');
    else if (kpiId === 'approved') setTab('approved');
    else if (kpiId === 'ready') setTab('ready');
    else if (kpiId === 'progress') setTab(listMode === 'inbox' ? 'all' : 'retirement');
    else if (kpiId === 'paid') setTab('paid');
    else if (kpiId === 'rejected') setTab('rejected');
    window.requestAnimationFrame(() => {
      document.getElementById('payment-requests-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const tabs: Array<{ id: TabId; label: string; count?: number }> = (
    [
      { id: 'all' as TabId, label: listMode === 'approved' ? 'All (excl. pending)' : 'All Requests', count: workspace.tabCounts.all },
      ...(listMode === 'inbox' ? [] : listMode === 'team' ? [
        { id: 'drafts' as TabId, label: 'Drafts', count: workspace.tabCounts.drafts },
      ] : [
        { id: 'mine' as TabId, label: 'My Requests', count: workspace.tabCounts.mine },
        { id: 'drafts' as TabId, label: 'Drafts', count: workspace.tabCounts.drafts },
      ]),
      ...(listMode === 'approved' ? [] : [
        { id: 'pending' as TabId, label: 'Pending Approval', count: workspace.tabCounts.pending },
      ]),
      { id: 'returned' as TabId, label: 'Returned', count: workspace.tabCounts.returned },
      { id: 'approved' as TabId, label: 'Approved', count: workspace.tabCounts.approved },
      { id: 'ready' as TabId, label: 'Ready for Treasury', count: workspace.tabCounts.ready },
      { id: 'retirement' as TabId, label: 'Retirement', count: workspace.tabCounts.retirement },
      { id: 'paid' as TabId, label: 'Paid', count: workspace.tabCounts.paid },
      { id: 'rejected' as TabId, label: 'Rejected', count: workspace.tabCounts.rejected },
    ] as Array<{ id: TabId; label: string; count?: number }>
  ).filter((item) => {
    if (listMode === 'inbox') return item.id === 'pending';
    return true;
  });

  const visibleKpis = listMode === 'inbox' ? kpis.filter((kpi) => kpi.id === 'pending') : kpis;

  return (
    <PageFrame>
      <header className="flex flex-col gap-3 overflow-visible rounded-2xl border border-slate-200/80 bg-white p-3 shadow-sm lg:flex-row lg:items-center lg:justify-between lg:p-5">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 lg:text-[28px]">
            {listMode === 'inbox'
              ? 'My Approval Inbox'
              : listMode === 'mine'
                ? 'My Requests'
                : listMode === 'team'
                  ? 'Team Payments'
                  : listMode === 'approved'
                    ? 'Payment Requests'
                    : 'Payment Requests'}
          </h1>
          <p className="mt-1 max-w-3xl text-xs text-slate-500 lg:text-sm">
            {listMode === 'inbox'
              ? 'Only payments waiting for your approval. Click a card or row to open the request.'
              : listMode === 'mine'
                ? 'Payment requests you raised — drafts, pending, returned, approved and completed.'
                : listMode === 'team'
                  ? 'Payment status for employees who report to you. View only — you cannot pay or process these requests here.'
                  : listMode === 'approved'
                    ? 'Approved and in-progress payments. Use Payment Type to filter Cash Advance, Supplier Invoice, or Expense.'
                    : 'Create, submit, track and manage payment requests through the full approval lifecycle.'}
          </p>
          {listMode !== 'inbox' && listMode !== 'team' ? (
            <p className="mt-1 hidden text-xs font-medium text-slate-400 xl:block">
              Enabled types: Cash Advance Payment · Supplier Invoice Payment · Expense Payment
            </p>
          ) : listMode === 'team' && typeof workspace.viewer?.teamReportCount === 'number' ? (
            <p className="mt-1 text-xs font-medium text-slate-500">
              {workspace.viewer.teamReportCount
                ? `${workspace.viewer.teamReportCount} employee${workspace.viewer.teamReportCount === 1 ? '' : 's'} report to you.`
                : 'No employees currently report to you in HRIS.'}
            </p>
          ) : null}
        </div>
        {listMode === 'inbox' || listMode === 'team' ? (
          <ActionToolbar>
            {listMode === 'team' ? (
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600">
                <Users className="h-3.5 w-3.5" />
                View only
              </span>
            ) : (
              <Link
                href="/finance/approvals/payments"
                className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                View approved payments
                <ArrowRight className="h-4 w-4" />
              </Link>
            )}
            <button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-60">
              <RefreshCcw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </ActionToolbar>
        ) : (
          <ActionToolbar className="relative z-20 shrink-0 overflow-visible">
          <div className="relative">
            <button
              type="button"
              onClick={() => setTypeMenuOpen((open) => !open)}
              className="inline-flex items-center gap-2 rounded-xl bg-[#008FD5] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#007bb8]"
            >
              <Plus className="h-4 w-4" />
              <span className="sm:hidden">New</span>
              <span className="hidden sm:inline">New Payment Request</span>
              <ChevronDown className="h-4 w-4" />
            </button>
            {typeMenuOpen ? (
              <div className="absolute left-0 z-50 mt-1 w-72 max-w-[calc(100vw-2.5rem)] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg lg:left-auto lg:right-0">
                <button type="button" onClick={() => openComposer('Cash Advance Payment')} className="flex w-full items-start gap-2 px-3 py-2.5 text-left hover:bg-slate-50">
                  <CreditCard className="mt-0.5 h-4 w-4 shrink-0 text-[#008FD5]" />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-slate-900">Cash Advance Payment</span>
                    <span className="block text-xs text-slate-500">Employee advance before activity</span>
                  </span>
                </button>
                <button type="button" onClick={() => openComposer('Supplier Invoice Payment')} className="flex w-full items-start gap-2 border-t border-slate-100 px-3 py-2.5 text-left hover:bg-slate-50">
                  <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-[#008FD5]" />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-slate-900">Supplier Invoice Payment</span>
                    <span className="block text-xs text-slate-500">Pay supplier against a purchase order</span>
                  </span>
                </button>
                <button type="button" onClick={() => openComposer('Expense Payment')} className="flex w-full items-start gap-2 border-t border-slate-100 px-3 py-2.5 text-left hover:bg-slate-50">
                  <Wallet className="mt-0.5 h-4 w-4 shrink-0 text-[#008FD5]" />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-slate-900">Expense Payment</span>
                    <span className="block text-xs text-slate-500">Utility, LAWMA, rent and other bills without a PO</span>
                  </span>
                </button>
              </div>
            ) : null}
          </div>
          <button type="button" className="hidden items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 sm:inline-flex">
            <Upload className="h-4 w-4" />
            Import from Sage X3
          </button>
          <button
            type="button"
            onClick={exportFilteredRows}
            title={`Export ${filteredRows.length} row(s) to Excel`}
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50"
          >
            <Download className="h-4 w-4" />
          </button>
          <button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-60">
            <RefreshCcw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          </ActionToolbar>
        )}
      </header>

      {toast ? <div className="rounded-xl border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-900">{toast}</div> : null}

      <div className="flex gap-2 overflow-x-auto pb-1 2xl:grid 2xl:grid-cols-4 2xl:overflow-visible">
        {visibleKpis.map((kpi) => {
          const active = detailFocus === kpi.id;
          return (
            <button
              key={kpi.id}
              type="button"
              onClick={() => selectKpi(kpi.id)}
              className={`min-w-[158px] shrink-0 cursor-pointer rounded-2xl border bg-white p-3 text-left shadow-sm transition hover:border-[#008FD5] hover:bg-[#EAF6FF] hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008FD5]/40 2xl:min-w-0 ${
                active ? 'border-[#008FD5] ring-2 ring-[#008FD5]/20' : 'border-slate-200/80'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-slate-500">{kpi.label}</p>
                <span className={`inline-flex h-7 w-7 items-center justify-center rounded-lg ${kpi.wrap}`}>
                  <kpi.icon className={`h-3.5 w-3.5 ${kpi.color}`} />
                </span>
              </div>
              <p className="mt-1.5 text-xl font-semibold tabular-nums text-slate-900 2xl:text-2xl">{kpi.count}</p>
              <p className="mt-0.5 text-[11px] font-medium text-slate-500">{moneyCompact(kpi.value)}</p>
            </button>
          );
        })}
      </div>

      <section id="payment-requests-list" className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        {detailFocus ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-[#EAF6FF] px-4 py-2.5">
            <p className="text-xs font-semibold text-[#0369A1]">
              Showing {kpis.find((item) => item.id === detailFocus)?.label || 'selected'} details
              <span className="ml-1 font-medium opacity-80">· {filteredRows.length} request{filteredRows.length === 1 ? '' : 's'}</span>
            </p>
            <button
              type="button"
              onClick={() => setDetailFocus(null)}
              className="rounded-lg border border-[#93C5FD] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0369A1] hover:bg-[#F0F9FF]"
            >
              Clear card filter
            </button>
          </div>
        ) : null}
        {searchAcrossStatuses ? (
          <div className="border-b border-sky-100 bg-sky-50 px-4 py-2 text-xs font-medium text-sky-900">
            Search is looking through every status, including pending and paid
            {headerFilterCount ? '. A column filter is still applied.' : '.'}
          </div>
        ) : null}
        <div className="flex gap-1 overflow-x-auto border-b border-slate-100 px-3 pt-3">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setDetailFocus(null);
                setTab(item.id);
              }}
              className={`whitespace-nowrap rounded-t-lg px-3 py-2 text-xs font-semibold ${
                !detailFocus && tab === item.id ? 'bg-[#EAF6FF] text-[#008FD5]' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              {item.label}
              {item.count ? <span className="ml-1 text-[10px] opacity-80">({item.count})</span> : null}
            </button>
          ))}
        </div>

        <FilterToolbar>
          <select
            value={paymentTypeFilter}
            onChange={(event) => setPaymentTypeFilter(event.target.value as 'All' | PaymentRequestType)}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs md:w-auto"
          >
            <option value="All">Payment Type</option>
            <option value="Cash Advance Payment">Cash Advance Payment</option>
            <option value="Supplier Invoice Payment">Supplier Invoice Payment</option>
            <option value="Expense Payment">Expense Payment</option>
          </select>
          <select
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs md:w-auto"
          >
            <option value="All">Status</option>
            {filterOptions.statuses.map((status) => (
              <option key={status} value={status}>{status}</option>
            ))}
          </select>
          <select
            value={departmentFilter}
            onChange={(event) => setDepartmentFilter(event.target.value)}
            className="hidden rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs sm:block md:w-auto"
          >
            <option value="All">Department</option>
            {filterOptions.departments.map((department) => (
              <option key={department} value={department}>{department}</option>
            ))}
          </select>
          <select
            value={projectFilter}
            onChange={(event) => setProjectFilter(event.target.value)}
            className="hidden rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs lg:block md:w-auto"
          >
            <option value="All">Project</option>
            {filterOptions.projects.map((project) => (
              <option key={project} value={project}>{project}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setMoreFiltersOpen((open) => !open)}
            className={`inline-flex w-full items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-semibold md:w-auto ${
              moreFiltersOpen || currencyFilter !== 'All' || approverFilter !== 'All' || locationFilter !== 'All' || submittedFrom || submittedTo
                ? 'border-[#93C5FD] bg-[#EAF6FF] text-[#0369A1]'
                : 'border-slate-200 text-slate-600'
            }`}
          >
            <Filter className="h-3.5 w-3.5" />
            More Filters
          </button>
          <div className="relative w-full min-w-0 md:ml-auto md:max-w-xs md:flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search request no., vendor, description…"
              className="h-9 w-full min-w-0 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs outline-none focus:bg-white focus:ring-2 focus:ring-[#DBEAFE]"
            />
          </div>
          <button
            type="button"
            onClick={clearListFilters}
            title="Clear filters"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50"
          >
            <Settings2 className="h-4 w-4" />
          </button>
        </FilterToolbar>

        {moreFiltersOpen ? (
          <div className="flex flex-wrap gap-2 border-b border-slate-100 bg-slate-50/70 px-3 py-3">
            <select
              value={departmentFilter}
              onChange={(event) => setDepartmentFilter(event.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs sm:hidden"
            >
              <option value="All">Department</option>
              {filterOptions.departments.map((department) => (
                <option key={`m-${department}`} value={department}>{department}</option>
              ))}
            </select>
            <select
              value={projectFilter}
              onChange={(event) => setProjectFilter(event.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs lg:hidden"
            >
              <option value="All">Project</option>
              {filterOptions.projects.map((project) => (
                <option key={`m-${project}`} value={project}>{project}</option>
              ))}
            </select>
            <select
              value={currencyFilter}
              onChange={(event) => setCurrencyFilter(event.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
            >
              <option value="All">Currency</option>
              {filterOptions.currencies.map((currency) => (
                <option key={currency} value={currency}>{currency}</option>
              ))}
            </select>
            <select
              value={approverFilter}
              onChange={(event) => setApproverFilter(event.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
            >
              <option value="All">Approver</option>
              {filterOptions.approvers.map((approver) => (
                <option key={approver} value={approver}>{approver}</option>
              ))}
            </select>
            <select
              value={locationFilter}
              onChange={(event) => setLocationFilter(event.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
            >
              <option value="All">Location</option>
              {filterOptions.locations.map((location) => (
                <option key={location} value={location}>{location}</option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600">
              <span className="font-semibold whitespace-nowrap">Submitted from</span>
              <input
                type="date"
                value={submittedFrom}
                max={submittedTo || undefined}
                onChange={(event) => setSubmittedFrom(event.target.value)}
                className="rounded border-0 bg-transparent py-0.5 text-xs text-slate-800 outline-none"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600">
              <span className="font-semibold whitespace-nowrap">Submitted to</span>
              <input
                type="date"
                value={submittedTo}
                min={submittedFrom || undefined}
                onChange={(event) => setSubmittedTo(event.target.value)}
                className="rounded border-0 bg-transparent py-0.5 text-xs text-slate-800 outline-none"
              />
            </label>
            {activeFilterCount ? (
              <button
                type="button"
                onClick={clearListFilters}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                Clear filters ({activeFilterCount})
              </button>
            ) : null}
          </div>
        ) : null}

        {(sortKey || headerFilterCount) ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-3 py-1.5">
            <p className="text-[11px] font-medium text-slate-600">
              {sortKey ? `Sorted by ${PAYMENT_COLUMN_LABELS[sortKey]} (${
                isNumericColumn(sortKey)
                  ? (sortDir === 'asc' ? 'low → high' : 'high → low')
                  : isDateColumn(sortKey)
                    ? (sortDir === 'asc' ? 'oldest → newest' : 'newest → oldest')
                    : (sortDir === 'asc' ? 'A→Z' : 'Z→A')
              })` : 'Column filters on'}
              {headerFilterCount ? ` · ${headerFilterCount} header filter${headerFilterCount === 1 ? '' : 's'}` : ''}
              <span className="text-slate-400"> · Click a column title to sort, arrow to filter</span>
            </p>
            <button
              type="button"
              onClick={() => {
                setHeaderFilters({});
                setSortKey(null);
                setSortDir('asc');
              }}
              className="rounded-md px-2 py-0.5 text-[11px] font-semibold text-[#0369A1] hover:bg-white"
            >
              Clear header sort/filter
            </button>
          </div>
        ) : (
          <p className="hidden border-b border-slate-100 px-3 py-1.5 text-[11px] text-slate-400 lg:block">
            Click any column title to sort. Use the arrow beside it to filter that field.
          </p>
        )}

        <MobileCardList>
          {filteredRows.length ? pageRows.map((row) => {
            const showApproveActions = canApproveRow(row.requestId);
            const showEditReturned = canEditReturnedRow(row.requestId);
            const showCancelOwn = canCancelOwnRow(row.requestId);
            const showSendReminder = canRemindRow(row);
            return (
              <article
                key={`card-${row.requestId}`}
                className="cursor-pointer rounded-xl border border-slate-200 bg-white p-3 shadow-sm hover:border-[#008FD5] hover:bg-[#EAF6FF]"
                onClick={(event) => {
                  if ((event.target as HTMLElement).closest('a, button')) return;
                  openRequest(row.requestId);
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link href={requestHref(row.requestId)} onClick={rememberListReturn} className="text-sm font-semibold text-[#008FD5] hover:underline">
                      {row.requestNumber}
                    </Link>
                    <p className="mt-0.5 truncate text-xs text-slate-500">{row.paymentType}</p>
                    {(row.attachments || []).filter((file) => file.kind !== 'payment-evidence' && file.kind !== 'retirement-evidence').length ? (
                      <p className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500">
                        <Paperclip className="h-3 w-3" />
                        {(row.attachments || []).filter((file) => file.kind !== 'payment-evidence' && file.kind !== 'retirement-evidence').length} supporting doc(s)
                      </p>
                    ) : null}
                  </div>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${statusTone(row.status)}`}>{row.status}</span>
                </div>
                    <p className="mt-2 truncate text-sm font-medium text-slate-800">{row.beneficiaryName || '—'}</p>
                    {listMode === 'team' ? (
                      <p className="mt-0.5 truncate text-xs text-slate-500">
                        {row.requesterName || row.requesterCode}{row.department ? ` · ${row.department}` : ''}
                      </p>
                    ) : null}
                <p className="mt-0.5 truncate text-xs text-slate-500">
                  {row.department || '—'} · {formatPaymentProjectLabel(row.projectCode)}
                </p>
                <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{row.description || row.title}</p>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
                  <div>
                    <p className="text-sm font-semibold tabular-nums text-slate-900">{moneyFull(row.netAmount, row.currencyCode)}</p>
                    <p className="text-[10px] text-slate-400">{row.currentApproverName || row.currentStage || '—'}</p>
                  </div>
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {showApproveActions ? (
                      <>
                        <button type="button" onClick={() => openChat(row)} className="rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-800">Comment</button>
                        <button type="button" disabled={busy || rowActionBusy} onClick={() => openRowAction(row, 'approve')} className="rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white disabled:opacity-50">Approve</button>
                        <button type="button" disabled={busy || rowActionBusy} onClick={() => openRowAction(row, 'return')} className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-800 disabled:opacity-50">Return</button>
                        <button type="button" disabled={busy || rowActionBusy} onClick={() => openRowAction(row, 'reject')} className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 disabled:opacity-50">Reject</button>
                      </>
                    ) : showEditReturned || showCancelOwn ? (
                      <>
                        {showEditReturned ? (
                          <button type="button" disabled={busy} onClick={() => openEditReturned(row)} className="rounded-lg bg-[#008FD5] px-2 py-1 text-[11px] font-semibold text-white disabled:opacity-50">
                            {editActionLabel(row.status)}
                          </button>
                        ) : null}
                        {showCancelOwn ? (
                          <button type="button" disabled={busy || rowActionBusy} onClick={() => void cancelOwnRequest(row)} className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 disabled:opacity-50">
                            Cancel
                          </button>
                        ) : null}
                      </>
                    ) : showSendReminder ? (
                      <>
                        <button type="button" onClick={() => openChat(row)} className="rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-800">Comment</button>
                        <button type="button" disabled={busy || rowActionBusy} onClick={() => void sendReminder(row)} className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-800 disabled:opacity-50">
                          <Send className="h-3 w-3" /> Remind
                        </button>
                      </>
                    ) : (
                      <Link href={requestHref(row.requestId)} onClick={rememberListReturn} className="text-[11px] font-semibold text-[#008FD5] hover:underline">View</Link>
                    )}
                  </div>
                </div>
              </article>
            );
          }) : (
            <div className="rounded-xl border border-dashed border-slate-200 px-4 py-10 text-center">
              <Inbox className="mx-auto h-8 w-8 text-slate-300" />
              <p className="mt-2 text-sm font-semibold text-slate-800">
                {listMode === 'team'
                  ? (workspace.viewer?.teamReportCount ? 'No team payment requests yet' : 'No direct reports')
                  : query.trim() ? 'No payments match that search' : 'No payment requests yet'}
              </p>
              {listMode === 'team' ? (
                <p className="mt-1 text-sm text-slate-500">
                  {workspace.viewer?.teamReportCount
                    ? 'When your employees raise cash advances or supplier payments, their status will appear here.'
                    : 'Team Payments lists employees who report to you in HRIS. Ask HR to confirm reporting lines if this looks wrong.'}
                </p>
              ) : null}
            </div>
          )}
        </MobileCardList>

        <DesktopOnlyTable>
          <ScrollTable minWidth={showFxColumn ? 1180 : 1060} maxHeight="min(58vh, 640px)">
            <table className="w-full border-separate border-spacing-0 text-left text-xs [&_td]:border-b [&_td]:border-slate-100 [&_th]:border-b [&_th]:border-slate-200">
            <thead className="text-slate-500">
              <tr>
                {renderColumnHeader('requestNumber', 'Request No.', 'sticky left-0 top-0 z-30 bg-slate-50 shadow-[1px_0_0_#e2e8f0]')}
                {renderColumnHeader('paymentType', 'Payment Type', 'sticky top-0 z-20 bg-slate-50')}
                {renderColumnHeader('beneficiary', 'Beneficiary', 'sticky top-0 z-20 bg-slate-50')}
                {renderColumnHeader('description', 'Description', 'sticky top-0 z-20 hidden bg-slate-50 2xl:table-cell')}
                {renderColumnHeader('grossAmount', 'Gross Amount', 'sticky top-0 z-20 bg-slate-50 text-right', 'right')}
                {renderColumnHeader('netAmount', 'Net Amount', 'sticky top-0 z-20 bg-slate-50 text-right', 'right')}
                {showFxColumn ? renderColumnHeader('amountNgn', 'Amount (NGN)', 'sticky top-0 z-20 bg-slate-50 text-right', 'right') : null}
                {renderColumnHeader('currency', 'Currency', 'sticky top-0 z-20 hidden bg-slate-50 2xl:table-cell')}
                {renderColumnHeader('department', 'Department', 'sticky top-0 z-20 bg-slate-50')}
                {renderColumnHeader('project', 'Project', 'sticky top-0 z-20 bg-slate-50')}
                {renderColumnHeader('submitted', 'Submitted', 'sticky top-0 z-20 bg-slate-50')}
                {renderColumnHeader('currentStage', 'Current Stage', 'sticky top-0 z-20 hidden bg-slate-50 2xl:table-cell')}
                {renderColumnHeader('approver', 'Approver', 'sticky top-0 z-20 hidden bg-slate-50 2xl:table-cell')}
                {renderColumnHeader('status', 'Status', 'sticky top-0 z-20 bg-slate-50')}
                <th className="sticky right-0 top-0 z-30 whitespace-nowrap bg-slate-50 px-2.5 py-2 font-semibold shadow-[-1px_0_0_#e2e8f0]">Action</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.length ? pageRows.map((row) => {
                const TypeIcon = typeIcon(row.paymentType);
                const foreign = isForeignCurrency(row.currencyCode);
                const fxRate = rowFxRate(row);
                const fxDate = rowFxRateDate(row);
                const showApproveActions = canApproveRow(row.requestId);
                const showEditReturned = canEditReturnedRow(row.requestId);
                const showCancelOwn = canCancelOwnRow(row.requestId);
                const showSendReminder = canRemindRow(row);
                return (
                  <tr
                    key={row.requestId}
                    className="group cursor-pointer hover:bg-[#EAF6FF]"
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest('a, button, input')) return;
                      openRequest(row.requestId);
                    }}
                  >
                    <td className="sticky left-0 z-10 bg-white px-2.5 py-2 shadow-[1px_0_0_#e2e8f0] group-hover:bg-[#EAF6FF]">
                      <div className="flex flex-col gap-0.5">
                        <Link href={requestHref(row.requestId)} onClick={rememberListReturn} className="font-semibold text-[#008FD5] hover:underline">
                          {row.requestNumber}
                        </Link>
                        {(row.attachments || []).filter((file) => file.kind !== 'payment-evidence' && file.kind !== 'retirement-evidence').length ? (
                          <Link
                            href={requestHref(row.requestId)} onClick={rememberListReturn}
                            className="inline-flex w-fit items-center gap-1 text-[10px] font-semibold text-slate-500 hover:text-[#008FD5]"
                            title="View supporting documents"
                          >
                            <Paperclip className="h-3 w-3" />
                            {(row.attachments || []).filter((file) => file.kind !== 'payment-evidence' && file.kind !== 'retirement-evidence').length} doc(s)
                          </Link>
                        ) : null}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-2">
                      <span className="inline-flex max-w-[150px] items-center gap-1.5 truncate">
                          <TypeIcon className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          <span className="truncate">{row.paymentType.replace(/ Payment$/i, '')}</span>
                      </span>
                    </td>
                    <td className="max-w-[140px] truncate px-2.5 py-2 text-slate-700">{row.beneficiaryName || '—'}</td>
                    <td className="hidden max-w-[200px] truncate px-2.5 py-2 text-slate-600 2xl:table-cell">{row.description || row.title}</td>
                    <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">{moneyFull(row.grossAmount, row.currencyCode)}</td>
                    <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums font-semibold">{moneyFull(row.netAmount, row.currencyCode)}</td>
                    {showFxColumn ? (
                      <td className="whitespace-nowrap px-2.5 py-2 text-right">
                        {foreign ? (
                          <div>
                            <div className="tabular-nums font-semibold text-slate-800">{moneyNgn(rowAmountNgn(row))}</div>
                            {fxRate ? (
                              <div className="mt-0.5 text-[10px] font-medium text-slate-500">
                                Rate {Number(fxRate).toLocaleString('en-NG', { maximumFractionDigits: 6 })}
                                {fxDate ? ` · ${fxDate}` : ''}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    ) : null}
                    <td className="hidden px-2.5 py-2 2xl:table-cell">{row.currencyCode}</td>
                    <td className="max-w-[120px] truncate px-2.5 py-2">{row.department || '—'}</td>
                    <td className="max-w-[110px] truncate px-2.5 py-2 font-medium text-slate-700" title={formatPaymentProjectLabel(row.projectCode)}>
                      {formatPaymentProjectLabel(row.projectCode)}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-2">{fmtDateTime(row.submittedAt || row.createdAt)}</td>
                    <td className="hidden px-2.5 py-2 2xl:table-cell">
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">{row.currentStage}</span>
                    </td>
                    <td className="hidden max-w-[120px] truncate px-2.5 py-2 2xl:table-cell">{row.currentApproverName || '—'}</td>
                    <td className="whitespace-nowrap px-2.5 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${statusTone(row.status)}`}>{row.status}</span>
                    </td>
                    <td className="sticky right-0 z-10 bg-white px-2.5 py-2 shadow-[-1px_0_0_#e2e8f0] group-hover:bg-[#EAF6FF]">
                      {showApproveActions ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openChat(row)}
                            className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-800 hover:bg-sky-100"
                          >
                            <MessageSquare className="h-3 w-3" />
                            Comment
                          </button>
                          <button
                            type="button"
                            disabled={busy || rowActionBusy}
                            onClick={() => openRowAction(row, 'approve')}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={busy || rowActionBusy}
                            onClick={() => openRowAction(row, 'return')}
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Return
                          </button>
                          <button
                            type="button"
                            disabled={busy || rowActionBusy}
                            onClick={() => openRowAction(row, 'reject')}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                          >
                            <XCircle className="h-3 w-3" />
                            Reject
                          </button>
                        </div>
                      ) : showEditReturned || showCancelOwn ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {showEditReturned ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => openEditReturned(row)}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#008FD5] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#007bb8] disabled:opacity-50"
                            >
                              <RotateCcw className="h-3 w-3" />
                              {editActionLabel(row.status)}
                            </button>
                          ) : null}
                          {showCancelOwn ? (
                            <button
                              type="button"
                              disabled={busy || rowActionBusy}
                              onClick={() => void cancelOwnRequest(row)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                            >
                              <XCircle className="h-3 w-3" />
                              Cancel
                            </button>
                          ) : null}
                          <Link
                            href={requestHref(row.requestId)} onClick={rememberListReturn}
                            className="text-[11px] font-semibold text-[#008FD5] hover:underline"
                          >
                            View
                          </Link>
                        </div>
                      ) : showSendReminder ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openChat(row)}
                            className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-800 hover:bg-sky-100"
                          >
                            <MessageSquare className="h-3 w-3" />
                            Comment
                          </button>
                          <button
                            type="button"
                            disabled={busy || rowActionBusy}
                            onClick={() => void sendReminder(row)}
                            className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-800 hover:bg-sky-100 disabled:opacity-50"
                          >
                            <Send className="h-3 w-3" />
                            Send reminder
                          </button>
                          <Link
                            href={requestHref(row.requestId)} onClick={rememberListReturn}
                            className="text-[11px] font-semibold text-[#008FD5] hover:underline"
                          >
                            View
                          </Link>
                        </div>
                      ) : (
                        <Link
                          href={requestHref(row.requestId)} onClick={rememberListReturn}
                          className="text-[11px] font-semibold text-[#008FD5] hover:underline"
                        >
                          View
                        </Link>
                      )}
                    </td>
                  </tr>
                );
              }) : (
                <tr>
                  <td colSpan={showFxColumn ? 15 : 14} className="px-3 py-16 text-center">
                    <Inbox className="mx-auto h-10 w-10 text-slate-300" />
                    <p className="mt-3 text-sm font-semibold text-slate-800">
                      {listMode === 'team'
                        ? (workspace.viewer?.teamReportCount ? 'No team payment requests yet' : 'No direct reports')
                        : query.trim() ? 'No payments match that search' : 'No payment requests yet'}
                    </p>
                    <p className="mt-1 text-sm text-slate-500">
                      {listMode === 'team'
                        ? (workspace.viewer?.teamReportCount
                          ? 'When your employees raise cash advances or supplier payments, their status will appear here.'
                          : 'Team Payments lists employees who report to you in HRIS. Ask HR to confirm reporting lines if this looks wrong.')
                        : 'Create a Cash Advance, Supplier Invoice, or Expense payment request to begin the approval lifecycle.'}
                    </p>
                    {listMode === 'team' ? null : (
                      <button
                        type="button"
                        onClick={() => openComposer('Cash Advance Payment')}
                        className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[#008FD5] px-3.5 py-2 text-xs font-semibold text-white"
                      >
                        New Payment Request <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          </ScrollTable>
        </DesktopOnlyTable>
        <FinanceListPagination
          page={page}
          pageSize={pageSize}
          total={filteredRows.length}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      </section>

      <div className="flex flex-wrap gap-2 text-xs">
        <Link href="/finance/approvals/inbox" className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-600 hover:border-[#008FD5]/40">
          My Approval Inbox
        </Link>
        <Link href="/finance/approvals/payments" className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-600 hover:border-[#008FD5]/40">
          Payment Requests
        </Link>
        <Link href="/finance/approvals/my-requests" className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-600 hover:border-[#008FD5]/40">
          My Requests
        </Link>
        <Link href="/finance/approvals/team-payments" className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-600 hover:border-[#008FD5]/40">
          Team Payments
        </Link>
        {!selfServiceMode ? (
          <Link href="/finance/approvals/treasury" className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-600 hover:border-[#008FD5]/40">
            <Wallet className="h-3.5 w-3.5" /> Treasury Operations
          </Link>
        ) : null}
      </div>

      {composerOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 p-0 sm:items-center sm:p-4">
                <div className="flex max-h-[min(92vh,100dvh)] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:max-h-[92vh] sm:rounded-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-3 sm:px-5 sm:py-4">
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-[0.12em] text-[#008FD5]">
                  {editingRequestId
                    ? (editingIsDraft
                      ? 'Edit draft request'
                      : editingIsPending
                        ? 'Edit pending request'
                        : 'Edit returned request')
                    : 'New payment request'}
                </p>
                <h2 className="mt-1 text-base font-semibold text-slate-900 sm:text-lg">
                  {editingRequestId ? `${editingRequestNumber} · ${composerType}` : composerType}
                </h2>
                {editingRequestId ? (
                  <p className={`mt-1 text-xs ${editingIsDraft ? 'text-slate-600' : editingIsPending ? 'text-sky-700' : 'text-violet-700'}`}>
                    {editingIsDraft
                      ? 'Update the details below, save as draft, or submit for approval.'
                      : editingIsPending
                        ? 'No approver has acted yet. Update the details and keep this request in the approval queue from stage 1.'
                        : 'Correct the details below and resend into the approval workflow.'}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => {
                  setComposerOpen(false);
                  setEditingRequestId(null);
                  setEditingRequestNumber('');
                  setEditingIsDraft(false);
                  setEditingIsPending(false);
                  setExistingAttachments([]);
                }}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="min-w-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 sm:px-5 sm:py-4">
              {formErrors.length ? (
                <div className="rounded-xl border border-rose-100 bg-rose-50 px-3 py-2 text-sm text-rose-800">
                  <p className="mb-1 font-semibold">Unable to submit</p>
                  <ul className="list-disc space-y-1 pl-4">
                    {formErrors.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                </div>
              ) : null}
              {composerType === 'Cash Advance Payment' && eligibility?.blocked ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-950">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <div>
                      <p className="font-semibold">New cash advance blocked</p>
                      <p className="mt-1">{eligibility.message}</p>
                      {eligibility.outstanding[0] ? (
                        <p className="mt-1 text-xs text-amber-800">
                          Outstanding: {eligibility.outstanding[0].requestNumber} · {eligibility.outstanding[0].status} · {eligibility.outstanding[0].title}
                        </p>
                      ) : null}
                      {!selfServiceMode ? (
                        <Link href="/finance/approvals/advance-retirement" className="mt-2 inline-flex text-xs font-semibold text-[#008FD5] hover:underline">
                          Open Cash Advance Controls (CFO)
                        </Link>
                      ) : (
                        <p className="mt-2 text-xs text-amber-800">Contact Finance / CFO to retire, cancel, or waive the outstanding advance.</p>
                      )}
                    </div>
                  </div>
                </div>
              ) : null}
              {composerType === 'Cash Advance Payment' && eligibility && !eligibility.blocked && eligibility.outstandingCount > 0 ? (
                <div className="rounded-xl border border-emerald-100 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
                  {eligibility.message}
                </div>
              ) : null}
              <div className="rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  {composerType === 'Cash Advance Payment' ? 'Raised by' : 'Requested by'}
                </p>
                <p className="mt-1 text-sm font-semibold text-slate-900">
                  {signedInRequester?.name || 'Signed-in user'}
                </p>
                <p className="mt-0.5 text-xs text-slate-600">
                  {[
                    signedInRequester?.employeeCode,
                    signedInRequester?.jobTitle,
                    signedInRequester?.department,
                  ].filter(Boolean).join(' · ') || 'Loaded from your signed-in account'}
                </p>
                {composerType === 'Cash Advance Payment' ? (
                  <p className="mt-1.5 text-[11px] text-slate-500">
                    Approval routing follows the selected employee’s reporting manager
                    {firstApproverPreview ? `: ${firstApproverPreview}` : '.'}
                  </p>
                ) : firstApproverPreview ? (
                  <p className="mt-1.5 text-[11px] text-slate-500">
                    First approver: <span className="font-semibold text-slate-700">{firstApproverPreview}</span>
                  </p>
                ) : null}
              </div>
              {composerType === 'Cash Advance Payment' ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="relative block text-sm">
                      <span className="mb-1 block font-medium text-slate-700">Employee *</span>
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                        <input
                          value={employeeSearch}
                          onChange={(e) => {
                            setEmployeeSearch(e.target.value);
                            setEmployeePickerOpen(true);
                            setForm((prev) => ({ ...prev, employeeName: e.target.value, employeeCode: '' }));
                            setEligibility(null);
                          }}
                          onFocus={() => setEmployeePickerOpen(true)}
                          onBlur={() => window.setTimeout(() => setEmployeePickerOpen(false), 150)}
                          placeholder="Search employee name or code"
                          className="w-full rounded-xl border border-slate-200 py-2.5 pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]"
                          autoComplete="off"
                          inputMode="search"
                        />
                      </div>
                      {employeePickerOpen ? (
                        <div className="absolute z-30 mt-1 max-h-52 w-full overflow-auto rounded-xl border border-slate-200 bg-white shadow-lg">
                          {filteredEmployees.length ? filteredEmployees.map((employee) => (
                            <button
                              key={employee.employeeCode}
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => selectEmployee(employee)}
                              className="block w-full px-3 py-2.5 text-left hover:bg-slate-50"
                            >
                              <span className="block text-sm font-semibold text-slate-900">{employee.fullName}</span>
                              <span className="block text-xs text-slate-500">{employee.employeeCode} · {employee.department || 'No department'}</span>
                            </button>
                          )) : (
                            <p className="px-3 py-3 text-xs text-slate-500">No employees match that search.</p>
                          )}
                        </div>
                      ) : null}
                    </label>
                    <label className="block text-sm">
                      <span className="mb-1 block font-medium text-slate-700">Employee code</span>
                      <input value={form.employeeCode} readOnly className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-600" />
                    </label>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <SearchableSelect
                      label="Department"
                      required
                      value={form.department}
                      placeholder="Search department"
                      options={(lookups?.departments || []).concat(
                        form.department && !(lookups?.departments || []).includes(form.department) ? [form.department] : [],
                      ).map((item) => ({ value: item, label: item }))}
                      onChange={(value) => setForm((prev) => ({ ...prev, department: value, costCentre: prev.costCentre || value }))}
                    />
                    <SearchableSelect
                      label="Cost Centre"
                      required
                      value={form.costCentre}
                      placeholder="Search cost centre / department"
                      options={(lookups?.departments || []).concat(
                        form.costCentre && !(lookups?.departments || []).includes(form.costCentre) ? [form.costCentre] : [],
                      ).map((item) => ({ value: item, label: item }))}
                      onChange={(value) => setForm((prev) => ({ ...prev, costCentre: value }))}
                    />
                    <SearchableSelect
                      label="Location"
                      required
                      value={form.location}
                      placeholder="Search location"
                      options={(lookups?.locations || []).concat(
                        form.location && !(lookups?.locations || []).includes(form.location) ? [form.location] : [],
                      ).map((item) => ({ value: item, label: item }))}
                      onChange={(value) => setForm((prev) => ({ ...prev, location: value }))}
                    />
                    <PaymentProjectField
                      projectCode={form.projectCode}
                      projects={lookups?.projects}
                      onChange={(value) => setForm((prev) => ({ ...prev, projectCode: value }))}
                    />
                  </div>

                  <SearchableSelect
                    label="Payment site"
                    required
                    value={form.paymentSiteCode}
                    placeholder="Search payment site"
                    options={(lookups?.paymentSites || []).map((site) => ({
                      value: site.siteCode,
                      label: `${site.siteCode} – ${site.siteName}`,
                    }))}
                    onChange={(value) => setForm((prev) => ({ ...prev, paymentSiteCode: value }))}
                  />

                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm">
                      <span className="mb-1 block font-medium text-slate-700">Amount *</span>
                      <input type="number" min="0" value={form.amount} onChange={(e) => setForm((prev) => ({ ...prev, amount: e.target.value }))} className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]" />
                    </label>
                    <SearchableSelect
                      label="Currency"
                      value={form.currencyCode}
                      placeholder="Search currency"
                      options={['NGN', 'USD', 'EUR', 'GBP'].map((item) => ({ value: item, label: item }))}
                      onChange={(value) => setForm((prev) => ({ ...prev, currencyCode: value || 'NGN' }))}
                    />
                  </div>

                  <SearchableSelect
                    label="Request title"
                    required
                    value={form.expenseCode}
                    placeholder="Search expense / request title"
                    options={(lookups?.expenseCodes || []).map((item) => ({
                      value: item.expenseCode,
                      label: item.label,
                    }))}
                    onChange={(value, option) => setForm((prev) => ({
                      ...prev,
                      expenseCode: value,
                      title: option?.label || '',
                    }))}
                  />

                  <label className="block text-sm">
                    <span className="mb-1 block font-medium text-slate-700">Request Detail</span>
                    <input
                      value={form.requestDetail}
                      onChange={(e) => setForm((prev) => ({ ...prev, requestDetail: e.target.value }))}
                      placeholder="Add more detail for this request"
                      className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]"
                    />
                  </label>

                  <label className="block text-sm">
                    <span className="mb-1 block font-medium text-slate-700">Business justification *</span>
                    <textarea value={form.businessJustification} onChange={(e) => setForm((prev) => ({ ...prev, businessJustification: e.target.value }))} rows={3} className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]" />
                  </label>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-sm font-medium text-slate-700">Supporting documents <span className="font-normal text-slate-500">(optional)</span></p>
                          <p className="mt-0.5 text-xs text-slate-500">
                            Attach a receipt, approval or other support if you have it. Cash advance can be submitted without a file.
                          </p>
                        </div>
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                          <Upload className="h-3.5 w-3.5" />
                          Add files
                          <input
                            type="file"
                            multiple
                            accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.doc,.docx,.xls,.xlsx,.csv,.txt,application/pdf,image/*"
                            className="hidden"
                            onChange={(e) => {
                              addSupportingFiles(e.target.files);
                              e.currentTarget.value = '';
                            }}
                          />
                        </label>
                      </div>
                      {existingAttachments.length ? (
                        <ul className="mt-3 space-y-1.5">
                          {existingAttachments.map((file, index) => (
                            <li key={`${file.id || file.fileName || file.originalName}-${index}`} className="flex items-center gap-2 rounded-lg border border-emerald-100 bg-emerald-50/70 px-2.5 py-2 text-xs text-slate-700">
                              <Paperclip className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                              <span className="min-w-0 flex-1 truncate font-medium">{file.originalName || file.fileName}</span>
                              <button
                                type="button"
                                onClick={() => setExistingAttachments((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                Remove
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {supportingFiles.length ? (
                        <ul className="mt-3 space-y-1.5">
                          {supportingFiles.map((file) => (
                            <li key={`${file.name}-${file.size}`} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-700">
                              <Paperclip className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                              <span className="min-w-0 flex-1 truncate font-medium">{file.name}</span>
                              <button
                                type="button"
                                onClick={() => setSupportingFiles((current) => current.filter((item) => item !== file))}
                                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                aria-label={`Remove ${file.name}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                </>
              ) : (
                <>
                  <SearchableSelect
                    label="Request title"
                    required
                    value={form.expenseCode}
                    placeholder="Search expense / request title"
                    options={(lookups?.expenseCodes || []).map((item) => ({
                      value: item.expenseCode,
                      label: item.label,
                    }))}
                    onChange={(value, option) => setForm((prev) => ({
                      ...prev,
                      expenseCode: value,
                      title: option?.label || '',
                    }))}
                  />
                  <label className="block text-sm">
                    <span className="mb-1 block font-medium text-slate-700">Request Detail</span>
                    <input
                      value={form.requestDetail}
                      onChange={(e) => setForm((prev) => ({ ...prev, requestDetail: e.target.value }))}
                      placeholder="Add more detail for this request"
                      className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]"
                    />
                  </label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm">
                      <span className="mb-1 block font-medium text-slate-700">Amount *</span>
                      <input type="number" min="0" value={form.amount} onChange={(e) => setForm((prev) => ({ ...prev, amount: e.target.value }))} className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]" />
                    </label>
                    <SearchableSelect
                      label="Currency"
                      value={form.currencyCode}
                      placeholder="Search currency"
                      options={['NGN', 'USD', 'EUR', 'GBP'].map((item) => ({ value: item, label: item }))}
                      onChange={(value) => setForm((prev) => ({ ...prev, currencyCode: value || 'NGN' }))}
                    />
                  </div>
                  <SupplierSearchFields
                    codeLabel={composerType === 'Expense Payment' ? 'Payee code' : 'Supplier code'}
                    nameLabel={composerType === 'Expense Payment' ? 'Payee / supplier name *' : 'Supplier name *'}
                    namePlaceholder={composerType === 'Expense Payment' ? 'Search supplier or enter payee name' : 'Search / select supplier'}
                    code={form.beneficiaryCode}
                    name={form.beneficiaryName}
                    suppliers={lookups?.suppliers || []}
                    onSelect={selectSupplier}
                    onNameChange={(value) => {
                      const match = (lookups?.suppliers || []).find((row) => row.name.toLowerCase() === value.trim().toLowerCase());
                      setForm((prev) => ({
                        ...prev,
                        beneficiaryName: value,
                        ...(match ? {
                          beneficiaryCode: match.code,
                          currencyCode: match.currency || prev.currencyCode,
                        } : { beneficiaryCode: '' }),
                      }));
                    }}
                  />
                  <SearchableSelect
                    label="Payment site"
                    value={form.paymentSiteCode}
                    placeholder="Search payment site"
                    options={(lookups?.paymentSites || []).map((site) => ({
                      value: site.siteCode,
                      label: `${site.siteCode} – ${site.siteName}`,
                    }))}
                    onChange={(value) => setForm((prev) => ({ ...prev, paymentSiteCode: value }))}
                  />
                  {composerType === 'Expense Payment' ? (
                    <SearchableSelect
                      label="Expense nature"
                      required
                      value={form.expenseNature}
                      placeholder="Search expense nature"
                      options={EXPENSE_NATURE_OPTIONS.map((item) => ({ value: item, label: item }))}
                      onChange={(value) => setForm((prev) => ({ ...prev, expenseNature: value }))}
                    />
                  ) : (
                    <div className="rounded-xl border border-[#DBEAFE] bg-[#EFF8FF] px-3 py-2.5 text-sm text-slate-700">
                      <p className="font-semibold text-slate-900">PO-backed supplier invoice</p>
                      <p className="mt-0.5 text-xs text-slate-500">Use Expense Payment for utility, LAWMA, rent and other bills without a purchase order.</p>
                    </div>
                  )}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm">
                      <span className="mb-1 block font-medium text-slate-700">
                        {composerType === 'Expense Payment' ? 'Bill / invoice number *' : 'Invoice number *'}
                      </span>
                      <input value={form.invoiceNumber} onChange={(e) => setForm((prev) => ({ ...prev, invoiceNumber: e.target.value }))} className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]" />
                    </label>
                    {composerType === 'Supplier Invoice Payment' ? (
                      <label className="block text-sm">
                        <span className="mb-1 block font-medium text-slate-700">Purchase order</span>
                        <input value={form.purchaseOrderNo} onChange={(e) => setForm((prev) => ({ ...prev, purchaseOrderNo: e.target.value }))} className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]" />
                      </label>
                    ) : (
                      <div className="rounded-xl border border-dashed border-amber-200 bg-amber-50/60 px-3 py-2.5 text-sm text-amber-900">
                        <p className="font-medium">PO not applicable</p>
                        <p className="mt-0.5 text-xs">Expense payments do not require a purchase order.</p>
                      </div>
                    )}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm">
                      <span className="mb-1 block font-medium text-slate-700">VAT</span>
                      <input type="number" value={form.vatAmount} onChange={(e) => setForm((prev) => ({ ...prev, vatAmount: e.target.value }))} className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]" />
                    </label>
                    <label className="block text-sm">
                      <span className="mb-1 block font-medium text-slate-700">WHT</span>
                      <input type="number" value={form.whtAmount} onChange={(e) => setForm((prev) => ({ ...prev, whtAmount: e.target.value }))} className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]" />
                    </label>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <SearchableSelect
                      label="Department"
                      required
                      value={form.department}
                      placeholder="Search department"
                      options={(lookups?.departments || []).concat(
                        form.department && !(lookups?.departments || []).includes(form.department) ? [form.department] : [],
                      ).map((item) => ({ value: item, label: item }))}
                      onChange={(value) => setForm((prev) => ({ ...prev, department: value, costCentre: prev.costCentre || value }))}
                    />
                    <SearchableSelect
                      label="Cost Centre"
                      required
                      value={form.costCentre}
                      placeholder="Search cost centre / department"
                      options={(lookups?.departments || []).concat(
                        form.costCentre && !(lookups?.departments || []).includes(form.costCentre) ? [form.costCentre] : [],
                      ).map((item) => ({ value: item, label: item }))}
                      onChange={(value) => setForm((prev) => ({ ...prev, costCentre: value }))}
                    />
                    <PaymentProjectField
                      projectCode={form.projectCode}
                      projects={lookups?.projects}
                      onChange={(value) => setForm((prev) => ({ ...prev, projectCode: value }))}
                    />
                    <SearchableSelect
                      label="Location"
                      value={form.location}
                      placeholder="Search location"
                      options={(lookups?.locations || []).concat(
                        form.location && !(lookups?.locations || []).includes(form.location) ? [form.location] : [],
                      ).map((item) => ({ value: item, label: item }))}
                      onChange={(value) => setForm((prev) => ({ ...prev, location: value }))}
                    />
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                          <p className="text-sm font-medium text-slate-700">
                          Supporting documents <span className="text-rose-600">*</span>
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {editingRequestId
                            ? 'Remove any documents that should not be resent, then add replacements if needed (PDF, image, Word, Excel · max 8 files, 8 MB each).'
                            : composerType === 'Expense Payment'
                              ? 'Upload the bill / invoice and any supporting evidence (PDF, image, Word, Excel · max 8 files, 8 MB each).'
                              : 'Upload invoice, PO, delivery note or other evidence (PDF, image, Word, Excel · max 8 files, 8 MB each).'}
                        </p>
                      </div>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                        <Upload className="h-3.5 w-3.5" />
                        Add files
                        <input
                          type="file"
                          multiple
                          accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.doc,.docx,.xls,.xlsx,.csv,.txt,application/pdf,image/*"
                          className="hidden"
                          onChange={(e) => {
                            addSupportingFiles(e.target.files);
                            e.currentTarget.value = '';
                          }}
                        />
                      </label>
                    </div>
                    {existingAttachments.length ? (
                      <ul className="mt-3 space-y-1.5">
                        {existingAttachments.map((file, index) => (
                          <li key={`${file.id || file.fileName || file.originalName}-${index}`} className="flex items-center gap-2 rounded-lg border border-emerald-100 bg-emerald-50/70 px-2.5 py-2 text-xs text-slate-700">
                            <Paperclip className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                            <span className="min-w-0 flex-1 truncate font-medium">{file.originalName || file.fileName}</span>
                            <button
                              type="button"
                              onClick={() => setExistingAttachments((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Remove
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {supportingFiles.length ? (
                      <ul className="mt-3 space-y-1.5">
                        {supportingFiles.map((file) => (
                          <li key={`${file.name}-${file.size}`} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-700">
                            <Paperclip className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                            <span className="min-w-0 flex-1 truncate font-medium">{file.name}</span>
                            <span className="shrink-0 text-slate-400">{(file.size / 1024).toFixed(0)} KB</span>
                            <button
                              type="button"
                              onClick={() => setSupportingFiles((current) => current.filter((item) => item !== file))}
                              className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                              aria-label={`Remove ${file.name}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {!supportingFiles.length && !existingAttachments.length ? (
                      <p className="mt-3 text-xs font-medium text-rose-600">At least one supporting document is required.</p>
                    ) : null}
                  </div>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50 px-5 py-4">
              {editingRequestId && !editingIsDraft ? (
                <p className="text-xs text-slate-600">
                  {editingIsPending
                    ? 'Changes will keep this request pending and restart approval from the first stage.'
                    : 'Changes will restart approval from the first stage.'}
                </p>
              ) : (
                <label className="inline-flex items-center gap-2 text-xs text-slate-600">
                  <input type="checkbox" checked={form.submit} onChange={(e) => setForm((prev) => ({ ...prev, submit: e.target.checked }))} className="rounded border-slate-300 text-[#008FD5]" />
                  Submit for approval now
                </label>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setComposerOpen(false);
                    setEditingRequestId(null);
                    setEditingRequestNumber('');
                    setEditingIsDraft(false);
                    setEditingIsPending(false);
                    setExistingAttachments([]);
                  }}
                  className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy || (!editingRequestId && composerType === 'Cash Advance Payment' && Boolean(eligibility?.blocked))}
                  onClick={() => void submitRequest()}
                  className="rounded-xl bg-[#008FD5] px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-60"
                >
                  {busy
                    ? 'Saving…'
                    : editingRequestId
                      ? (editingIsDraft
                        ? (form.submit ? 'Submit for approval' : 'Save draft')
                        : editingIsPending
                          ? 'Save changes'
                          : 'Resend for approval')
                      : form.submit
                        ? 'Submit request'
                        : 'Save draft'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {rowAction ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {rowAction.action === 'approve' && /finance\s*manager/i.test(rowAction.currentStage)
                    ? 'Confirm request title before approving'
                    : rowAction.action === 'approve'
                      ? 'Approve payment'
                      : rowAction.action === 'return'
                        ? 'Return payment'
                        : 'Reject payment'}
                </h3>
                <p className="mt-1 text-sm text-slate-500">{rowAction.requestNumber}</p>
              </div>
              <button
                type="button"
                disabled={rowActionBusy}
                onClick={() => { setRowAction(null); setRowActionReason(''); }}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 px-5 py-4">
              {rowAction.action === 'approve' && /finance\s*manager/i.test(rowAction.currentStage) ? (
                <>
                  <p className="text-sm text-slate-600">
                    Verify or correct the request title if the requester selected the wrong one.
                  </p>
                  <label className="block text-sm">
                    <span className="mb-1 block font-medium text-slate-700">Request title *</span>
                    <select
                      value={rowAction.expenseCode}
                      onChange={(e) => {
                        const code = e.target.value;
                        const option = (lookups?.expenseCodes || []).find((item) => item.expenseCode === code);
                        setRowAction((current) => current
                          ? {
                            ...current,
                            expenseCode: code,
                            title: option?.label || code,
                          }
                          : current);
                      }}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]"
                    >
                      <option value="">Select request title</option>
                      {(lookups?.expenseCodes || []).map((item) => (
                        <option key={item.expenseCode} value={item.expenseCode}>{item.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-sm">
                    <span className="mb-1 block font-medium text-slate-700">Request Detail</span>
                    <input
                      value={rowAction.description}
                      onChange={(e) => setRowAction((current) => current
                        ? { ...current, description: e.target.value }
                        : current)}
                      placeholder="Optional correction to request detail"
                      className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]"
                    />
                  </label>
                </>
              ) : rowAction.action === 'approve' ? (
                <p className="text-sm text-slate-600">
                  Confirm approval for this stage. You can add an optional comment below.
                  Need a question answered first? Use Comment on the request instead of returning it.
                </p>
              ) : (
                <p className="text-sm text-slate-600">
                  A reason is required to {rowAction.action} this payment request.
                  If you only need clarification, use Comment instead of returning or rejecting.
                </p>
              )}
              <label className="block text-sm">
                <span className="mb-1 block font-medium text-slate-700">
                  {rowAction.action === 'approve' ? 'Comment (optional)' : 'Reason *'}
                </span>
                <textarea
                  value={rowActionReason}
                  onChange={(e) => setRowActionReason(e.target.value)}
                  rows={4}
                  placeholder={
                    rowAction.action === 'approve'
                      ? 'Optional note for the requester / next stage'
                      : `Enter reason for ${rowAction.action}`
                  }
                  className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#DBEAFE]"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-4">
              <button
                type="button"
                disabled={rowActionBusy}
                onClick={() => { setRowAction(null); setRowActionReason(''); }}
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  rowActionBusy
                  || (rowAction.action === 'approve'
                    && /finance\s*manager/i.test(rowAction.currentStage)
                    && !rowAction.expenseCode.trim())
                }
                onClick={() => void submitRowAction()}
                className={`rounded-xl px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-60 ${
                  rowAction.action === 'approve'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : rowAction.action === 'return'
                      ? 'bg-amber-600 hover:bg-amber-700'
                      : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                {rowActionBusy
                  ? 'Saving…'
                  : rowAction.action === 'approve' && /finance\s*manager/i.test(rowAction.currentStage)
                    ? 'Confirm & Approve'
                    : rowAction.action === 'approve'
                      ? 'Confirm approve'
                      : rowAction.action === 'return'
                        ? 'Confirm return'
                        : 'Confirm reject'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <PaymentRequestCommentsThread
        open={Boolean(chatTarget)}
        onClose={() => setChatTarget(null)}
        requestId={chatTarget?.requestId || ''}
        requestNumber={chatTarget?.requestNumber}
        canComment={Boolean(chatTarget?.canComment)}
        actorCode={workspace.viewer?.actorCode}
      />
    </PageFrame>
  );
}
