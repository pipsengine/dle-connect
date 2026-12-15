import { loadWorkspaceEnv } from '../apps/dashboard/lib/dle-enterprise-db';
import { isCountableLeaveAllowanceEvent } from '../apps/dashboard/lib/leave-allowance-policy';
import {
  readPayrollLeaveAllowanceEvents,
  readSageLeaveAllowanceEvents,
} from '../apps/dashboard/lib/payroll-leave-allowance-store';
import { normalizePayrollMatchKey } from '../apps/dashboard/lib/sage-people-payroll-store';

loadWorkspaceEnv();

const CODES = [
  'P0457', 'P0413', 'P0000', 'P0380', 'P0468', 'P0464', 'P0463',
  'P0469', 'P0458', 'P0364', 'P0467', 'P0445', 'P0385',
];

const pCode = (value: unknown) => {
  const text = String(value || '').trim().toUpperCase();
  const match = text.match(/\bP?\d{3,5}\b/);
  if (!match) return '';
  const raw = match[0];
  return raw.startsWith('P') ? raw : `P${raw.padStart(4, '0')}`;
};

const matchesCode = (event: { employeeId?: string; employeeCode?: string }, code: string) =>
  pCode(event.employeeCode) === code
  || pCode(event.employeeId) === code
  || normalizePayrollMatchKey(event.employeeCode || '') === normalizePayrollMatchKey(code)
  || normalizePayrollMatchKey(event.employeeId || '') === normalizePayrollMatchKey(code);

const [storeEvents, sageEvents] = await Promise.all([
  readPayrollLeaveAllowanceEvents(),
  readSageLeaveAllowanceEvents().catch((error) => {
    console.error('SAGE_READ_FAILED', error instanceof Error ? error.message : error);
    return [] as Awaited<ReturnType<typeof readSageLeaveAllowanceEvents>>;
  }),
]);

const store2026 = storeEvents.filter((event) => Number(event.leaveYear) === 2026);
const sage2026 = sageEvents.filter((event) => Number(event.leaveYear) === 2026 || String(event.period || '').startsWith('2026'));

const rows = CODES.map((code) => {
  const store = store2026.filter((event) => matchesCode(event, code));
  const sage = sage2026.filter((event) => matchesCode(event, code));
  const countableStore = store.filter(isCountableLeaveAllowanceEvent);
  const countableSage = sage.filter(isCountableLeaveAllowanceEvent);
  return {
    code,
    storeEvents: store.map((e) => `${e.period} ${e.status} ${e.code} ₦${e.amount} (${e.source})`),
    sagePaid: sage.map((e) => `${e.period} ${e.status} ${e.code} ₦${e.amount}`),
    received: countableStore.length > 0 || countableSage.length > 0,
  };
});

console.log(JSON.stringify({
  year: 2026,
  sageEventCount2026: sage2026.length,
  storeEventCount2026: store2026.length,
  receivedCount: rows.filter((row) => row.received).length,
  received: rows.filter((row) => row.received),
  none: rows.filter((row) => !row.received).map((row) => row.code),
  detail: rows,
}, null, 2));

process.exit(0);
