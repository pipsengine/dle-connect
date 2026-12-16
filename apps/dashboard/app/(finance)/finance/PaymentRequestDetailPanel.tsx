'use client';

import { useState, type ReactNode } from 'react';
import type { PaymentRequestActionRow, PaymentRequestCommentRow, PaymentRequestRow } from '@/lib/finance-intelligence/payment-requests-service';
import {
  isExpenseNoPoPayment,
  supplierInvoiceCategoryLabel,
} from '@/lib/finance-intelligence/payment-invoice-category';
import { filterDocumentPaymentActions } from '@/lib/finance-intelligence/payment-action-visibility';
import { paymentProjectDetailFields } from '@/lib/finance-intelligence/payment-request-departments';
import { paymentAmountPaid, paymentBalance, readPaymentDisbursements } from '@/lib/finance-intelligence/payment-disbursements';
import PaymentAttachmentLinks from '@/app/(finance)/finance/PaymentAttachmentLinks';
import PaymentRequestCommentsThread from '@/app/(finance)/finance/PaymentRequestCommentsThread';
import { MessageSquare } from 'lucide-react';

const money = (amount: number, currency = 'NGN') =>
  new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: currency || 'NGN',
    maximumFractionDigits: 2,
  }).format(amount || 0);

const fmtDate = (value?: string | null) => {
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

type Props = {
  request: PaymentRequestRow;
  actions?: PaymentRequestActionRow[];
  comments?: PaymentRequestCommentRow[];
  canComment?: boolean;
  actorCode?: string;
  footer?: ReactNode;
};

export default function PaymentRequestDetailPanel({
  request,
  actions = [],
  comments,
  canComment = false,
  actorCode,
  footer,
}: Props) {
  const [chatOpen, setChatOpen] = useState(false);
  const supportingDocs = (request.attachments || []).filter((file) =>
    file.kind !== 'payment-evidence' && file.kind !== 'retirement-evidence');
  const paymentEvidence = (request.attachments || []).filter((file) => file.kind === 'payment-evidence');
  const retirementEvidence = (request.attachments || []).filter((file) => file.kind === 'retirement-evidence');
  const retirementNote = String(request.retirement?.note || '');
  const visibleActions = [
    ...filterDocumentPaymentActions(actions),
    ...actions.filter((item) => /^(do-not-pay|partial-payment|mark-paid)$/i.test(String(item.actionType || ''))),
  ];
  const amountPaid = paymentAmountPaid(request.treasury);
  const balance = paymentBalance(request.netAmount, request.treasury);
  const disbursements = readPaymentDisbursements(request.treasury);

  const fields: Array<[string, string]> = [
    ['Request #', request.requestNumber],
    ['Type', request.paymentType],
    ['Status', request.status],
    ['Stage', request.currentStage || '—'],
    ['Beneficiary', request.beneficiaryName || '—'],
    ['Bank', request.beneficiaryBankSummary || '—'],
    ['Net amount', money(request.netAmount, request.currencyCode)],
    ...(amountPaid > 0
      ? [
          ['Amount paid', money(amountPaid, request.currencyCode)] as [string, string],
          ['Balance', money(balance, request.currencyCode)] as [string, string],
        ]
      : []),
    ['Site', request.paymentSiteName || request.paymentSiteCode || '—'],
    ['Expense code', request.expenseCode || '—'],
    ['Department', request.department || '—'],
    ['Cost centre', request.costCentre || '—'],
    ...paymentProjectDetailFields(request.projectCode, request.projectName, request.projectClient),
    ['Requester', request.requesterName || '—'],
    ['Invoice #', request.invoiceNumber || '—'],
    ['Invoice category', supplierInvoiceCategoryLabel(request) || '—'],
    ...(isExpenseNoPoPayment(request) && request.payload?.expenseNature
      ? [['Expense nature', String(request.payload.expenseNature)] as [string, string]]
      : []),
    ['PO / GRN', isExpenseNoPoPayment(request)
      ? 'N/A (expense · no PO)'
      : ([request.purchaseOrderNo, request.grnNo].filter(Boolean).join(' / ') || '—')],
    ['Payment evidence', paymentEvidence[0]?.originalName || request.paymentReference || '—'],
    ['Paid at', fmtDate(request.paidAt)],
    ['Sage ref', request.sageReference || '—'],
    ['Posting', request.postingStatus || 'NotReady'],
    ['Posted', request.postedAt ? `${fmtDate(request.postedAt)} · ${request.postedBy || '—'}` : '—'],
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900">{request.title || request.requestNumber}</h3>
          <p className="mt-1 text-sm text-slate-500">
            {(request.description && request.description !== request.title
              ? request.description
              : request.purpose)
              || 'No request detail captured.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setChatOpen(true)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-800 hover:bg-sky-100"
        >
          <MessageSquare className="h-3.5 w-3.5" />
          Chat
        </button>
      </div>

      <dl className="grid gap-2 sm:grid-cols-2">
        {fields.map(([label, value]) => (
          <div key={label} className="rounded-xl bg-slate-50 px-3 py-2">
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium text-slate-800 break-words">{value}</dd>
          </div>
        ))}
      </dl>

      {disbursements.length ? (
        <section>
          <h4 className="mb-2 text-sm font-semibold text-slate-900">Payments made</h4>
          <ul className="space-y-2">
            {disbursements.map((item) => (
              <li key={item.id || `${item.paidAt}-${item.amount}`} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="font-semibold text-slate-800">{item.kind === 'final' ? 'Final payment' : 'Partial payment'}</span>
                  <span className="tabular-nums">{money(item.amount, item.currencyCode || request.currencyCode)}</span>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  {fmtDate(item.paidAt)} · {item.paidBy || 'Treasury'}
                  {item.evidenceOriginalName ? ` · ${item.evidenceOriginalName}` : ''}
                </p>
                {item.note ? <p className="mt-1 text-xs text-slate-600">{item.note}</p> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section>
        <h4 className="mb-2 text-sm font-semibold text-slate-900">Payment evidence</h4>
        <PaymentAttachmentLinks
          requestId={request.requestId}
          files={paymentEvidence}
          emptyLabel="No payment evidence uploaded yet."
          tone="border-emerald-200 bg-emerald-50/60"
        />
      </section>

      <section>
        <h4 className="mb-2 text-sm font-semibold text-slate-900">Retirement evidence</h4>
        {retirementNote ? (
          <div className="mb-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-sm text-slate-700">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-800">Retirement note</p>
            <p className="mt-1 whitespace-pre-wrap">{retirementNote}</p>
          </div>
        ) : null}
        <PaymentAttachmentLinks
          requestId={request.requestId}
          files={retirementEvidence}
          emptyLabel="No retirement receipts uploaded yet."
          tone="border-amber-200 bg-amber-50/60"
        />
      </section>

      <section>
        <h4 className="mb-2 text-sm font-semibold text-slate-900">Supporting documents</h4>
        <PaymentAttachmentLinks
          requestId={request.requestId}
          files={supportingDocs}
          emptyLabel="No supporting documents uploaded."
          tone="border-slate-200"
        />
      </section>

      <section>
        <h4 className="mb-2 text-sm font-semibold text-slate-900">Action history</h4>
        {visibleActions.length ? (
          <ul className="max-h-48 space-y-2 overflow-y-auto">
            {visibleActions.map((item) => (
              <li key={item.actionId} className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                <div className="font-semibold text-slate-800">{item.actionType} · {item.stage || '—'}</div>
                <div>{item.actorName} · {fmtDate(item.createdAt)}</div>
                {item.comment || item.reason ? <div className="mt-1 text-slate-500">{item.comment || item.reason}</div> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-xl bg-slate-50 px-3 py-4 text-center text-sm text-slate-500">No actions logged yet.</p>
        )}
      </section>

      {footer ? <div className="border-t border-slate-100 pt-3">{footer}</div> : null}

      <PaymentRequestCommentsThread
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        requestId={request.requestId}
        requestNumber={request.requestNumber}
        comments={comments}
        canComment={canComment}
        actorCode={actorCode}
      />
    </div>
  );
}
