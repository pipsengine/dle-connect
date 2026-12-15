import { getDleEnterpriseDbPool, loadWorkspaceEnv } from '../apps/dashboard/lib/dle-enterprise-db';
import {
  employeeMatchKeys,
  isCountableLeaveAllowanceEvent,
} from '../apps/dashboard/lib/leave-allowance-policy';
import { readPayrollLeaveAllowanceEvents } from '../apps/dashboard/lib/payroll-leave-allowance-store';
import { normalizePayrollMatchKey } from '../apps/dashboard/lib/sage-people-payroll-store';

loadWorkspaceEnv();

const PEOPLE = [
  { code: 'P0457', name: 'Miss OLUWATAMILAYO ANUOLUWA AUSTEN-PETERS', annualDays: 0 },
  { code: 'P0413', name: 'Mr CHRIS IJELI', annualDays: 0 },
  { code: 'P0000', name: 'Mr DEEN BAKARE', annualDays: 0 },
  { code: 'P0380', name: 'Mr LEONARD AMANZE', annualDays: 0 },
  { code: 'P0468', name: 'Mr. BANKOLE OMOLOLU', annualDays: 0 },
  { code: 'P0464', name: 'Mr. PHILLIPS AYODEJI', annualDays: 0 },
  { code: 'P0463', name: 'Mrs CHINWE NATASHA ILOH', annualDays: 0 },
  { code: 'P0469', name: 'Mrs. GRACE OKEKE', annualDays: 0 },
  { code: 'P0458', name: 'Mrs. MAMORA OLUWAFUNMI ABIODUN', annualDays: 0 },
  { code: 'P0364', name: 'NKEIRU MGBEOJI', annualDays: 0 },
  { code: 'P0467', name: 'Mr. ADESHINA ADESEGUN FAWAZ', annualDays: 5 },
  { code: 'P0445', name: 'Mr SAMSON CHIDINDU EZEMA', annualDays: 7 },
  { code: 'P0385', name: 'Mr IFEANYICHUKWU EMESIANA', annualDays: 9 },
] as const;

const compact = (value: unknown) => String(value || '').trim();
const pCode = (value: unknown) => {
  const text = compact(value).toUpperCase();
  const match = text.match(/\bP?\d{3,5}\b/);
  if (!match) return '';
  const raw = match[0];
  return raw.startsWith('P') ? raw : `P${raw.padStart(4, '0')}`;
};

const keysFor = (code: string) => {
  const bare = code.replace(/^P/i, '');
  return [...new Set([
    ...employeeMatchKeys(code, code),
    ...employeeMatchKeys(bare, code),
    normalizePayrollMatchKey(code),
    normalizePayrollMatchKey(bare),
    normalizePayrollMatchKey(bare.replace(/^0+/, '')),
    code.toUpperCase(),
    bare,
  ].filter(Boolean))];
};

const main = async () => {
  const events = await readPayrollLeaveAllowanceEvents();
  const yearEvents = events.filter((event) => Number(event.leaveYear) === 2026);

  // Also check Sage payroll DB leave allowance lines if accessible via store events only first.
  const rows = PEOPLE.map((person) => {
    const keys = keysFor(person.code);
    const mine = yearEvents.filter((event) => {
      const eventKeys = [event.employeeId, event.employeeCode].map(normalizePayrollMatchKey);
      return eventKeys.some((key) => keys.includes(key))
        || pCode(event.employeeCode) === person.code
        || pCode(event.employeeId) === person.code;
    });
    const countable = mine.filter(isCountableLeaveAllowanceEvent);
    const reversed = mine.filter((event) => event.status === 'Reversed');
    return {
      code: person.code,
      name: person.name,
      annualLeaveDays2026: person.annualDays,
      hasAnyLeaveAllowanceEvent: mine.length > 0,
      hasReceivedOrQueued: countable.length > 0,
      events: mine.map((event) => ({
        period: event.period,
        status: event.status,
        amount: event.amount,
        days: event.days,
        source: event.source,
        code: event.code,
        description: event.description,
        requestId: event.requestId || null,
      })),
      countable: countable.map((event) => `${event.period} ${event.status} ₦${event.amount}`),
      reversed: reversed.map((event) => `${event.period} ${event.status} ₦${event.amount}`),
    };
  });

  const withAllowance = rows.filter((row) => row.hasReceivedOrQueued);
  const withAnyEvent = rows.filter((row) => row.hasAnyLeaveAllowanceEvent);
  const none = rows.filter((row) => !row.hasAnyLeaveAllowanceEvent);

  console.log(JSON.stringify({
    year: 2026,
    source: 'payroll-leave-allowance-events.json (Pending Approval / Approved / Posted / Paid countable)',
    totals: {
      checked: rows.length,
      withCountableAllowance: withAllowance.length,
      withAnyEventIncludingReversed: withAnyEvent.length,
      withNoEvent: none.length,
    },
    withCountableAllowance: withAllowance,
    withAnyEventOnly: withAnyEvent.filter((row) => !row.hasReceivedOrQueued),
    withNoEvent: none.map((row) => `${row.code} ${row.name}`),
    all: rows,
  }, null, 2));

  // Optional: confirm whether LeaveAllowance / LEAVEALLOW appears on enterprise earning adjustments for 2026
  const pool = await getDleEnterpriseDbPool();
  if (pool) {
    const codeList = PEOPLE.map((p) => p.code);
    const request = pool.request();
    codeList.forEach((code, index) => request.input(`c${index}`, code));
    try {
      const adj = await request.query(`
SELECT TABLE_SCHEMA, TABLE_NAME
FROM INFORMATION_SCHEMA.TABLES
WHERE TABLE_NAME LIKE N'%LeaveAllow%' OR TABLE_NAME LIKE N'%leave_allow%' OR TABLE_NAME LIKE N'%EarningAdjust%'
ORDER BY TABLE_SCHEMA, TABLE_NAME;
`);
      console.log(JSON.stringify({ relatedTables: adj.recordset }, null, 2));
    } catch (error) {
      console.log(JSON.stringify({ relatedTablesError: String(error) }));
    }
  }
};

await main();
