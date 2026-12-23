import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const repo = process.cwd();
for (const file of ['.env.local', '.env', 'apps/dashboard/.env.local', 'apps/dashboard/.env', 'deployment/iis/site/.env', 'deployment/iis/site/apps/dashboard/.env']) {
  const full = path.join(repo, file);
  if (!existsSync(full)) continue;
  for (const line of readFileSync(full, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (!(key in process.env)) process.env[key] = value;
  }
}

const main = async () => {
  const { getPayrollRunForPeriod, listPayrollRuns, readPayrollSnapshot } = await import('../apps/dashboard/lib/payroll-run-store');
  const { isDleUsdPayrollEmployee } = await import('../apps/dashboard/lib/payroll-bank-schedule-packs');
  const { readPayrollEmployees } = await import('../apps/dashboard/lib/payroll-employee-source');
  const { calculatePayrollForPeriod } = await import('../apps/dashboard/lib/payroll-calculation-service');

  const period = '2026-12';
  const runs = (await listPayrollRuns()).filter((r) => r.period === period);
  console.log('Runs for 2026-12:', runs.map((r) => ({ id: r.id, pack: r.pack, company: r.company, currency: (r as any).currency, status: r.status, count: (r as any).employeeCount })));

  const dir = (await readPayrollEmployees()).employees;
  const dirUsd = dir.filter((e) => isDleUsdPayrollEmployee(e as any));
  console.log('Directory USD employees:', dirUsd.map((e) => ({ code: e.employeeCode, name: e.fullName, payCurrency: e.payCurrency, payrollGroup: e.payrollGroup, company: e.company, status: (e as any).status })));

  const salariedRun = await getPayrollRunForPeriod(period, 'salaried', 'DLE');
  if (salariedRun) {
    const snap = await readPayrollSnapshot(salariedRun.id);
    const snapUsd = (snap?.records || []).filter((r) => isDleUsdPayrollEmployee(r as any));
    console.log('Salaried DLE snapshot total:', snap?.records?.length || 0, 'USD in snapshot:', snapUsd.map((r) => ({ code: r.employeeCode, name: r.fullName, payCurrency: r.payCurrency, payrollGroup: r.payrollGroup, company: (r as any).company })));
  }

  const calc = await calculatePayrollForPeriod(period, { pack: 'salaried', company: 'DLE' });
  const calcUsd = calc.records.filter((r) => isDleUsdPayrollEmployee(r as any));
  console.log('Live calc salaried DLE total:', calc.records.length, 'USD in live calc:', calcUsd.map((r) => ({ code: r.employeeCode, name: r.fullName, payCurrency: r.payCurrency, payrollGroup: r.payrollGroup, company: (r as any).company })));

  process.exit(0);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
