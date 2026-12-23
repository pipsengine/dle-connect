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
  const { getPayrollRunForPeriod, readPayrollSnapshot } = await import('../apps/dashboard/lib/payroll-run-store');
  const { buildPayrollCalculationFromSnapshot } = await import('../apps/dashboard/lib/payroll-calculation-service');
  const { isDleUsdPayrollEmployee } = await import('../apps/dashboard/lib/payroll-bank-schedule-packs');
  const { buildOfficialPayrollExcelWorksheets } = await import('../apps/dashboard/lib/payroll-official-excel-export');
  const { readPayrollEmployees } = await import('../apps/dashboard/lib/payroll-employee-source');

  const period = '2026-12';
  const run = await getPayrollRunForPeriod(period, 'salaried', 'DLE', 'dle-usd');
  if (!run) throw new Error('DLE USD run not found');
  const snapshot = await readPayrollSnapshot(run.id);
  const calc = await buildPayrollCalculationFromSnapshot(period, snapshot!);
  const usdRecords = calc.records.filter((r) => isDleUsdPayrollEmployee(r as any) && !r.isDailyRate);
  const dir = (await readPayrollEmployees()).employees;

  const worksheets = await buildOfficialPayrollExcelWorksheets({
    report: 'payroll-register',
    pack: 'salaried',
    period,
    periodLabel: 'December 2026 · DLE · Salaries',
    salariedRecords: usdRecords,
    dayrateRecords: [],
    directoryEmployees: dir,
    currencyScope: 'usd',
    company: 'DLE',
  });

  console.log('Run:', run.id, 'Snapshot records:', calc.records.length, 'USD records:', usdRecords.length);
  console.log('Worksheets:', worksheets.map((w) => ({ sheetName: w.sheetName, rows: w.rows.length })));
  console.log('Employees:', usdRecords.map((r) => `${r.employeeCode} ${r.fullName} (${r.payCurrency})`));
  process.exit(0);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
