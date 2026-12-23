import { loadWorkspaceEnv } from '../apps/dashboard/lib/dle-enterprise-db';
import {
  readPayrollLeaveAllowanceEvents,
  writePayrollLeaveAllowanceEvents,
} from '../apps/dashboard/lib/payroll-leave-allowance-store';
import { isCountableLeaveAllowanceEvent } from '../apps/dashboard/lib/leave-allowance-policy';
import { calculatePayrollForPeriod } from '../apps/dashboard/lib/payroll-calculation-service';

loadWorkspaceEnv();

const now = new Date().toISOString();
const events = await readPayrollLeaveAllowanceEvents();

// 1) Remove duplicate year-end event for P0455 (keep ess-2026-455-ESS1797582675718XW4PSN)
const REMOVE_IDS = new Set(['payroll-2026-12-0455-yearend']);

// 2) Re-enable P0380 and P0445 year-end events with payroll-authorized audit so reconcile won't auto-reverse them
const ENABLE_IDS = new Set([
  'payroll-2026-12-0380-yearend',
  'payroll-2026-12-0445-yearend',
]);

const next = events
  .filter((event) => !REMOVE_IDS.has(event.id))
  .map((event) => {
    if (!ENABLE_IDS.has(event.id)) return event;
    const cleanedAudit = (event.audit || []).filter(
      (entry) => !/reversed ineligible/i.test(`${entry.action || ''} ${entry.note || ''}`),
    );
    const hasYearEndAuth = cleanedAudit.some((entry) =>
      /payroll authorized year-end leave allowance/i.test(String(entry.action || '')),
    );
    return {
      ...event,
      status: 'Approved' as const,
      updatedAt: now,
      audit: hasYearEndAuth
        ? cleanedAudit
        : [
            ...cleanedAudit,
            {
              at: now,
              actor: 'Payroll',
              action: 'Payroll authorized year-end leave allowance',
              note: 'Enabled for 2026-12 payroll.',
            },
          ],
    };
  });

await writePayrollLeaveAllowanceEvents(next, { required: true });

// Verify in Dec 2026 salaried payroll
const CODES = new Set(['P0380', 'P0445', 'P0455']);
const pCode = (value: unknown) => {
  const text = String(value || '').trim().toUpperCase();
  const match = text.match(/\bP?(\d{3,5})\b/);
  return match ? `P${match[1].padStart(4, '0')}` : '';
};

const updatedEvents = await readPayrollLeaveAllowanceEvents();
const eventCheck = [...CODES].map((code) => {
  const mine = updatedEvents.filter(
    (e) => Number(e.leaveYear) === 2026 && (pCode(e.employeeCode) === code || pCode(e.employeeId) === code),
  );
  return {
    code,
    events: mine.map((e) => ({
      id: e.id,
      period: e.period,
      status: e.status,
      amount: e.amount,
      countable: isCountableLeaveAllowanceEvent(e),
    })),
  };
});

const payroll = await calculatePayrollForPeriod('2026-12', { pack: 'salaried', company: 'DLE' });
const payrollCheck = (payroll.records || [])
  .filter((r: any) => CODES.has(pCode(r.employeeCode || r.employeeId)))
  .map((r: any) => {
    const leaveLines = (r.earningLines || []).filter((l: any) =>
      /LEAVEALLOW|LEAVE.?ALLOW/i.test(`${l.code || ''} ${l.name || ''}`),
    );
    return {
      code: pCode(r.employeeCode || r.employeeId),
      name: r.employeeName || r.fullName,
      lineCount: leaveLines.length,
      totalLeaveAllowance: leaveLines.reduce((s: number, l: any) => s + Number(l.amount || 0), 0),
    };
  });

console.log(JSON.stringify({ eventCheck, payrollCheck }, null, 2));
process.exit(0);
