export const WORK_ORDER_REF = {
  docNo: 'DL-PROP-F-07',
  revision: '01',
  issueDate: '',
} as const;

export const MEMO_REF = {
  refNo: 'DLPC/PROD/R-02',
} as const;

/** Distribution printed on the work order. Correct this list if the paper form differs. */
export const WORK_ORDER_CC = [
  'Managing Director',
  'General Manager, Operations',
  'Production Manager',
  'Quality Manager',
  'Sales Manager',
  'Accounts',
] as const;

export const money = (value: string) => {
  const cleaned = value.replace(/[,\s]/g, '');
  if (!cleaned) return '';
  const amount = Number(cleaned);
  if (!Number.isFinite(amount)) return value;
  return amount.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

export const longDate = (value: string) => {
  if (!value) return '';
  const parsed = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
};

export const workOrderApproved = (order: { approvedBy: string; approvedByDate: string }) =>
  Boolean(order.approvedBy.trim() && order.approvedByDate);
