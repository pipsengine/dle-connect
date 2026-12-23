import sql from 'mssql';
import { getDleEnterpriseDbPool, loadWorkspaceEnv } from '../apps/dashboard/lib/dle-enterprise-db';
import {
  approvedAnnualLeaveDaysForYear,
  employeeMatchKeys,
  isCountableLeaveAllowanceEvent,
  LEAVE_ALLOWANCE_MINIMUM_ANNUAL_DAYS,
} from '../apps/dashboard/lib/leave-allowance-policy';
import { readPayrollLeaveAllowanceEvents } from '../apps/dashboard/lib/payroll-leave-allowance-store';
import { normalizePayrollMatchKey } from '../apps/dashboard/lib/sage-people-payroll-store';

loadWorkspaceEnv();

const TARGETS = [
  { code: 'P0045', bare: '0045', name: 'Mr KOLAWOLE OJO OLOKO', grade: 'SS5', expected: 316108.32 },
  { code: 'P0315', bare: '0315', name: 'Mr EMEKA ONYEKA', grade: 'SS5', expected: 229200.24 },
  { code: 'P0316', bare: '0316', name: 'Mr CHUKWUMA NDUKWE', grade: 'JS2B', expected: 145472.64 },
  { code: 'P0320', bare: '0320', name: 'Mr ADEDIRAN DAWODU', grade: 'SS4', expected: 266268.12 },
  { code: 'P0330', bare: '0330', name: 'Mr. OLUKUNLE OYELEYE', grade: 'SS3', expected: 266268.12 },
  { code: 'P0380', bare: '0380', name: 'Mr LEONARD AMANZE', grade: 'SS5', expected: 219717.0 },
  { code: 'P0387', bare: '0387', name: 'Miss OMOTOLANI AGBOOLA', grade: 'SS4', expected: 183654.0 },
  { code: 'P0445', bare: '0445', name: 'Mr SAMSON CHIDINDU EZEMA', grade: 'SS3', expected: 207212.4 },
  { code: 'P0455', bare: '0455', name: 'IDRIS ASIPITA ABUBAKAR', grade: 'MGT7', expected: 999098.7 },
];

const pCode = (value: unknown) => {
  const text = String(value || '').trim().toUpperCase();
  const match = text.match(/\bP?(\d{3,5})\b/);
  if (!match) return '';
  return `P${match[1].padStart(4, '0')}`;
};

const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');

const codeList = TARGETS.flatMap((t) => [t.code, t.bare]);
const req = pool.request();
codeList.forEach((c, i) => req.input(`c${i}`, sql.NVarChar(40), c));
const inSql = codeList.map((_, i) => `@c${i}`).join(', ');

const appsRes = await req.query(`
SELECT Id, EmployeeId, FullName, LeaveType,
       CONVERT(varchar(10), StartDate, 23) AS StartDate,
       CONVERT(varchar(10), EndDate, 23) AS EndDate,
       Days, StatusName, SourceSystem
FROM [hris].[LeaveApplications]
WHERE EmployeeId IN (${inSql})
  AND YEAR(StartDate) = 2026
ORDER BY EmployeeId, StartDate;
`);

const allEvents = await readPayrollLeaveAllowanceEvents();
const events2026 = allEvents.filter((e) => Number(e.leaveYear) === 2026 || String(e.period || '').startsWith('2026'));

const results = TARGETS.map((t) => {
  const keys = [...new Set([
    ...employeeMatchKeys(t.code, t.code),
    ...employeeMatchKeys(t.bare, t.code),
    normalizePayrollMatchKey(t.code),
    normalizePayrollMatchKey(t.bare),
  ])];

  const apps = (appsRes.recordset as any[]).filter((a) => pCode(a.EmployeeId) === t.code);
  const appLikes = apps.map((a) => ({
    id: String(a.Id),
    employeeId: String(a.EmployeeId),
    leaveType: String(a.LeaveType),
    startDate: String(a.StartDate),
    endDate: String(a.EndDate),
    days: Number(a.Days || 0),
    status: String(a.StatusName),
  }));
  const approvedAnnualDays = approvedAnnualLeaveDaysForYear(appLikes, keys, 2026);

  const myEvents = events2026.filter((e) =>
    pCode(e.employeeCode) === t.code
    || pCode(e.employeeId) === t.code
    || keys.includes(normalizePayrollMatchKey(e.employeeCode))
    || keys.includes(normalizePayrollMatchKey(e.employeeId)),
  );
  const countable = myEvents.filter(isCountableLeaveAllowanceEvent);

  return {
    code: t.code,
    name: t.name,
    grade: t.grade,
    expectedAmount: t.expected,
    approvedAnnualDays2026: approvedAnnualDays,
    eligibleByPolicy: approvedAnnualDays >= LEAVE_ALLOWANCE_MINIMUM_ANNUAL_DAYS,
    apps2026: apps.map((a) => ({
      id: a.Id,
      type: a.LeaveType,
      dates: `${a.StartDate}..${a.EndDate}`,
      days: Number(a.Days),
      status: a.StatusName,
      source: a.SourceSystem,
    })),
    eventCount: myEvents.length,
    countableCount: countable.length,
    events2026: myEvents.map((e) => ({
      id: e.id,
      period: e.period,
      code: e.code,
      amount: e.amount,
      status: e.status,
      source: e.source,
      requestId: e.requestId || null,
      countable: isCountableLeaveAllowanceEvent(e),
      lastAudit: e.audit?.slice(-1)?.[0] || null,
    })),
  };
});

console.log(JSON.stringify(results, null, 2));
process.exit(0);
