/**
 * A converted employee must not keep the old code on payroll through final settlement.
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/lib/final-payroll-settlement-overlay.test.ts
 */
import assert from 'node:assert/strict';
import { settlementSupersededByLaterIdentity } from './final-payroll-settlement-overlay';

const directory = [
  {
    employeeId: 'NYSC0030',
    employeeCode: 'NYSC0030',
    accountNo: '0512435050',
    primaryPhone: '09066041603',
    dateJoined: '2026-01-01',
  },
  {
    employeeId: 'L2803',
    employeeCode: 'L2803',
    accountNo: '0512435050',
    primaryPhone: '09066041603',
    dateJoined: '2026-12-01',
  },
  {
    employeeId: 'L2753',
    employeeCode: 'L2753',
    accountNo: '1793945600',
    primaryPhone: '08023336401',
    dateJoined: '2024-07-15',
  },
];

assert.equal(
  settlementSupersededByLaterIdentity({ employeeCode: 'NYSC0030', employeeId: 'NYSC0030' }, directory),
  true,
  'NYSC0030 is superseded by L2803',
);
assert.equal(
  settlementSupersededByLaterIdentity({ employeeCode: 'L2803', employeeId: 'L2803' }, directory),
  false,
  'L2803 is the later identity',
);
assert.equal(
  settlementSupersededByLaterIdentity({ employeeCode: 'L2753', employeeId: 'L2753' }, directory),
  false,
  'a leaver with no later code stays eligible for settlement payroll',
);

console.log('final-payroll-settlement-overlay.test: OK');
