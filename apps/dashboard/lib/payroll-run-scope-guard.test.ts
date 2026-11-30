/**
 * A selected schedule must not save against another company's loaded run.
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/lib/payroll-run-scope-guard.test.ts
 */
import assert from 'node:assert/strict';
import { payrollRunScopeMismatchMessage } from './payroll-run-scope-guard';
import { payrollRunIdForScope, resolvePayrollRunScheduleId } from './payroll-run-store';

const dleSalaries = {
  id: 'payroll-2026-10-salaried-DLE',
  pack: 'salaried' as const,
  company: 'DLE' as const,
};
const dlpcSalaries = {
  id: 'payroll-2026-10-salaried-DLPC',
  pack: 'salaried' as const,
  company: 'DLPC' as const,
};

const staleDlpcOnDleCard = payrollRunScopeMismatchMessage(dlpcSalaries, {
  runId: dlpcSalaries.id,
  scheduleId: 'dle-salaries',
  pack: 'salaried',
  company: 'DLE',
});
assert.match(staleDlpcOnDleCard || '', /DLE Salaries/);
assert.match(staleDlpcOnDleCard || '', /DLPC Salaries/);

const matchingDle = payrollRunScopeMismatchMessage(dleSalaries, {
  runId: dleSalaries.id,
  scheduleId: 'dle-salaries',
  pack: 'salaried',
  company: 'DLE',
});
assert.equal(matchingDle, null);

const dleUsd = {
  id: 'payroll-2026-10-salaried-DLE-usd',
  pack: 'salaried' as const,
  company: 'DLE' as const,
  scheduleId: 'dle-usd' as const,
};

const usdAgainstNgnRun = payrollRunScopeMismatchMessage(dleSalaries, {
  runId: dleSalaries.id,
  scheduleId: 'dle-usd',
  pack: 'salaried',
  company: 'DLE',
});
assert.match(usdAgainstNgnRun || '', /DLE USD/);
assert.match(usdAgainstNgnRun || '', /DLE Salaries/);

const matchingUsd = payrollRunScopeMismatchMessage(dleUsd, {
  runId: dleUsd.id,
  scheduleId: 'dle-usd',
  pack: 'salaried',
  company: 'DLE',
});
assert.equal(matchingUsd, null);

const ngnAgainstUsdRun = payrollRunScopeMismatchMessage(dleUsd, {
  runId: dleUsd.id,
  scheduleId: 'dle-salaries',
  pack: 'salaried',
  company: 'DLE',
});
assert.match(ngnAgainstUsdRun || '', /DLE Salaries/);
assert.match(ngnAgainstUsdRun || '', /DLE USD/);

const companyOnly = payrollRunScopeMismatchMessage(dlpcSalaries, {
  runId: dlpcSalaries.id,
  pack: 'salaried',
  company: 'DLE',
});
assert.match(companyOnly || '', /DLPC Salaries/);

const noRunId = payrollRunScopeMismatchMessage(dlpcSalaries, {
  scheduleId: 'dle-salaries',
  pack: 'salaried',
  company: 'DLE',
});
assert.equal(noRunId, null);

assert.equal(payrollRunIdForScope('2026-10', 'salaried', 'DLE', 'dle-salaries'), 'payroll-2026-10-salaried-DLE');
assert.equal(payrollRunIdForScope('2026-10', 'salaried', 'DLE', 'dle-usd'), 'payroll-2026-10-salaried-DLE-usd');
assert.equal(payrollRunIdForScope('2026-10', 'salaried', 'DLPC', 'dlpc-salaries'), 'payroll-2026-10-salaried-DLPC');
assert.equal(
  resolvePayrollRunScheduleId({ id: 'payroll-2026-10-salaried-DLE', pack: 'salaried', company: 'DLE' }),
  'dle-salaries',
);
assert.equal(
  resolvePayrollRunScheduleId({ id: 'payroll-2026-10-salaried-DLE-usd', pack: 'salaried', company: 'DLE' }),
  'dle-usd',
);

console.log('payroll-run-scope-guard tests passed');
