import type { ProjectPaymentLine } from '@/lib/projects-engineering/payment-cost';
import { compactNaira, money } from '@/lib/projects-engineering/format';

export type DualCurrencyAmounts = {
  contractValueUsd: number;
  contractValueNgn: number;
  budgetValueUsd: number;
  budgetValueNgn: number;
  budgetRate: number | null;
  budgetRateDate: string | null;
  /** False until the four amount columns have been saved. Legacy currency is used instead. */
  dualCurrencySet: boolean;
};

export type CurrencySpend = {
  actualUsd: number;
  actualNgn: number;
  commitmentUsd: number;
  commitmentNgn: number;
  /** Dollar payments converted at the rate stored on each payment. */
  usdActualCashNgn: number;
  usdCommitmentCashNgn: number;
};

export type NairaReport = {
  translated: boolean;
  contractNgn: number | null;
  budgetNgn: number | null;
  performanceActualNgn: number | null;
  performanceCommitmentNgn: number | null;
  cashActualNgn: number;
  fxVarianceNgn: number | null;
};

const roundMoney = (value: number) => Math.round(Number(value || 0) * 100) / 100;

const positive = (value: unknown) => {
  const number = Number(value || 0);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

export const emptySpend = (): CurrencySpend => ({
  actualUsd: 0,
  actualNgn: 0,
  commitmentUsd: 0,
  commitmentNgn: 0,
  usdActualCashNgn: 0,
  usdCommitmentCashNgn: 0,
});

/** Map a single-currency project onto the two contract and budget columns. */
export const amountsFromLegacy = (
  currency: string | null | undefined,
  contractValue: number | null | undefined,
  budgetedValue: number | null | undefined,
): DualCurrencyAmounts => {
  const code = String(currency || 'NGN').trim().toUpperCase();
  const contract = positive(contractValue);
  const budget = positive(budgetedValue);
  const usd = code === 'USD';
  const ngn = code === 'NGN' || !code;
  return {
    contractValueUsd: usd ? contract : 0,
    contractValueNgn: ngn ? contract : 0,
    budgetValueUsd: usd ? budget : 0,
    budgetValueNgn: ngn ? budget : 0,
    budgetRate: null,
    budgetRateDate: null,
    dualCurrencySet: false,
  };
};

export const normalizeAmounts = (project: {
  currency?: string | null;
  contractValue?: number | null;
  budgetedValue?: number | null;
  contractValueUsd?: number | null;
  contractValueNgn?: number | null;
  budgetValueUsd?: number | null;
  budgetValueNgn?: number | null;
  budgetRate?: number | null;
  budgetRateDate?: string | null;
  dualCurrencySet?: boolean;
}): DualCurrencyAmounts => {
  if (!project.dualCurrencySet) {
    return amountsFromLegacy(project.currency, project.contractValue, project.budgetedValue);
  }
  const rate = Number(project.budgetRate);
  return {
    contractValueUsd: positive(project.contractValueUsd),
    contractValueNgn: positive(project.contractValueNgn),
    budgetValueUsd: positive(project.budgetValueUsd),
    budgetValueNgn: positive(project.budgetValueNgn),
    budgetRate: Number.isFinite(rate) && rate > 0 ? rate : null,
    budgetRateDate: project.budgetRateDate ? String(project.budgetRateDate).slice(0, 10) : null,
    dualCurrencySet: true,
  };
};

export const rateRequired = (amounts: DualCurrencyAmounts) =>
  amounts.contractValueUsd > 0 || amounts.budgetValueUsd > 0;

/** Keep the original single columns aligned with the primary currency for older screens. */
export const legacyMirror = (amounts: DualCurrencyAmounts) => {
  if (amounts.contractValueUsd > 0 && amounts.contractValueNgn === 0) {
    return { currency: 'USD' as const, contractValue: amounts.contractValueUsd, budgetedValue: amounts.budgetValueUsd };
  }
  if (amounts.contractValueNgn > 0 && amounts.contractValueUsd === 0) {
    return { currency: 'NGN' as const, contractValue: amounts.contractValueNgn, budgetedValue: amounts.budgetValueNgn };
  }
  if (amounts.contractValueUsd > 0) {
    return { currency: 'USD' as const, contractValue: amounts.contractValueUsd, budgetedValue: amounts.budgetValueUsd };
  }
  return { currency: 'NGN' as const, contractValue: amounts.contractValueNgn, budgetedValue: amounts.budgetValueNgn };
};

const nativeAmount = (line: ProjectPaymentLine) => {
  const currency = String(line.currencyCode || 'NGN').toUpperCase();
  if (currency === 'NGN') return positive(line.amountNgn);
  return positive(line.amountNative);
};

/** Split payment lines into the currency in which the money was incurred. */
export const spendByCurrency = (lines: ProjectPaymentLine[] | null | undefined): CurrencySpend => {
  const spend = emptySpend();
  for (const line of lines || []) {
    const currency = String(line.currencyCode || 'NGN').toUpperCase();
    const native = nativeAmount(line);
    const cashNgn = line.fxKnown === false ? 0 : positive(line.amountNgn);
    if (currency === 'USD') {
      if (line.kind === 'actual') {
        spend.actualUsd += native;
        spend.usdActualCashNgn += cashNgn;
      } else {
        spend.commitmentUsd += native;
        spend.usdCommitmentCashNgn += cashNgn;
      }
      continue;
    }
    if (currency !== 'NGN') continue;
    if (line.kind === 'actual') spend.actualNgn += positive(line.amountNgn);
    else spend.commitmentNgn += positive(line.amountNgn);
  }
  spend.actualUsd = roundMoney(spend.actualUsd);
  spend.actualNgn = roundMoney(spend.actualNgn);
  spend.commitmentUsd = roundMoney(spend.commitmentUsd);
  spend.commitmentNgn = roundMoney(spend.commitmentNgn);
  spend.usdActualCashNgn = roundMoney(spend.usdActualCashNgn);
  spend.usdCommitmentCashNgn = roundMoney(spend.usdCommitmentCashNgn);
  return spend;
};

/**
 * Company report in naira.
 * Dollar contract and budget convert at the frozen budget rate.
 * Performance actual uses that same rate. Cash actual uses each payment's own rate.
 */
export const nairaReport = (amounts: DualCurrencyAmounts, spend: CurrencySpend = emptySpend()): NairaReport => {
  const needsRate = rateRequired(amounts) || spend.actualUsd > 0 || spend.commitmentUsd > 0;
  if (needsRate && !amounts.budgetRate) {
    return {
      translated: false,
      contractNgn: null,
      budgetNgn: null,
      performanceActualNgn: null,
      performanceCommitmentNgn: null,
      cashActualNgn: spend.actualNgn,
      fxVarianceNgn: null,
    };
  }
  const rate = amounts.budgetRate || 0;
  const contractNgn = roundMoney(amounts.contractValueNgn + amounts.contractValueUsd * rate);
  const budgetNgn = roundMoney(amounts.budgetValueNgn + amounts.budgetValueUsd * rate);
  const performanceActualNgn = roundMoney(spend.actualNgn + spend.actualUsd * rate);
  const performanceCommitmentNgn = roundMoney(spend.commitmentNgn + spend.commitmentUsd * rate);
  const cashActualNgn = roundMoney(spend.actualNgn + spend.usdActualCashNgn);
  const fxVarianceNgn = spend.actualUsd > 0 ? roundMoney(cashActualNgn - performanceActualNgn) : 0;
  return {
    translated: true,
    contractNgn,
    budgetNgn,
    performanceActualNgn,
    performanceCommitmentNgn,
    cashActualNgn,
    fxVarianceNgn,
  };
};

export const contractLabel = (project: Parameters<typeof normalizeAmounts>[0]) => {
  const amounts = normalizeAmounts(project);
  const report = nairaReport(amounts);
  if (report.translated && report.contractNgn != null) {
    if (amounts.contractValueUsd > 0 && amounts.budgetRate) {
      return compactNaira(report.contractNgn);
    }
    return compactNaira(amounts.contractValueNgn);
  }
  const parts: string[] = [];
  if (amounts.contractValueUsd > 0) parts.push(money(amounts.contractValueUsd, 'USD'));
  if (amounts.contractValueNgn > 0) parts.push(compactNaira(amounts.contractValueNgn));
  return parts.join(' · ') || compactNaira(0);
};

export type ProjectPaymentAnalysis = {
  currency: string;
  paymentType: string;
  thisAmount: number;
  /** Naira value of a dollar payment at the rate stored on that payment. */
  thisAmountNgn: number | null;
  /** Budget in this payment's currency. */
  budget: number;
  budgetUsd: number;
  budgetNgn: number;
  budgetRate: number | null;
  committed: number;
  variance: number;
};

const analysisCurrency = (currencyCode: string | null | undefined) => {
  const currency = String(currencyCode || 'NGN').trim().toUpperCase();
  return currency === 'USD' || currency === 'NGN' ? currency : currency || 'NGN';
};

/** Budget, committed spend, and variance for one payment, in that payment's currency. */
export const analyzeProjectPayment = (input: {
  project: Parameters<typeof normalizeAmounts>[0];
  lines?: ProjectPaymentLine[] | null;
  requestId?: string | null;
  currencyCode?: string | null;
  netAmount?: number | null;
  paymentType?: string | null;
  amountNgn?: number | null;
  status?: string | null;
}): ProjectPaymentAnalysis => {
  const currency = analysisCurrency(input.currencyCode);
  const amounts = normalizeAmounts(input.project);
  const spend = spendByCurrency(input.lines);
  const thisAmount = positive(input.netAmount);
  const matched = (input.lines || []).filter((line) =>
    input.requestId
    && line.requestId === input.requestId
    && analysisCurrency(line.currencyCode) === currency);
  const matchedNative = matched.reduce((sum, line) => sum + nativeAmount(line), 0);
  let committed = currency === 'USD'
    ? spend.actualUsd + spend.commitmentUsd
    : currency === 'NGN'
      ? spend.actualNgn + spend.commitmentNgn
      : 0;
  const ignored = /draft|returned|rejected|cancelled/i.test(String(input.status || ''));
  if (thisAmount > 0 && !ignored && (!matched.length || matchedNative <= 0)) {
    committed += thisAmount;
  }
  committed = roundMoney(committed);
  const budgetUsd = roundMoney(amounts.budgetValueUsd);
  const budgetNgn = roundMoney(amounts.budgetValueNgn);
  const budget = roundMoney(currency === 'USD' ? budgetUsd : currency === 'NGN' ? budgetNgn : 0);
  const payloadNgn = positive(input.amountNgn);
  const thisAmountNgn = currency === 'USD' && payloadNgn > 0 && payloadNgn !== thisAmount ? payloadNgn : null;
  return {
    currency,
    paymentType: String(input.paymentType || 'Payment').trim() || 'Payment',
    thisAmount,
    thisAmountNgn,
    budget,
    budgetUsd,
    budgetNgn,
    budgetRate: amounts.budgetRate,
    committed,
    variance: roundMoney(budget - committed),
  };
};

export const contractDetail = (project: Parameters<typeof normalizeAmounts>[0]) => {
  const amounts = normalizeAmounts(project);
  if (amounts.contractValueUsd > 0 && amounts.contractValueNgn > 0 && amounts.budgetRate) {
    return `USD ${amounts.contractValueUsd.toLocaleString('en-NG')} · NGN ${amounts.contractValueNgn.toLocaleString('en-NG')} · rate ${amounts.budgetRate.toLocaleString('en-NG')}`;
  }
  if (amounts.contractValueUsd > 0 && !amounts.budgetRate) return 'USD contract · budget rate not set';
  if (amounts.contractValueUsd > 0 && amounts.budgetRate) return `At ₦${amounts.budgetRate.toLocaleString('en-NG')} per USD`;
  return 'Naira contract';
};
