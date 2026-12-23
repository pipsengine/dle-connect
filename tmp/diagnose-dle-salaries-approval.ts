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
  const { getPayrollRun, listPayrollAudit } = await import('../apps/dashboard/lib/payroll-run-store');
  const runId = 'payroll-2026-12-salaried-DLE';
  const run = await getPayrollRun(runId);
  const { audit, ...rest } = (run || {}) as Record<string, unknown> & { audit?: unknown[] };
  console.log('RUN', JSON.stringify(rest, null, 2));
  void listPayrollAudit;
  const { getDleEnterpriseDbPool } = await import('../apps/dashboard/lib/dle-enterprise-db');
  const pool = await getDleEnterpriseDbPool();
  const result = await pool.request().input('run', runId).query(`
    SELECT TOP (120) [at], user_name, role_name, action, old_value, new_value, reason, comment
    FROM [hris].[PayrollRunAudit] WHERE run_id = @run OR record_ref = @run ORDER BY [at] DESC`);
  for (const row of result.recordset.reverse()) {
    console.log([new Date(row.at).toISOString(), row.user_name, row.role_name, row.action, `${row.old_value ?? ''} -> ${row.new_value ?? ''}`, row.reason || '', row.comment || ''].join(' | '));
  }
  process.exit(0);
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
