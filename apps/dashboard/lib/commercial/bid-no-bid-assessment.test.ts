import assert from 'node:assert/strict';
import {
  bidNoBidAssessmentComplete,
  emptyBidNoBidValues,
  gmBidNoBidAssessmentComplete,
  indicatorsForAudience,
  parseBidNoBidAssessment,
  pickBidNoBidValues,
  prefillBidNoBidValues,
  validateBidNoBidAssessment,
} from './bid-no-bid-assessment';

assert.equal(indicatorsForAudience('gm').map((item) => item.number).join(','), '9,11,12,15,16,17,18');
assert.equal(indicatorsForAudience('preparer').some((item) => item.number === 9), false);

const preparer = emptyBidNoBidValues();
assert.equal(Object.keys(validateBidNoBidAssessment(preparer, 'submit', 'preparer')).length, 0);
assert.equal(bidNoBidAssessmentComplete({ values: preparer }), true);
assert.equal(gmBidNoBidAssessmentComplete({ values: preparer }), false);

const gm = emptyBidNoBidValues();
gm.capitalAvailability = 'Within facility';
gm.equipment = 'None';
gm.labour = 'Stable';
gm.subcontractorAssessment = 'N/A';
gm.contractTerms = 'Standard';
gm.market = 'Stable';
assert.equal(Object.keys(validateBidNoBidAssessment(gm, 'submit', 'gm')).length, 0);
assert.equal(gmBidNoBidAssessmentComplete({ values: gm }), true);

const prefilled = prefillBidNoBidValues({
  title: 'Title A',
  description: 'Scope A',
  clientName: 'Client A',
  submissionDeadline: '2026-10-21',
  commercialKind: 'ITT',
  enquiryRef: 'CR-1',
  category: 'Oil & Gas',
  estimatedValue: 1000,
}, null, '2026-10-20');
assert.equal(prefilled.proposalTitle, 'Title A');
assert.equal(prefilled.opportunityType, 'ITT');
assert.equal(pickBidNoBidValues(prefilled, 'gm').capitalAvailability, '');

const parsed = parseBidNoBidAssessment(JSON.stringify({ values: gm, gmCompletedBy: 'Chinwe' }));
assert.equal(parsed?.gmCompletedBy, 'Chinwe');

console.log('bid-no-bid-assessment.test.ts passed');
