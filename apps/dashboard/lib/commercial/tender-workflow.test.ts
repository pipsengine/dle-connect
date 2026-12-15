import assert from 'node:assert/strict';
import {
  awardedToDleOf,
  clientStatusOf,
  congratulationBody,
  dueReminderSlots,
  bidChoiceOf,
  dateOnly,
  departmentalReviewAllowed,
  internalDeadlineFromExternal,
  internalDeadlineOf,
  stageMatchesActor,
  commercialKindOf,
  commercialReviewOf,
  documentChecklistFor,
  isActiveResponse,
  isPreparationRecord,
  matchesCommercialTab,
  mdDecisionOf,
  awaitsManagingDirector,
  gmBidChoiceOf,
  isCommercialOutcomeRecipient,
  isCommercialTeamRecipient,
  mdDecisionPermitted,
  registerStatusOf,
  overdueOpportunity,
  tenderApprovalBucket,
  preparationOf,
  parseAssignedOfficers,
  assignedOfficersLabel,
  serializeAssignedOfficers,
  reminderKey,
  requiresUrgentAuthorization,
  tenderDraftFromEnquiry,
} from './tender-workflow.ts';

const external = '2026-10-20';
assert.equal(dateOnly(new Date('2026-10-21T00:00:00.000Z')), '2026-10-21');
assert.equal(dateOnly('2026-12-10T00:00:00.000Z'), '2026-12-10');
assert.equal(internalDeadlineFromExternal(external), '2026-10-19', 'internal deadline is 24 elapsed hours earlier in West Africa Time');
assert.equal(internalDeadlineFromExternal('2026-10-16'), '2026-10-15', 'a Friday external deadline moves exactly one elapsed day, including onto a weekday calculation');

const soon = new Date('2026-10-20T00:00:00+01:00');
assert.equal(requiresUrgentAuthorization(external, new Date(soon.getTime() - 10 * 60 * 60 * 1000)), true);
assert.equal(requiresUrgentAuthorization(external, new Date(soon.getTime() - 30 * 60 * 60 * 1000)), false);

const deadline = new Date('2026-10-20T00:00:00+01:00');
const morningThreeDaysOut = new Date('2026-10-17T09:05:00+01:00');
const afternoonSameDay = new Date('2026-10-20T15:05:00+01:00');
const after = new Date('2026-10-21T00:05:00+01:00');
const openedMorning = dueReminderSlots(external, morningThreeDaysOut);
assert.equal(openedMorning.length, 1);
assert.equal(openedMorning[0]?.day, '2026-10-17');
assert.equal(openedMorning[0]?.period, 'am');
const openedAfternoon = dueReminderSlots(external, afternoonSameDay);
assert.ok(openedAfternoon.some((slot) => slot.day === '2026-10-20' && slot.period === 'pm'));
assert.ok(openedAfternoon.length >= 7);
assert.deepEqual(dueReminderSlots(external, after), []);
assert.equal(reminderKey('opp-1', 'internal', openedMorning[0]!), reminderKey('opp-1', 'internal', openedMorning[0]!));
assert.notEqual(reminderKey('opp-1', 'internal', openedMorning[0]!), reminderKey('opp-1', 'external', openedMorning[0]!));

const draft = tenderDraftFromEnquiry({
  title: 'Jetty rehabilitation',
  clientName: 'NPA',
  source: 'Client Direct',
  referenceNo: 'ENQ-100',
  ownerName: 'Enquiry Officer',
  opportunityType: 'Enquiry',
  submissionDeadline: external,
}, new Date('2026-10-01T00:00:00+01:00'));
assert.equal(draft.ownerName, '');
assert.equal(draft.enquiryRef, 'ENQ-100');
assert.equal(draft.closingDate, '2026-10-19');
assert.equal(draft.preparationStatus, 'Not Started');
assert.equal(draft.clientStatus, 'Pending');
assert.equal(draft.awardedToDle, 'Pending Decision');

const decided = { status: 'Open', stage: 'Submitted', clientStatus: 'Awarded', awardedToDle: 'No', preparationStatus: 'Submitted' };
assert.equal(preparationOf(decided), 'Submitted');
assert.equal(preparationOf({ status: 'Open', stage: 'Open', ownerName: '', preparationStatus: 'Not Started', opportunityType: 'Client Tender' }), 'In Progress');
assert.equal(preparationOf({ status: 'Draft', stage: 'Tender/Bid', preparationStatus: 'Not Started' }), 'Not Started');
assert.equal(preparationOf({ status: 'Open', stage: 'Enquiry', ownerName: '', opportunityType: 'Enquiry', preparationStatus: 'In Progress' }), 'Not Started');
assert.equal(clientStatusOf(decided), 'Awarded');
assert.equal(awardedToDleOf(decided), 'No');
assert.equal(awardedToDleOf({ status: 'Awarded', stage: 'Awarded' }), 'Pending Decision');

assert.equal(internalDeadlineOf({ submissionDeadline: '2026-10-21', closingDate: '2001-10-19' }), '2026-10-20');
assert.equal(internalDeadlineOf({ submissionDeadline: '2026-10-15', closingDate: '2026-10-14' }), '2026-10-14');
assert.equal(internalDeadlineOf({ submissionDeadline: '2026-10-21', closingDate: '2026-09-01', deadlineOverrideReason: 'Client moved the internal review' }), '2026-09-01');

const body = congratulationBody('Jetty rehabilitation', 'NPA');
assert.match(body, /CONGRATULATIONS, TEAM DORMAN LONG ENGINEERING/);
assert.match(body, /Jetty rehabilitation/);
assert.match(body, /NPA/);
assert.doesNotMatch(body, /NGN|value|amount/i);

assert.equal(bidChoiceOf({ bidDecision: 'Bid' }), 'Bid');
assert.equal(bidChoiceOf({ bidDecision: 'No Bid' }), 'No Bid');
assert.equal(tenderApprovalBucket({ opportunityType: 'Client Tender', status: 'Draft', stage: 'Tender/Bid' }), 'enquiry');
assert.equal(tenderApprovalBucket({ opportunityType: 'Client Tender', status: 'Open', stage: 'Tender/Bid' }), 'gm');
assert.equal(tenderApprovalBucket({ opportunityType: 'ITT', commercialReview: 'Awaiting Review', status: 'Under Review', stage: 'Proposal Review' }), 'proposal');
assert.equal(tenderApprovalBucket({ opportunityType: 'ITT', commercialReview: 'Awaiting Review', status: 'Under Review', stage: 'GM Commercial Review' }), 'gm');
assert.equal(tenderApprovalBucket({ opportunityType: 'ITT', commercialReview: 'Reviewed', status: 'Under Review', stage: 'MD Decision' }), 'gm');
assert.equal(tenderApprovalBucket({ commercialKind: 'ITT', gmBidDecision: 'Bid', commercialReview: 'Reviewed', status: 'Under Review', stage: 'MD Final Approval' }), 'pending');
assert.equal(tenderApprovalBucket({ commercialKind: 'EOI', gmBidDecision: 'Bid', bidDecision: 'Bid', status: 'Open', stage: 'Bid Preparation' }), 'review');
assert.equal(tenderApprovalBucket({ commercialKind: 'RFQ', gmBidDecision: 'No Bid', bidDecision: 'No Bid', status: 'Closed', stage: 'No Bid' }), 'completed');
assert.equal(tenderApprovalBucket({ opportunityType: 'Client Tender', bidDecision: 'Bid', status: 'Open', stage: 'Bid Preparation', ownerName: 'Ada' }), 'review');
assert.equal(tenderApprovalBucket({ opportunityType: 'Client Tender', bidDecision: 'No Bid', status: 'Closed', stage: 'No Bid' }), 'completed');
assert.equal(tenderApprovalBucket({ opportunityType: 'Enquiry', stage: 'Enquiry' }), 'enquiry');

assert.equal(commercialKindOf({ opportunityType: 'Enquiry', stage: 'Enquiry' }), 'EOI');
assert.equal(commercialKindOf({ commercialKind: 'RFQ', opportunityType: 'Enquiry' }), 'RFQ');
assert.equal(commercialKindOf({ tenderType: 'Request for Quotation' }), 'RFQ');
assert.equal(commercialKindOf({ opportunityType: 'Client Tender' }), 'ITT');
assert.equal(commercialReviewOf({ commercialReview: 'Awaiting Review', status: 'Under Review', opportunityType: 'ITT' }), 'Awaiting Review');
assert.equal(commercialReviewOf({ status: 'Open', opportunityType: 'Client Tender' }), 'Reviewed');
assert.equal(mdDecisionOf({ bidDecision: 'Bid' }), 'BID');
assert.equal(mdDecisionOf({ bidDecision: '' }), 'Pending');
assert.equal(registerStatusOf({ commercialReview: 'Awaiting Review', status: 'Under Review', stage: 'Proposal Review', opportunityType: 'ITT', preparationStatus: 'Not Started' }), 'Awaiting Proposal Review');
assert.equal(registerStatusOf({ commercialReview: 'Awaiting Review', status: 'Under Review', stage: 'GM Commercial Review', opportunityType: 'ITT', preparationStatus: 'Not Started' }), 'Awaiting GM Review');
assert.equal(registerStatusOf({ commercialReview: 'Reviewed', gmBidDecision: 'Bid', status: 'Under Review', stage: 'MD Final Approval', opportunityType: 'RFQ', preparationStatus: 'Not Started' }), 'Awaiting MD Decision');
assert.equal(registerStatusOf({ commercialReview: 'Reviewed', gmBidDecision: 'Bid', status: 'Under Review', stage: 'GM Commercial Approval', commercialKind: 'EOI', preparationStatus: 'Not Started' }), 'Awaiting GM Review');
assert.equal(awaitsManagingDirector({ commercialKind: 'ITT', gmBidDecision: 'Bid' }), true);
assert.equal(awaitsManagingDirector({ commercialKind: 'EOI', gmBidDecision: 'Bid' }), false);
assert.equal(awaitsManagingDirector({ commercialKind: 'RFQ', gmBidDecision: 'No Bid' }), false);
assert.equal(gmBidChoiceOf({ gmBidDecision: 'No Bid' }), 'No Bid');
assert.equal(isCommercialTeamRecipient({ department: 'Proposal', jobTitle: 'Proposal Officer' }), true);
assert.equal(isCommercialTeamRecipient({ department: 'Sales', jobTitle: 'Sales Executive' }), true);
assert.equal(isCommercialTeamRecipient({ jobTitle: 'GM Commercial' }), true);
assert.equal(isCommercialTeamRecipient({ jobTitle: 'Managing Director' }), true);
assert.equal(isCommercialTeamRecipient({ jobTitle: 'CFO' }), false);
assert.equal(isCommercialOutcomeRecipient({ department: 'Proposal', jobTitle: 'Proposal Officer' }), true);
assert.equal(isCommercialOutcomeRecipient({ department: 'Sales', jobTitle: 'Sales Executive' }), true);
assert.equal(isCommercialOutcomeRecipient({ jobTitle: 'Managing Director' }), true);
assert.equal(isCommercialOutcomeRecipient({ jobTitle: 'GM Operations' }), true);
assert.equal(isCommercialOutcomeRecipient({ jobTitle: 'CFO' }), true);
assert.equal(isCommercialOutcomeRecipient({ fullName: 'Miss Oluwatamilayo Anuoluwa Austen-Peters' }), true);
assert.equal(isCommercialOutcomeRecipient({ email: 'tap@dormanlongeng.com', fullName: 'Timi Austen-Peters' }), true);
assert.equal(isCommercialOutcomeRecipient({ department: 'Engineering', jobTitle: 'Engineer' }), false);
assert.equal(registerStatusOf({ commercialReview: 'Reviewed', bidDecision: 'Bid', status: 'Open', stage: 'Bid Preparation', opportunityType: 'ITT', preparationStatus: 'Not Started' }), 'Not Started');
assert.equal(registerStatusOf({ commercialReview: 'Reviewed', bidDecision: 'Bid', status: 'Open', stage: 'Bid Preparation', opportunityType: 'ITT', preparationStatus: 'In Progress', acknowledgedAt: '2026-10-16' }), 'In Progress');
assert.equal(registerStatusOf({ bidDecision: 'No Bid', status: 'Closed', stage: 'No Bid', opportunityType: 'EOI' }), 'Closed');
assert.equal(registerStatusOf({ status: 'Draft', stage: 'Registration', opportunityType: 'ITT', commercialKind: 'ITT' }), 'Not Started');
assert.equal(matchesCommercialTab({ commercialKind: 'EOI', commercialReview: 'Awaiting Review', status: 'Under Review', opportunityType: 'EOI' }, 'EOI'), true);
assert.equal(matchesCommercialTab({ commercialKind: 'EOI', commercialReview: 'Awaiting Review', status: 'Under Review', opportunityType: 'EOI' }, 'ITT'), false);
assert.equal(documentChecklistFor('EOI').length < documentChecklistFor('ITT').length, true);
assert.equal(mdDecisionPermitted({ commercialReview: 'Awaiting Review', status: 'Under Review', opportunityType: 'ITT' }).ok, false);
assert.equal(mdDecisionPermitted({ commercialReview: 'Reviewed', status: 'Under Review', opportunityType: 'ITT' }).ok, false);
assert.equal(mdDecisionPermitted({ commercialKind: 'ITT', gmBidDecision: 'Bid', commercialReview: 'Reviewed', status: 'Under Review' }).ok, true);
assert.equal(mdDecisionPermitted({ commercialKind: 'EOI', gmBidDecision: 'Bid', commercialReview: 'Reviewed' }).ok, false);
assert.equal(mdDecisionPermitted({ commercialKind: 'ITT', gmBidDecision: 'Bid' }, 'Client deadline leaves no time for the normal review.').exception, false);

const dashboardRows = [
  { status: 'Draft', stage: 'Registration', opportunityType: 'ITT', commercialKind: 'ITT' },
  { commercialReview: 'Awaiting Review', status: 'Under Review', stage: 'GM Commercial Review', opportunityType: 'ITT' },
  { commercialReview: 'Reviewed', gmBidDecision: 'Bid', status: 'Under Review', stage: 'MD Final Approval', opportunityType: 'RFQ', commercialKind: 'RFQ' },
  { commercialReview: 'Reviewed', bidDecision: 'Bid', status: 'Open', stage: 'Bid Preparation', opportunityType: 'ITT', preparationStatus: 'Not Started' },
  { commercialReview: 'Reviewed', bidDecision: 'Bid', status: 'Open', stage: 'Bid Preparation', opportunityType: 'EOI', preparationStatus: 'In Progress', acknowledgedAt: '2026-10-16' },
  { bidDecision: 'Bid', status: 'Submitted', stage: 'Submitted', opportunityType: 'RFQ', preparationStatus: 'Submitted' },
  { bidDecision: 'No Bid', status: 'Closed', stage: 'No Bid', opportunityType: 'EOI' },
];
const statusCounts = dashboardRows.map((row) => registerStatusOf(row));
const statusTally = statusCounts.reduce<Record<string, number>>((map, status) => ({ ...map, [status]: (map[status] || 0) + 1 }), {});
assert.equal(Object.values(statusTally).reduce((sum, count) => sum + count, 0), dashboardRows.length, 'each opportunity is counted in exactly one dashboard status');
assert.equal(statusTally['Not Started'], 2);
assert.equal(statusTally.Closed, 1);
assert.equal(statusTally['Awaiting GM Review'], 1);
assert.equal(statusTally['Awaiting MD Decision'], 1);
assert.equal(isActiveResponse(dashboardRows[3]), true);
assert.equal(isActiveResponse(dashboardRows[1]), false);
assert.equal(isActiveResponse(dashboardRows[6]), false);
assert.equal(isPreparationRecord(dashboardRows[5]), true);
assert.equal(isPreparationRecord(dashboardRows[6]), false);
assert.equal(isPreparationRecord(dashboardRows[2]), false);
assert.equal(registerStatusOf({ source: 'Proposal Register 2026', status: 'Historical', stage: 'Historical Register', commercialKind: 'RFQ', opportunityType: 'RFQ', submissionDeadline: '2026-01-05' }), 'Historical');
assert.equal(tenderApprovalBucket({ source: 'Proposal Register 2026', status: 'Historical', stage: 'Historical Register', commercialKind: 'RFQ' }), 'enquiry');
assert.equal(overdueOpportunity({ source: 'Proposal Register 2026', status: 'Historical', stage: 'Historical Register', commercialKind: 'RFQ', submissionDeadline: '2026-01-05' }), false);
assert.equal(overdueOpportunity({ source: 'Enquiry Register 2026', status: 'Historical', stage: 'Historical Register', commercialKind: 'RFQ', submissionDeadline: '2026-01-05' }), false);
assert.equal(departmentalReviewAllowed({ bidDecision: 'Bid', ownerName: 'Ada' }), true);
assert.equal(departmentalReviewAllowed({ bidDecision: 'Bid', ownerName: '' }), false);
assert.equal(departmentalReviewAllowed({ bidDecision: 'No Bid', ownerName: 'Ada' }), false);

const multi = parseAssignedOfficers(serializeAssignedOfficers([
  { employeeCode: 'P0001', fullName: 'Ada Okeke' },
  { employeeCode: 'P0002', fullName: 'Ben Musa' },
]));
assert.equal(multi.length, 2);
assert.equal(assignedOfficersLabel(multi), 'Ada Okeke; Ben Musa');
assert.equal(parseAssignedOfficers('', { ownerName: 'Ada Okeke', ownerEmployeeCode: 'P0001' })[0].employeeCode, 'P0001');
assert.equal(stageMatchesActor('Engineering Review', 'Engineering', []), true);
assert.equal(stageMatchesActor('Finance Review', 'Sales', []), false);
assert.equal(stageMatchesActor('Management Approval', 'Operations', ['Managing Director']), true);

console.log('tender workflow rules passed');
