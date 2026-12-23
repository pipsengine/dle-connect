/**
 * Payroll USD/NGN uses the rate saved on the run, not a later CBN day.
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/lib/payroll-run-fx.test.ts
 */
import assert from 'node:assert/strict';
import { parseStoredPayrollRunFx } from './payroll-run-fx';

const stored = parseStoredPayrollRunFx({
  rate: 1399,
  rateDate: '2026-12-17',
  source: 'Central Bank of Nigeria NFEM highest rate',
  kind: 'cbn',
}, '2026-12');

assert.equal(stored?.rate, 1399);
assert.equal(stored?.rateDate, '2026-12-17');
assert.equal(stored?.period, '2026-12');
assert.equal(parseStoredPayrollRunFx({ rate: 0 }, '2026-12'), null);
assert.equal(parseStoredPayrollRunFx(null, '2026-12'), null);

const laterLive = { rate: 1400, rateDate: '2026-12-18' };
assert.equal(stored?.rate, 1399);
assert.notEqual(stored?.rate, laterLive.rate);

console.log('payroll-run-fx.test.ts ok');
