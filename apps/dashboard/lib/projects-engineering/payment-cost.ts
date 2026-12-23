import { isCorporateOrPlaceholderProjectCode } from '@/lib/finance-intelligence/payment-request-departments';

export type ProjectPaymentKind = 'actual' | 'commitment';

export type ProjectPaymentLine = {
  requestId: string;
  requestNumber: string;
  projectCode: string;
  paymentType: string;
  beneficiaryName: string;
  description: string;
  expenseCode: string;
  amountNgn: number;
  /** Amount in currencyCode. Dollar lines keep the original dollars here. */
  amountNative?: number;
  /** False when a foreign payment has no naira amount stored on the request. */
  fxKnown?: boolean;
  currencyCode: string;
  status: string;
  kind: ProjectPaymentKind;
  paidAt: string | null;
  postedAt: string | null;
};

export type ProjectPaymentPosition = {
  projectCode: string;
  actual: number;
  commitments: number;
  actualCount: number;
  commitmentCount: number;
  lines: ProjectPaymentLine[];
};

export type ProjectPaymentLedger = {
  actual: number;
  commitments: number;
};

/** Expense code for payroll labour allocated onto a project. Not a finance payment request. */
export const LABOUR_EXPENSE_CODE = 'LABOUR';

export type ProjectLabourActual = {
  projectCode: string;
  amountNgn: number;
  hours: number;
  employees: number;
};

const compact = (value: unknown) => String(value ?? '').trim();

const ACTUAL_STATUS = /^(paid|awaiting retirement|retirement submitted|treasury verification|finance verification|retired|completed|closed)$/i;
const COMMITMENT_STATUS = /^(pending approval|submitted|finance review|approved|ready for treasury|payment scheduled|payment processing|partially paid)$/i;
const IGNORED_STATUS = /^(draft|returned|rejected|cancelled)$/i;

export const canonicalPaymentProjectCode = (value: unknown) => compact(value).toUpperCase();

/** NGN amount used for project cost. Prefer the rate captured when the request was routed. */
export const paymentAmountNgn = (netAmount: number, currencyCode: string, payloadJson?: string | null) => {
  if (payloadJson) {
    try {
      const payload = JSON.parse(payloadJson) as { amountNgn?: unknown };
      const stored = Number(payload?.amountNgn);
      if (Number.isFinite(stored) && stored > 0) return Math.round(stored * 100) / 100;
    } catch {
      // fall through to the stored net amount
    }
  }
  const net = Number(netAmount || 0);
  if (!Number.isFinite(net) || net <= 0) return 0;
  return Math.round(net * 100) / 100;
};

export const classifyProjectPayment = (input: {
  projectCode?: string | null;
  status?: string | null;
  paidAt?: string | null;
}): ProjectPaymentKind | null => {
  const projectCode = canonicalPaymentProjectCode(input.projectCode);
  if (!projectCode || isCorporateOrPlaceholderProjectCode(projectCode)) return null;
  const status = compact(input.status);
  if (!status || IGNORED_STATUS.test(status)) return null;
  if (input.paidAt || ACTUAL_STATUS.test(status)) return 'actual';
  if (COMMITMENT_STATUS.test(status)) return 'commitment';
  return null;
};

export const emptyPaymentPosition = (projectCode: string): ProjectPaymentPosition => ({
  projectCode: canonicalPaymentProjectCode(projectCode),
  actual: 0,
  commitments: 0,
  actualCount: 0,
  commitmentCount: 0,
  lines: [],
});

export const groupPaymentLines = (lines: ProjectPaymentLine[]) => {
  const map = new Map<string, ProjectPaymentPosition>();
  for (const line of lines) {
    const code = canonicalPaymentProjectCode(line.projectCode);
    if (!code) continue;
    const current = map.get(code) || emptyPaymentPosition(code);
    current.lines.push(line);
    if (line.kind === 'actual') {
      current.actual += line.amountNgn;
      current.actualCount += 1;
    } else {
      current.commitments += line.amountNgn;
      current.commitmentCount += 1;
    }
    map.set(code, current);
  }
  for (const position of map.values()) {
    position.actual = Math.round(position.actual * 100) / 100;
    position.commitments = Math.round(position.commitments * 100) / 100;
    position.lines.sort((a, b) => (b.paidAt || '').localeCompare(a.paidAt || '') || b.requestNumber.localeCompare(a.requestNumber));
  }
  return map;
};

export const ledgerFromPosition = (position?: ProjectPaymentPosition | null): ProjectPaymentLedger => ({
  actual: Number(position?.actual || 0),
  commitments: Number(position?.commitments || 0),
});

const roundMoney = (value: number) => Math.round(value * 100) / 100;

const withoutLabour = (position: ProjectPaymentPosition): ProjectPaymentPosition => {
  const lines = position.lines.filter((line) => line.expenseCode !== LABOUR_EXPENSE_CODE);
  let actual = 0;
  let commitments = 0;
  let actualCount = 0;
  let commitmentCount = 0;
  for (const line of lines) {
    if (line.kind === 'actual') {
      actual += line.amountNgn;
      actualCount += 1;
    } else {
      commitments += line.amountNgn;
      commitmentCount += 1;
    }
  }
  return {
    ...position,
    lines,
    actual: roundMoney(actual),
    commitments: roundMoney(commitments),
    actualCount,
    commitmentCount,
  };
};

/** Add payroll labour onto each project's disbursed actual. Safe to call again. */
export const mergeLabourActuals = (
  positions: Map<string, ProjectPaymentPosition>,
  labour: ProjectLabourActual[],
) => {
  const next = new Map<string, ProjectPaymentPosition>();
  for (const [code, position] of positions) next.set(code, withoutLabour(position));
  for (const row of labour) {
    const code = canonicalPaymentProjectCode(row.projectCode);
    if (!code || isCorporateOrPlaceholderProjectCode(code)) continue;
    const amount = roundMoney(Number(row.amountNgn || 0));
    if (amount <= 0) continue;
    const current = next.get(code) || emptyPaymentPosition(code);
    const employees = Math.max(0, Math.round(Number(row.employees || 0)));
    current.lines.push({
      requestId: `labour:${code}`,
      requestNumber: 'PAYROLL',
      projectCode: code,
      paymentType: 'Employee labour',
      beneficiaryName: employees ? `${employees.toLocaleString('en-NG')} employees` : 'Project staff',
      description: 'Payroll cost allocated from timesheet hours',
      expenseCode: LABOUR_EXPENSE_CODE,
      amountNgn: amount,
      currencyCode: 'NGN',
      status: 'Payroll generated',
      kind: 'actual',
      paidAt: null,
      postedAt: null,
    });
    current.actual = roundMoney(current.actual + amount);
    current.actualCount += 1;
    next.set(code, current);
  }
  return next;
};
