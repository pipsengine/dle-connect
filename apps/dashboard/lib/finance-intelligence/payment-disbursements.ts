export type PaymentDisbursement = {
  id: string;
  amount: number;
  currencyCode: string;
  paidAt: string;
  paidBy: string;
  paidByCode: string;
  note: string;
  reference: string;
  evidenceFileName: string;
  evidenceOriginalName: string;
  evidenceId: string;
  kind: 'partial' | 'final';
};

const compact = (value: unknown) => String(value ?? '').trim();

export const roundPaymentMoney = (value: number) => {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100) / 100;
};

export const readPaymentDisbursements = (treasury?: Record<string, unknown> | null): PaymentDisbursement[] => {
  const raw = treasury?.disbursements;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    const amount = roundPaymentMoney(Number(row.amount));
    if (amount <= 0) return [];
    return [{
      id: compact(row.id),
      amount,
      currencyCode: compact(row.currencyCode) || 'NGN',
      paidAt: compact(row.paidAt),
      paidBy: compact(row.paidBy),
      paidByCode: compact(row.paidByCode),
      note: compact(row.note),
      reference: compact(row.reference),
      evidenceFileName: compact(row.evidenceFileName),
      evidenceOriginalName: compact(row.evidenceOriginalName),
      evidenceId: compact(row.evidenceId),
      kind: compact(row.kind) === 'final' ? 'final' : 'partial',
    } satisfies PaymentDisbursement];
  });
};

export const paymentAmountPaid = (treasury?: Record<string, unknown> | null) =>
  roundPaymentMoney(readPaymentDisbursements(treasury).reduce((total, item) => total + item.amount, 0));

export const paymentBalance = (netAmount: number, treasury?: Record<string, unknown> | null) =>
  roundPaymentMoney(Math.max(0, roundPaymentMoney(netAmount) - paymentAmountPaid(treasury)));

export const isPartialPaymentStatus = (status?: string | null) =>
  /^partially paid$/i.test(compact(status));
