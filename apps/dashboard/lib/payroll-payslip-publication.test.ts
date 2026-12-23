import assert from 'node:assert/strict';
import { recordsForPayslipPublication, PAYSLIP_REQUIRES_RELEASED_RESULT } from './payroll-payslip-publication';

const released = [{ employeeCode: 'P0289', netPay: 764210.71 }];
const published = recordsForPayslipPublication(released);

assert.equal(published, released, 'payslip publication must keep the released payroll rows');
assert.equal(published[0].netPay, 764210.71);
assert.throws(() => recordsForPayslipPublication([]), new RegExp(PAYSLIP_REQUIRES_RELEASED_RESULT));
assert.throws(() => recordsForPayslipPublication(null), new RegExp(PAYSLIP_REQUIRES_RELEASED_RESULT));

console.log('payroll-payslip-publication.test.ts: ok');
