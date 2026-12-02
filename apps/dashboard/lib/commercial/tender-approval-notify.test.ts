import assert from 'node:assert/strict';
import {
  commercialEmailSalutationName,
  isChairmanCommercialRecipient,
} from './tender-approval-notify';

assert.equal(isChairmanCommercialRecipient({ email: 'tap@dormanlongeng.com', name: 'Timi Austen-Peters' }), true);
assert.equal(isChairmanCommercialRecipient({ email: 'tap@dormanlongeng.com' }), true);
assert.equal(isChairmanCommercialRecipient({ name: 'Timi Austen-Peters' }), true);
assert.equal(isChairmanCommercialRecipient({ name: 'Miss Oluwatamilayo Anuoluwa Austen-Peters' }), false);
assert.equal(isChairmanCommercialRecipient({ email: 'someone@dormanlongeng.com', name: 'Chinwe Iloh' }), false);

assert.equal(commercialEmailSalutationName({ email: 'tap@dormanlongeng.com', name: 'Timi Austen-Peters' }), 'Sir');
assert.equal(commercialEmailSalutationName({ name: 'Mrs. CHINWE NATASHA ILOH' }), 'CHINWE');

console.log('tender-approval-notify.test.ts passed');
