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

const period = process.argv[2] || '2026-12';

const main = async () => {
  const { loadOffshoreEmployeeCodesForPayrollPeriod } = await import('../apps/dashboard/lib/timesheet-entry-store');
  const { dayrateWorkLocationLabel } = await import('../apps/dashboard/lib/dayrate-schedule-template-export');
  const { buildDayrateExportRoster } = await import('../apps/dashboard/lib/dayrate-export-roster');
  const { readPayrollEmployees } = await import('../apps/dashboard/lib/payroll-employee-source');

  const offshoreCodes = await loadOffshoreEmployeeCodesForPayrollPeriod(period);
  const directory = (await readPayrollEmployees()).employees;
  const dirMap = new Map<string, (typeof directory)[number]>();
  for (const row of directory) {
    [row.employeeCode, row.employeeId].map((v) => String(v || '').trim().toUpperCase()).filter(Boolean).forEach((key) => dirMap.set(key, row));
  }
  void buildDayrateExportRoster;
  const { isDailyRatePayrollEmployee } = await import('../apps/dashboard/lib/payroll-employee-classification');
  const { resolvePayrollCompany } = await import('../apps/dashboard/lib/payroll-schedule-scope');
  const active = (row: (typeof directory)[number]) => !/terminat|resign|inactive|retire|exit/i.test(String((row as { status?: string }).status || (row as { employmentStatus?: string }).employmentStatus || ''));
  const contractors = directory.filter((row) => /^C\d/i.test(String(row.employeeCode || '')) && isDailyRatePayrollEmployee(row) && active(row));

  const rows = contractors.map((dir) => {
    const code = String(dir.employeeCode || '').trim().toUpperCase();
    const booked = offshoreCodes.has(code);
    return {
      company: resolvePayrollCompany(dir as never),
      code,
      name: String(dir.fullName || '').trim(),
      workLocation: dayrateWorkLocationLabel(dir.workCenter, booked),
      dirWorkCenter: dir.workCenter || '',
    };
  });

  const summarize = (company: string) => {
    const list = rows.filter((row) => row.company === company);
    return {
      total: list.length,
      offshore: list.filter((row) => row.workLocation === 'Offshore').length,
      onshore: list.filter((row) => row.workLocation === 'Onshore').length,
      offshoreList: list.filter((row) => row.workLocation === 'Offshore').map((row) => `${row.code} ${row.name}${row.dirWorkCenter && /^OFFSHORE/i.test(row.dirWorkCenter) ? ' [directory work centre]' : ''}`),
    };
  };

  console.log(JSON.stringify({
    period,
    contractors: rows.length,
    otherCompany: rows.filter((row) => row.company !== 'DLE' && row.company !== 'DLPC').length,
    offshoreCodesFromTimesheets: offshoreCodes.size,
    DLE: summarize('DLE'),
    DLPC: summarize('DLPC'),
  }, null, 2));
  process.exit(0);
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
