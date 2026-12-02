/** DL/Prop/F-03 Rev.02 BID / NO BID assessment indicators (capture scorecard). */

export type BidNoBidFieldType = 'text' | 'textarea' | 'date' | 'select' | 'number' | 'currency' | 'percent';
export type BidNoBidAudience = 'preparer' | 'gm' | 'all';

export type BidNoBidField = {
  id: string;
  label: string;
  type: BidNoBidFieldType;
  required?: boolean;
  options?: string[];
  hint?: string;
  /** Prefill from New Opportunity; locked on Step 2 when sourced from capture. */
  fromOpportunity?: boolean;
  restricted?: boolean;
};

export type BidNoBidIndicator = {
  number: number;
  title: string;
  section: number;
  /**
   * Who completes this indicator.
   * - preparer = Proposal reviewer (Nkechi) fills first on Approvals
   * - gm = GM Commercial fills before BID / NO BID
   */
  audience: 'preparer' | 'gm';
  fields: BidNoBidField[];
};

/** Madam-reviewed: GM Commercial completes these after Proposal assessment, before BID / NO BID. */
export const GM_BID_NO_BID_INDICATOR_NUMBERS = new Set([9, 11, 12, 15, 16, 17, 18]);

export const BID_NO_BID_SECTIONS = [
  'Opportunity Details',
  'Strategic Assessment',
  'Resources & Capacity',
  'Commercial & Contractual Risk',
] as const;

export const BID_NO_BID_INDICATORS: BidNoBidIndicator[] = [
  {
    number: 1,
    title: 'Proposal Title',
    section: 0,
    audience: 'preparer',
    fields: [{ id: 'proposalTitle', label: 'Proposal / Project Title', type: 'text', fromOpportunity: true }],
  },
  {
    number: 2,
    title: 'Work Scope & Contract Value',
    section: 0,
    audience: 'preparer',
    fields: [
      { id: 'workScope', label: 'Work Scope and Description', type: 'textarea', fromOpportunity: true },
      { id: 'contractValue', label: 'Expected Contract Value (Restricted)', type: 'currency', hint: 'Preserved for authorized reviewers; not shown on dashboards.', restricted: true },
      { id: 'tenderStage', label: 'Tender Stage', type: 'select', options: ['Prequalification', 'Technical', 'Commercial'] },
    ],
  },
  {
    number: 3,
    title: 'Client',
    section: 0,
    audience: 'preparer',
    fields: [{ id: 'client', label: 'Client / Issuing Organisation', type: 'text', fromOpportunity: true }],
  },
  {
    number: 4,
    title: 'Submission Deadline',
    section: 0,
    audience: 'preparer',
    fields: [
      { id: 'externalDeadline', label: 'External Submission Deadline', type: 'date', fromOpportunity: true },
      { id: 'internalDeadline', label: 'Internal Submission Deadline', type: 'date', hint: 'Defaults to 24 hours before the external deadline.', fromOpportunity: true },
    ],
  },
  {
    number: 5,
    title: 'Opportunity Classification',
    section: 0,
    audience: 'preparer',
    fields: [
      { id: 'opportunityType', label: 'Opportunity Type', type: 'select', options: ['ITT', 'RFQ', 'EOI'], fromOpportunity: true },
      { id: 'clientReference', label: 'Client Reference', type: 'text', fromOpportunity: true },
      { id: 'sector', label: 'Sector', type: 'text', fromOpportunity: true },
    ],
  },
  {
    number: 6,
    title: 'Background, Experience & Reputation Risk',
    section: 1,
    audience: 'preparer',
    fields: [
      { id: 'experience', label: 'Relevant Experience and Past Performance', type: 'textarea', hint: 'Cite similar work and related locations.' },
      { id: 'reputationRisk', label: 'Corporate Image / Performance Risk', type: 'textarea' },
      { id: 'reputationLevel', label: 'Reputation Risk Level', type: 'select', options: ['Low', 'Medium', 'High', 'Critical'] },
    ],
  },
  {
    number: 7,
    title: 'Competitors & Win Probability',
    section: 1,
    audience: 'preparer',
    fields: [
      { id: 'competitors', label: 'Competitors, Size and Prior Competition', type: 'textarea' },
      { id: 'winProbability', label: 'Estimated Win Probability (%)', type: 'percent', hint: 'Assessment estimate, not a guaranteed probability.' },
    ],
  },
  {
    number: 8,
    title: 'Strategic Opportunity',
    section: 1,
    audience: 'preparer',
    fields: [
      { id: 'strategic', label: 'Is this Opportunity Strategic?', type: 'select', options: ['Yes — directly strategic', 'Yes — leads to strategic opportunity', 'No', 'Uncertain'] },
      { id: 'strategicReason', label: 'Strategic Justification', type: 'textarea' },
    ],
  },
  {
    number: 9,
    title: 'Capital Availability',
    section: 2,
    audience: 'gm',
    fields: [
      { id: 'capitalAvailability', label: 'Available Capital and Impact on Existing Commitments', type: 'textarea', required: true },
      { id: 'capitalRisk', label: 'Capital Commitment Risk', type: 'select', options: ['Low', 'Medium', 'High', 'Critical'] },
    ],
  },
  {
    number: 10,
    title: 'Current Workload & Resources',
    section: 2,
    audience: 'preparer',
    fields: [{ id: 'workload', label: 'Current Workload and Labour / Space / Equipment Availability', type: 'textarea' }],
  },
  {
    number: 11,
    title: 'New Equipment Investment',
    section: 2,
    audience: 'gm',
    fields: [
      { id: 'equipment', label: 'New Equipment or Facilities Required', type: 'textarea', required: true },
      { id: 'equipmentNeed', label: 'Additional Investment Required?', type: 'select', options: ['Yes', 'No', 'To be confirmed'] },
    ],
  },
  {
    number: 12,
    title: 'Labour & Community Conditions',
    section: 2,
    audience: 'gm',
    fields: [{ id: 'labour', label: 'Labour and Host Community Behaviour / Conditions', type: 'textarea', required: true }],
  },
  {
    number: 13,
    title: 'Proposal Department Workload',
    section: 2,
    audience: 'preparer',
    fields: [{ id: 'proposalWorkload', label: 'Proposal Team Capacity Versus Preparation Time', type: 'textarea' }],
  },
  {
    number: 14,
    title: 'Own Work vs Subcontractors',
    section: 3,
    audience: 'preparer',
    fields: [{ id: 'ownVsSubcontract', label: 'Extent of DLE Work Versus Nominated Subcontractors and Suppliers', type: 'textarea' }],
  },
  {
    number: 15,
    title: 'Subcontractor Assessment',
    section: 3,
    audience: 'gm',
    fields: [{ id: 'subcontractorAssessment', label: 'Technical, HSE, Quality, Cost and Delivery Assessment', type: 'textarea', required: true }],
  },
  {
    number: 16,
    title: 'Contract Terms & Conditions',
    section: 3,
    audience: 'gm',
    fields: [
      { id: 'contractTerms', label: 'Contract Period, Liquidated Damages, Retention, Defects, Bonds and Pricing Basis', type: 'textarea', required: true },
      { id: 'contractRisk', label: 'Contractual Risk Level', type: 'select', options: ['Low', 'Medium', 'High', 'Critical'] },
    ],
  },
  {
    number: 17,
    title: 'Market Conditions',
    section: 3,
    audience: 'gm',
    fields: [{ id: 'market', label: 'Market Conditions and Price Fluctuation Exposure', type: 'textarea', required: true }],
  },
  {
    number: 18,
    title: 'Cost to Reach Contract Award',
    section: 3,
    audience: 'gm',
    fields: [
      { id: 'awardCost', label: 'Expected Cost from Assessment to Contract Award (Restricted)', type: 'currency', hint: 'Restricted to authorized reviewers.', restricted: true },
      { id: 'awardCostBasis', label: 'Basis / Assumptions for Award Pursuit Costs', type: 'textarea' },
    ],
  },
];

export type BidNoBidAssessment = {
  values: Record<string, string>;
  completedAt?: string;
  completedBy?: string;
  gmCompletedAt?: string;
  gmCompletedBy?: string;
};

export const indicatorsForAudience = (audience: BidNoBidAudience = 'all') => {
  if (audience === 'all') return BID_NO_BID_INDICATORS;
  return BID_NO_BID_INDICATORS.filter((item) => item.audience === audience);
};

export const fieldIdsForAudience = (audience: BidNoBidAudience) => {
  const ids = new Set<string>();
  for (const indicator of indicatorsForAudience(audience === 'all' ? 'all' : audience)) {
    for (const field of indicator.fields) ids.add(field.id);
  }
  return ids;
};

export const pickBidNoBidValues = (values: Record<string, string> | null | undefined, audience: BidNoBidAudience) => {
  const ids = fieldIdsForAudience(audience);
  const next: Record<string, string> = {};
  for (const id of ids) next[id] = String(values?.[id] ?? '');
  return next;
};

export const emptyBidNoBidValues = (): Record<string, string> => {
  const values: Record<string, string> = {};
  for (const indicator of BID_NO_BID_INDICATORS) {
    for (const field of indicator.fields) values[field.id] = '';
  }
  return values;
};

export const parseBidNoBidAssessment = (raw: unknown): BidNoBidAssessment | null => {
  if (!raw) return null;
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return null;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const row = parsed as {
    values?: unknown;
    completedAt?: unknown;
    completedBy?: unknown;
    gmCompletedAt?: unknown;
    gmCompletedBy?: unknown;
  };
  const values = row.values && typeof row.values === 'object' ? { ...emptyBidNoBidValues(), ...(row.values as Record<string, string>) } : null;
  if (!values) return null;
  return {
    values: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value ?? '')])),
    completedAt: row.completedAt ? String(row.completedAt) : undefined,
    completedBy: row.completedBy ? String(row.completedBy) : undefined,
    gmCompletedAt: row.gmCompletedAt ? String(row.gmCompletedAt) : undefined,
    gmCompletedBy: row.gmCompletedBy ? String(row.gmCompletedBy) : undefined,
  };
};

export const serializeBidNoBidAssessment = (assessment: BidNoBidAssessment | null | undefined) => {
  if (!assessment?.values) return null;
  return JSON.stringify({
    values: assessment.values,
    completedAt: assessment.completedAt || undefined,
    completedBy: assessment.completedBy || undefined,
    gmCompletedAt: assessment.gmCompletedAt || undefined,
    gmCompletedBy: assessment.gmCompletedBy || undefined,
  });
};

export type BidNoBidPrefillSource = {
  title?: string;
  description?: string;
  clientName?: string;
  submissionDeadline?: string;
  closingDate?: string;
  commercialKind?: string;
  opportunityType?: string;
  enquiryRef?: string;
  category?: string;
  estimatedValue?: number;
};

export const prefillBidNoBidValues = (
  source: BidNoBidPrefillSource,
  existing?: Record<string, string> | null,
  internalDefault?: string,
): Record<string, string> => {
  const values = { ...emptyBidNoBidValues(), ...(existing || {}) };
  const kind = String(source.commercialKind || source.opportunityType || '').toUpperCase();
  values.proposalTitle = String(source.title || values.proposalTitle || '').trim();
  values.workScope = String(source.description || values.workScope || '').trim();
  values.client = String(source.clientName || values.client || '').trim();
  values.externalDeadline = String(source.submissionDeadline || values.externalDeadline || '').slice(0, 10);
  values.internalDeadline = String(source.closingDate || values.internalDeadline || internalDefault || '').slice(0, 10);
  if (kind === 'ITT' || kind === 'RFQ' || kind === 'EOI') values.opportunityType = kind;
  values.clientReference = String(source.enquiryRef || values.clientReference || '').trim();
  values.sector = String(source.category || values.sector || '').trim();
  if (!values.contractValue && Number(source.estimatedValue) > 0) {
    values.contractValue = String(source.estimatedValue);
  }
  return values;
};

export const validateBidNoBidAssessment = (
  values: Record<string, string>,
  mode: 'draft' | 'submit' = 'submit',
  audience: BidNoBidAudience = 'preparer',
) => {
  const errors: Record<string, string> = {};
  if (mode === 'draft') return errors;
  for (const indicator of indicatorsForAudience(audience)) {
    for (const field of indicator.fields) {
      if (field.required && !String(values[field.id] || '').trim()) {
        errors[field.id] = 'Required';
      }
    }
  }
  if (audience === 'preparer' || audience === 'all') {
    const probability = Number(values.winProbability);
    if (values.winProbability && (!Number.isFinite(probability) || probability < 0 || probability > 100)) {
      errors.winProbability = 'Must be 0–100';
    }
    if (values.internalDeadline && values.externalDeadline && values.internalDeadline >= values.externalDeadline) {
      errors.internalDeadline = 'Must precede the external deadline';
    }
  }
  return errors;
};

/** Preparer scorecard has no compulsory fields; only format checks apply. */
export const bidNoBidAssessmentComplete = (assessment: BidNoBidAssessment | null | undefined) => {
  if (!assessment?.values) return true;
  return Object.keys(validateBidNoBidAssessment(assessment.values, 'submit', 'preparer')).length === 0;
};

export const gmBidNoBidAssessmentComplete = (assessment: BidNoBidAssessment | null | undefined) => {
  if (!assessment?.values) return false;
  return Object.keys(validateBidNoBidAssessment(assessment.values, 'submit', 'gm')).length === 0;
};
