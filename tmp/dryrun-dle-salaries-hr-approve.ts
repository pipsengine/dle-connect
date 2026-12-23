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

const step = async (label: string, fn: () => Promise<unknown>) => {
  try {
    const result = await fn();
    console.log(`OK   ${label}`, result ?? '');
  } catch (error) {
    console.log(`FAIL ${label}:`, error instanceof Error ? error.message : error);
  }
};

const main = async () => {
  const period = '2026-12';
  const { calculatePayrollForPeriod } = await import('../apps/dashboard/lib/payroll-calculation-service');
  const { assertStoredDayrateScheduleVisible } = await import('../apps/dashboard/lib/dayrate-schedule-upload-sql');
  const { assertStoredSalaryScheduleVisible } = await import('../apps/dashboard/lib/salary-schedule-upload-sql');

  await step('live calculation (forceRefresh, salaried DLE)', async () => {
    const calc = await calculatePayrollForPeriod(period, { forceRefresh: true, pack: 'salaried', company: 'DLE' });
    const blocked = calc.records.filter((r: any) => (r.exceptions || []).some((e: any) => /block/i.test(String(e.severity || e.level || ''))));
    return { records: calc.records.length, blocked: calc.summary.blocked, exceptionCount: (calc.summary as any).exceptionCount, blockedPeople: blocked.slice(0, 20).map((r: any) => `${r.employeeCode} ${r.fullName}`) };
  });
  await step('assertStoredDayrateScheduleVisible', () => assertStoredDayrateScheduleVisible(period));
  await step('assertStoredSalaryScheduleVisible', () => assertStoredSalaryScheduleVisible(period));
  process.exit(0);
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
