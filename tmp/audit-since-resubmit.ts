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
  const { getDleEnterpriseDbPool } = await import('../apps/dashboard/lib/dle-enterprise-db');
  const { listPayrollRunsForPeriod } = await import('../apps/dashboard/lib/payroll-run-store');
  const pool = await getDleEnterpriseDbPool();
  const result = await pool.request().query(`
    SELECT [at], run_id, user_name, role_name, action, old_value, new_value, reason, comment
    FROM [hris].[PayrollRunAudit] WHERE [at] >= '2026-12-21T12:00:00' AND run_id LIKE 'payroll-2026-12%' ORDER BY [at]`);
  for (const row of result.recordset) {
    console.log([new Date(row.at).toISOString(), row.run_id, row.user_name, row.role_name, row.action, `${String(row.old_value ?? '').slice(0, 40)} -> ${String(row.new_value ?? '').slice(0, 40)}`, row.reason || '', row.comment || ''].join(' | '));
  }
  const runs = await listPayrollRunsForPeriod('2026-12');
  console.log('\nCURRENT STATUS');
  for (const run of runs) console.log(run.id, '|', run.status, '| submitted', run.submittedAt, '| hr', run.hrReviewedBy, run.hrReviewedAt);
  process.exit(0);
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
