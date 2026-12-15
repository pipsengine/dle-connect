import assert from 'node:assert/strict';
import { paymentAmountPaid, paymentBalance, readPaymentDisbursements } from './payment-disbursements.ts';

const treasury = {
  disbursements: [
    { id: 'a', amount: 10000.01, currencyCode: 'NGN', kind: 'partial' },
    { id: 'b', amount: 2500, currencyCode: 'NGN', kind: 'partial' },
  ],
};

assert.equal(paymentAmountPaid(treasury), 12500.01);
assert.equal(paymentBalance(20000, treasury), 7499.99);
assert.equal(paymentBalance(12500.01, treasury), 0);
assert.equal(readPaymentDisbursements({ disbursements: [{ amount: 0 }] }).length, 0);
assert.equal(paymentAmountPaid(null), 0);

console.log('payment-disbursements.test.ts: ok');
