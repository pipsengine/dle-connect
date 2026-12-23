import sql from 'mssql';
import { fetchCbnNfemRates, pickCbnHighestUsdRate, utcDayIso } from '@/lib/cbn-nfem-rate';
import { getDleEnterpriseDbPool } from '@/lib/dle-enterprise-db';
import { ensureFinanceDb } from '@/lib/finance-intelligence/store';
import { roundMoney } from '@/lib/payroll-package-lines';
import { resolvePayCurrency } from '@/lib/payroll-currency';
import { payrollSalariesSummaryLockDate } from '@/lib/payroll-salaries-summary';
import { ensurePayrollSqlSchema } from '@/lib/payroll-sql-schema';
import { ensureSalaryScheduleOverrideLoaded } from '@/lib/salary-schedule-upload-sql';
import type { PayrollRunFx } from '@/lib/payroll-fx-display';

const compact = (value: unknown) => String(value ?? '').trim();

const periodCode = (period?: string | null) =>
  compact(period).replace(/\//g, '-').replace(/^per-/i, '').slice(0, 7);

/** Payroll day, but not a future date — CBN has not published those yet. */
const payrollRateAsOfIso = (period: string, today = new Date()) => {
  const lockIso = utcDayIso(payrollSalariesSummaryLockDate(period));
  const todayIso = utcDayIso(today);
  return lockIso < todayIso ? lockIso : todayIso;
};

export const parseStoredPayrollRunFx = (value: unknown, period: string): PayrollRunFx | null => {
  if (!value || typeof value !== 'object') return null;
  const row = value as { rate?: unknown; rateDate?: unknown; source?: unknown; kind?: unknown };
  const rate = Number(row.rate);
  if (!(rate > 0)) return null;
  return {
    rate: roundMoney(rate),
    rateDate: compact(row.rateDate).slice(0, 10),
    source: compact(row.source) || 'Payroll run',
    kind: row.kind === 'market' ? 'market' : 'cbn',
    period,
  };
};

const storedFxFromRunJson = (raw: string, period: string) => {
  try {
    const parsed = JSON.parse(raw) as { usdNgnFx?: unknown };
    return parseStoredPayrollRunFx(parsed?.usdNgnFx, period);
  } catch {
    return null;
  }
};

const storedFxFromSnapshotJson = (raw: string, period: string) => {
  try {
    const parsed = JSON.parse(raw) as { fx?: unknown };
    return parseStoredPayrollRunFx(parsed?.fx, period);
  } catch {
    return null;
  }
};

/** Rate saved on the payroll run. Later CBN publications do not replace it. */
export const readStoredPayrollRunUsdNgnRate = async (period?: string | null): Promise<PayrollRunFx | null> => {
  const normalized = periodCode(period);
  if (!/^\d{4}-\d{2}$/.test(normalized)) return null;
  const pool = await getDleEnterpriseDbPool();
  if (!pool) return null;
  try {
    await ensurePayrollSqlSchema(pool);
    const runs = await pool.request()
      .input('period_code', sql.Char(7), normalized)
      .query(`SELECT run_id, run_json FROM [hris].[PayrollRuns] WHERE period_code = @period_code`);
    const storedRuns = (runs.recordset || [])
      .map((row: { run_id?: string; run_json?: string }) => ({
        id: String(row.run_id || ''),
        fx: storedFxFromRunJson(String(row.run_json || ''), normalized),
      }))
      .filter((row: { id: string; fx: PayrollRunFx | null }) => row.fx);
    const preferred = storedRuns.find((row: { id: string }) => /salaried-DLE$/i.test(row.id)) || storedRuns[0];
    if (preferred?.fx) return preferred.fx;

    const snapshots = await pool.request()
      .input('period_code', sql.Char(7), normalized)
      .query(`
SELECT s.snapshot_json
FROM [hris].[PayrollRunSnapshots] s
INNER JOIN [hris].[PayrollRuns] r ON r.run_id = s.run_id
WHERE r.period_code = @period_code
`);
    for (const row of snapshots.recordset || []) {
      const fx = storedFxFromSnapshotJson(String(row.snapshot_json || ''), normalized);
      if (fx) return fx;
    }
  } catch (error) {
    console.warn('[payroll-fx] stored payroll-run rate skipped', error);
  }
  return null;
};

/**
 * USD→NGN rate for the payroll run. A computed run keeps the rate saved on
 * that run. Until a run is computed, the latest Central Bank of Nigeria NFEM
 * publication on or before the payroll day is used.
 * A stored schedule or finance rate is used only when the CBN feed cannot be read.
 */
export const resolvePayrollRunUsdNgnRate = async (period?: string | null): Promise<PayrollRunFx | null> => {
  const normalized = periodCode(period);
  if (!/^\d{4}-\d{2}$/.test(normalized)) return null;
  const stored = await readStoredPayrollRunUsdNgnRate(normalized);
  if (stored) return stored;
  const asOfIso = payrollRateAsOfIso(normalized);

  try {
    const rows = await fetchCbnNfemRates();
    const picked = pickCbnHighestUsdRate(rows, asOfIso);
    if (picked) {
      return {
        rate: picked.rate,
        rateDate: picked.rateDate,
        source: 'Central Bank of Nigeria NFEM highest rate',
        kind: 'cbn',
        period: normalized,
      };
    }
  } catch (error) {
    console.warn('[payroll-fx] CBN NFEM rate skipped', error);
  }

  const lockDate = payrollSalariesSummaryLockDate(normalized);
  const lockIso = lockDate.toISOString().slice(0, 10);

  try {
    const schedule = await ensureSalaryScheduleOverrideLoaded(normalized);
    const locked = schedule?.parsed?.lockedUsdNgnRate;
    if (locked && Number(locked.rate) > 0) {
      return {
        rate: roundMoney(Number(locked.rate)),
        rateDate: compact(locked.rateDate).slice(0, 10) || lockIso,
        source: compact(locked.source) || 'Salary schedule',
        kind: 'cbn',
        period: normalized,
      };
    }
  } catch (error) {
    console.warn('[payroll-fx] salary schedule rate skipped', error);
  }

  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return null;
  try {
    const result = await pool.request()
      .input('onDate', sql.Date, lockDate)
      .query(`
SELECT TOP 1 [RateDate], [Rate], [Source]
FROM [finance].[FxRates]
WHERE [FromCurrency] = N'USD'
  AND [ToCurrency] = N'NGN'
  AND [RateDate] <= @onDate
  AND [Rate] > 0
  AND ([Source] IS NULL OR [Source] NOT LIKE N'%seed%')
ORDER BY [RateDate] DESC
`);
    const row = result.recordset?.[0] as { RateDate?: unknown; Rate?: unknown; Source?: unknown } | undefined;
    const rate = Number(row?.Rate || 0);
    if (!(rate > 0)) return null;
    const source = compact(row?.Source) || 'finance.FxRates';
    const rateDate = row?.RateDate
      ? new Date(String(row.RateDate)).toISOString().slice(0, 10)
      : lockIso;
    return {
      rate: roundMoney(rate),
      rateDate,
      source,
      kind: /cbn/i.test(source) ? 'cbn' : 'market',
      period: normalized,
    };
  } catch (error) {
    console.warn('[payroll-fx] stored USD/NGN rate skipped', error);
    return null;
  }
};

export const payrollFxForEmployeePackage = async (input: {
  payCurrency?: string | null;
  payrollGroup?: string | null;
  salaryGrade?: string | null;
  jobGrade?: string | null;
  businessUnit?: string | null;
  period?: string | null;
}): Promise<PayrollRunFx | null> => {
  const currency = resolvePayCurrency(input);
  if (currency !== 'USD') return null;
  return resolvePayrollRunUsdNgnRate(input.period);
};
