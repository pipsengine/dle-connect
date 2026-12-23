import { loadWorkspaceEnv } from '../apps/dashboard/lib/dle-enterprise-db';
import { calculatePayrollForPeriod } from '../apps/dashboard/lib/payroll-calculation-service';

loadWorkspaceEnv();

const CODES = new Set(['P0045', 'P0315', 'P0316', 'P0320', 'P0330', 'P0380', 'P0387', 'P0445', 'P0455']);
const pCode = (value: unknown) => {
  const text = String(value || '').trim().toUpperCase();
  const match = text.match(/\bP?(\d{3,5})\b/);
  if (!match) return '';
  return `P${match[1].padStart(4, '0')}`;
};

const payroll = await calculatePayrollForPeriod('2026-12', { pack: 'salaried', company: 'DLE' });
const matched = (payroll.records || [])
  .filter((r: any) => CODES.has(pCode(r.employeeCode || r.employeeId)))
  .map((r: any) => {
    const leaveLines = (r.earningLines || []).filter((l: any) =>
      /LEAVEALLOW|LEAVE.?ALLOW/i.test(`${l.code || ''} ${l.name || ''}`),
    );
    return {
      code: pCode(r.employeeCode || r.employeeId),
      name: r.employeeName || r.fullName,
      leaveLines: leaveLines.map((l: any) => ({
        code: l.code,
        name: l.name,
        amount: l.amount,
        source: l.source || null,
      })),
      totalLeaveAllowance: leaveLines.reduce((s: number, l: any) => s + Number(l.amount || 0), 0),
    };
  });

console.log(JSON.stringify(matched, null, 2));
process.exit(0);
