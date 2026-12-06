'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ClipboardCheck, ClipboardList, Clock, Download, FileText, Filter, ListChecks, XCircle } from 'lucide-react';
import { canActAsGmCommercial, canActAsManagingDirector, canActAsProposalReviewer } from '@/lib/access/commercial-access';
import { daysUntil, fileSize } from '@/lib/commercial/tender-present';
import {
  compareDelta,
  formatDashDate,
  localDate,
  periodBounds,
  previousPeriodBounds,
  inPeriodBounds,
  type PeriodMode,
} from '@/lib/commercial/tender-dashboard-analytics';
import {
  DEPARTMENT_REVIEW_STAGES,
  awaitsGmCommercial,
  awaitsManagingDirector,
  awaitsProposalReview,
  bidChoiceOf,
  commercialKindOf,
  gmBidChoiceOf,
  departmentalReviewAllowed,
  externalDeadlineOf,
  internalDeadlineFromExternal,
  internalDeadlineOf,
  isEnquiryRecord,
  overdueOpportunity,
  registerStatusOf,
  stageMatchesActor,
  tenderApprovalBucket,
} from '@/lib/commercial/tender-workflow';
import {
  BID_NO_BID_INDICATORS,
  BID_NO_BID_SECTIONS,
  GM_BID_NO_BID_INDICATOR_NUMBERS,
  emptyBidNoBidValues,
  gmBidNoBidAssessmentComplete,
  indicatorsForAudience,
  prefillBidNoBidValues,
  validateBidNoBidAssessment,
  type BidNoBidIndicator,
} from '@/lib/commercial/bid-no-bid-assessment';
import type { TenderApproval, TenderOpportunity } from '@/lib/commercial/tender-types';
import { BidNoBidAssessmentForm } from './BidNoBidAssessmentForm';
import { formatWhen, tenderGet, tenderPost } from './tender-api';
import { OfficerMultiSearch, type DirectoryEmployee } from './OfficerSearch';
import { useTenderRecord } from './use-tender-record';
import './approvals-dashboard.css';

type QueueTab = 'mine' | 'all' | 'completed';
type StageTab = 'all' | 'proposal' | 'gm' | 'md' | 'review';
type Choice = 'Bid' | 'No Bid' | '';
type DetailTab = 'details' | 'documents' | 'assessment' | 'decision' | 'comments' | 'related' | 'history';
type PeriodChoice = PeriodMode | 'All time';
type OwnerFilter = 'all' | 'preparer' | 'gm';

const PERIOD_MODES: PeriodChoice[] = ['Month', 'Quarter', 'YTD', 'Custom', 'All time'];
const STAGE_TABS: Array<[StageTab, string]> = [['all', 'All'], ['proposal', 'Proposal'], ['gm', 'GM Commercial'], ['md', 'MD'], ['review', 'Bid Review']];
const STAGE_BUCKET: Record<Exclude<StageTab, 'all'>, string> = { proposal: 'proposal', gm: 'gm', md: 'pending', review: 'review' };

const PROPOSAL_INDICATOR_COUNT = BID_NO_BID_INDICATORS.filter((item) => !GM_BID_NO_BID_INDICATOR_NUMBERS.has(item.number)).length;
const GM_INDICATOR_COUNT = BID_NO_BID_INDICATORS.filter((item) => GM_BID_NO_BID_INDICATOR_NUMBERS.has(item.number)).length;
const GM_INDICATOR_LABEL = Array.from(GM_BID_NO_BID_INDICATOR_NUMBERS).sort((a, b) => a - b).join(', ');

const requirementLines = (row: TenderOpportunity) => {
  const source = row.scopeSummary || row.description || '';
  return source.split(/\r?\n|•/).map((line) => line.replace(/^[\s\-*]+/, '').trim()).filter(Boolean).slice(0, 8);
};

/** Received date used by the dashboard (invitation date, falling back to creation). */
const receivedOf = (row: TenderOpportunity) => (row.invitationDate || row.createdAt || '').slice(0, 10) || row.createdAt;

type Bounds = ReturnType<typeof periodBounds> | null;
const inPeriod = (row: TenderOpportunity, bounds: Bounds) => !bounds || inPeriodBounds(receivedOf(row), bounds.start, bounds.end);

const bucketMeta = (row: TenderOpportunity) => {
  const bucket = tenderApprovalBucket(row);
  if (bucket === 'completed') return bidChoiceOf(row) === 'No Bid' ? { label: 'No Bid', tone: 'nobid' } : { label: 'Completed', tone: 'completed' };
  if (bucket === 'review') return { label: 'Bid Review', tone: 'review' };
  if (bucket === 'proposal') return { label: 'Proposal Review', tone: 'proposal' };
  if (bucket === 'gm') return { label: 'GM Commercial', tone: 'gm' };
  return { label: 'MD Final Approval', tone: 'pending' };
};

const indicatorDone = (indicator: BidNoBidIndicator, values: Record<string, string>) => {
  const filled = (id: string) => Boolean(String(values[id] || '').trim());
  const required = indicator.fields.filter((field) => field.required);
  return required.length ? required.every((field) => filled(field.id)) : indicator.fields.some((field) => filled(field.id));
};

const pageWindow = (current: number, total: number): Array<number | '…'> => {
  if (total <= 5) return Array.from({ length: total }, (_, index) => index + 1);
  const pages = new Set([1, total, current - 1, current, current + 1].filter((page) => page >= 1 && page <= total));
  const sorted = Array.from(pages).sort((a, b) => a - b);
  const out: Array<number | '…'> = [];
  sorted.forEach((page, index) => {
    if (index && page - sorted[index - 1] > 1) out.push('…');
    out.push(page);
  });
  return out;
};

export function ApprovalBoard() {
  const record = useTenderRecord();
  const { selectedId, setSelectedId } = record;
  const now = useMemo(() => new Date(), []);
  const [tab, setTab] = useState<QueueTab>('mine');
  const [stageTab, setStageTab] = useState<StageTab>('all');
  const [detailTab, setDetailTab] = useState<DetailTab>('details');
  const [search, setSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [priority, setPriority] = useState('');
  const [sector, setSector] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(5);
  const [month, setMonth] = useState(localDate(now).slice(0, 7));
  const [mode, setMode] = useState<PeriodChoice>('All time');
  const [from, setFrom] = useState(localDate(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [to, setTo] = useState(localDate(now));
  const [exporting, setExporting] = useState(false);
  const [md, setMd] = useState(false);
  const [gm, setGm] = useState(false);
  const [proposal, setProposal] = useState(false);
  const [department, setDepartment] = useState('');
  const [roles, setRoles] = useState<string[]>([]);
  const [directory, setDirectory] = useState<DirectoryEmployee[]>([]);
  const [choice, setChoice] = useState<Choice>('');
  const [comments, setComments] = useState('');
  const [officers, setOfficers] = useState<DirectoryEmployee[]>([]);
  const [internal, setInternal] = useState('');
  const [reviewPriority, setReviewPriority] = useState('Medium');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<'decision' | 'return' | ''>('');
  const [assessmentValues, setAssessmentValues] = useState<Record<string, string>>(emptyBidNoBidValues());
  const [assessmentErrors, setAssessmentErrors] = useState<Record<string, string>>({});
  const [kpiFocus, setKpiFocus] = useState<'all' | 'itt' | 'rfq' | 'eoi' | 'overdue' | 'approved'>('all');

  useEffect(() => {
    tenderGet<DirectoryEmployee[]>('directory').then(setDirectory).catch(() => setDirectory([]));
    // Server authority uses live job title + roles (cookie session alone often omits title).
    tenderGet<{ proposal: boolean; gm: boolean; md: boolean; roles?: string[]; department?: string }>('authority')
      .then((authority) => {
        setRoles(Array.isArray(authority.roles) ? authority.roles : []);
        setDepartment(String(authority.department || ''));
        setProposal(Boolean(authority.proposal));
        setGm(Boolean(authority.gm));
        setMd(Boolean(authority.md));
      })
      .catch(() => {
        fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' })
          .then((response) => (response.ok ? response.json() : null))
          .then((json) => {
            const data = json?.data || {};
            const nextRoles = Array.isArray(data.roles) ? data.roles : [];
            const actor = {
              roles: nextRoles,
              employeeCode: data.employeeCode,
              username: data.username,
              isGlobalAdmin: Boolean(data.isGlobalAdmin),
              sub: data.sub,
              jobTitle: data.jobTitle,
              department: data.department,
              unit: data.unit,
            };
            setRoles(nextRoles);
            setDepartment(String(data.department || data.unit || ''));
            setMd(canActAsManagingDirector(actor));
            setGm(canActAsGmCommercial(actor));
            setProposal(canActAsProposalReviewer(actor));
          })
          .catch(() => { setMd(false); setGm(false); setProposal(false); });
      });
  }, []);

  const customInvalid = mode === 'Custom' && (!from || !to || from > to);
  const bounds = useMemo<Bounds>(() => (mode === 'All time' || customInvalid ? null : periodBounds(mode, month, from, to, now)), [customInvalid, from, mode, month, now, to]);
  const priorBounds = useMemo(() => (mode === 'All time' || customInvalid ? null : previousPeriodBounds(mode, month, from, to, now)), [customInvalid, from, mode, month, now, to]);

  const allTenders = useMemo(() => record.rows.filter((row) => tenderApprovalBucket(row) !== 'enquiry'), [record.rows]);
  /** Approval workload for the selected period (open + completed). Excludes enquiries and Proposal Register history. */
  const tenders = useMemo(() => allTenders.filter((row) => inPeriod(row, bounds)), [allTenders, bounds]);
  const pendingMine = useMemo(() => tenders.filter((row) => {
    const bucket = tenderApprovalBucket(row);
    if (proposal && bucket === 'proposal') return true;
    if (gm && bucket === 'gm') return true;
    if (md && bucket === 'pending') return true;
    return bucket === 'review' && DEPARTMENT_REVIEW_STAGES.some((stage) => stageMatchesActor(stage, department, roles));
  }), [department, gm, md, proposal, roles, tenders]);
  const openApprovals = useMemo(() => tenders.filter((row) => {
    const bucket = tenderApprovalBucket(row);
    return bucket === 'proposal' || bucket === 'gm' || bucket === 'pending' || bucket === 'review';
  }), [tenders]);
  const completed = useMemo(() => tenders.filter((row) => tenderApprovalBucket(row) === 'completed'), [tenders]);
  const queue = tab === 'mine' ? pendingMine : tab === 'completed' ? completed : openApprovals;
  const stageCounts = useMemo(() => {
    const counts: Record<StageTab, number> = { all: queue.length, proposal: 0, gm: 0, md: 0, review: 0 };
    for (const row of queue) {
      const bucket = tenderApprovalBucket(row);
      if (bucket === 'proposal') counts.proposal += 1;
      else if (bucket === 'gm') counts.gm += 1;
      else if (bucket === 'pending') counts.md += 1;
      else if (bucket === 'review') counts.review += 1;
    }
    return counts;
  }, [queue]);
  const showStageTabs = tab !== 'completed';
  const filtered = useMemo(() => {
    const text = search.trim().toLowerCase();
    return queue.filter((row) => {
      if (showStageTabs && stageTab !== 'all' && tenderApprovalBucket(row) !== STAGE_BUCKET[stageTab]) return false;
      if (priority && row.priority !== priority) return false;
      if (sector && !(row.category || '').toLowerCase().includes(sector.trim().toLowerCase())) return false;
      if (kpiFocus === 'itt' && commercialKindOf(row) !== 'ITT') return false;
      if (kpiFocus === 'rfq' && commercialKindOf(row) !== 'RFQ') return false;
      if (kpiFocus === 'eoi' && commercialKindOf(row) !== 'EOI') return false;
      if (kpiFocus === 'overdue' && !overdueOpportunity(row, now)) return false;
      if (kpiFocus === 'approved' && bidChoiceOf(row) !== 'Bid') return false;
      if (!text) return true;
      return `${row.referenceNo} ${row.title} ${row.clientName}`.toLowerCase().includes(text);
    });
  }, [kpiFocus, now, priority, queue, search, sector, showStageTabs, stageTab]);

  /** KPI strip = approval workload only (same population as All approvals + Completed for the period). */
  const kpiStats = useMemo(() => {
    const stats = (rows: TenderOpportunity[]) => {
      const open = rows.filter((row) => {
        const bucket = tenderApprovalBucket(row);
        return bucket === 'proposal' || bucket === 'gm' || bucket === 'pending' || bucket === 'review';
      });
      return {
        total: rows.length,
        pending: open.length,
        approved: rows.filter((row) => bidChoiceOf(row) === 'Bid').length,
        itt: rows.filter((row) => commercialKindOf(row) === 'ITT').length,
        rfq: rows.filter((row) => commercialKindOf(row) === 'RFQ').length,
        eoi: rows.filter((row) => commercialKindOf(row) === 'EOI').length,
        overdue: open.filter((row) => overdueOpportunity(row, now)).length,
      };
    };
    return {
      current: stats(tenders),
      prior: priorBounds ? stats(allTenders.filter((row) => inPeriod(row, priorBounds))) : null,
    };
  }, [allTenders, now, priorBounds, tenders]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const pageRows = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
  const opportunity = record.detail?.opportunity?.id === record.selectedId ? record.detail.opportunity : null;
  const approvals = record.detail?.opportunity?.id === record.selectedId ? record.detail.approvals : [];
  const documents = record.detail?.opportunity?.id === record.selectedId ? record.detail.documents : [];
  const audit = record.detail?.opportunity?.id === record.selectedId ? record.detail.audit : [];
  const decided = opportunity ? bidChoiceOf(opportunity) : '';
  const gmChoice = opportunity ? gmBidChoiceOf(opportunity) : '';
  const kind = opportunity ? commercialKindOf(opportunity) : '';
  const proposalWaiting = opportunity ? awaitsProposalReview(opportunity) : false;
  const mdWaiting = opportunity ? awaitsManagingDirector(opportunity) : false;
  const gmWaiting = opportunity ? awaitsGmCommercial(opportunity) : false;
  const proposalTurn = Boolean(opportunity && proposal && proposalWaiting);
  const gmTurn = Boolean(opportunity && gm && gmWaiting);
  const mdTurn = Boolean(opportunity && md && mdWaiting);
  const external = opportunity ? externalDeadlineOf(opportunity) : '';
  const storedInternal = opportunity ? internalDeadlineOf(opportunity) : '';
  const related = useMemo(() => {
    if (!opportunity?.enquiryRef) return [];
    return record.rows.filter((row) => isEnquiryRecord(row) && (row.referenceNo === opportunity.enquiryRef || row.enquiryRef === opportunity.enquiryRef));
  }, [opportunity?.enquiryRef, record.rows]);
  const requirements = opportunity ? requirementLines(opportunity) : [];
  const externalDays = external ? daysUntil(external) : null;
  const internalDays = (storedInternal || (external ? internalDeadlineFromExternal(external) : '')) ? daysUntil(storedInternal || internalDeadlineFromExternal(external)) : null;

  useEffect(() => {
    if (!filtered.length) return;
    if (!filtered.some((row) => row.id === selectedId)) setSelectedId(filtered[0].id);
  }, [filtered, selectedId, setSelectedId]);

  useEffect(() => {
    if (!opportunity) return;
    const draft = approvals.find((item) => item.decision.toUpperCase() === 'DRAFT');
    const draftChoice: Choice = draft?.comments.startsWith('BID:') ? 'Bid' : draft?.comments.startsWith('NO BID:') ? 'No Bid' : '';
    setChoice(decided || draftChoice);
    setComments(decided ? '' : (draft?.comments || '').replace(/^(BID|NO BID):\s*/, ''));
    const existing = Array.isArray(opportunity.assignedOfficers) && opportunity.assignedOfficers.length
      ? opportunity.assignedOfficers
      : opportunity.ownerName || opportunity.ownerEmployeeCode
        ? [{ fullName: opportunity.ownerName || '', employeeCode: opportunity.ownerEmployeeCode || '' }]
        : [];
    setOfficers(existing.map((item) => ({
      employeeId: item.employeeCode || '',
      fullName: item.fullName || '',
    })));
    setInternal((storedInternal || (external ? internalDeadlineFromExternal(external) : '')).slice(0, 10));
    setReviewPriority(opportunity.priority || 'Medium');
    setConfirming('');
    const savedAssessment = opportunity.bidNoBidAssessment?.values || {};
    setAssessmentValues(prefillBidNoBidValues({
      title: opportunity.title,
      description: opportunity.description,
      clientName: opportunity.clientName,
      submissionDeadline: opportunity.submissionDeadline,
      closingDate: opportunity.closingDate,
      commercialKind: opportunity.commercialKind || opportunity.opportunityType,
      enquiryRef: opportunity.enquiryRef,
      category: opportunity.category,
      estimatedValue: opportunity.estimatedValue,
    }, savedAssessment, (opportunity.closingDate || (opportunity.submissionDeadline ? internalDeadlineFromExternal(opportunity.submissionDeadline) : '')).slice(0, 10)));
    setAssessmentErrors({});
    setDetailTab(awaitsProposalReview(opportunity) || awaitsGmCommercial(opportunity) ? 'assessment' : 'details');
  }, [opportunity?.id, opportunity?.updatedAt]);

  const updateAssessmentField = (fieldId: string, value: string) => {
    setAssessmentValues((current) => ({ ...current, [fieldId]: value }));
    setAssessmentErrors((current) => {
      if (!current[fieldId]) return current;
      const next = { ...current };
      delete next[fieldId];
      return next;
    });
  };

  const run = async (decision: string) => {
    if (!opportunity) return;
    setBusy(true);
    record.setError('');
    try {
      if (proposalTurn) {
        if (decision !== 'Return') {
          const nextErrors = validateBidNoBidAssessment(assessmentValues, 'submit', 'preparer');
          setAssessmentErrors(nextErrors);
          if (Object.keys(nextErrors).length) {
            setDetailTab('assessment');
            setConfirming('');
            throw new Error('Correct the Proposal assessment entries before sending to GM Commercial.');
          }
        }
        await tenderPost({
          action: 'proposal-review',
          id: opportunity.id,
          decision: decision === 'Return' ? 'Return' : 'Approve',
          comments,
          priority: reviewPriority,
          bidNoBidAssessment: { values: assessmentValues },
        });
        record.setNotice(decision === 'Return' ? 'Returned for correction.' : 'Assessment saved. Priority set. Sent to GM Commercial.');
      } else if (gmTurn && decision !== 'Return') {
        const nextErrors = validateBidNoBidAssessment(assessmentValues, 'submit', 'gm');
        setAssessmentErrors(nextErrors);
        if (Object.keys(nextErrors).length) {
          setDetailTab('assessment');
          setConfirming('');
          throw new Error('Complete the GM Commercial assessment fields (9, 11, 12, 15, 16, 17, 18) before deciding BID / NO BID.');
        }
        await tenderPost({
          action: 'gm-decision',
          id: opportunity.id,
          decision: choice,
          comments,
          officers: officers.map((item) => ({ fullName: item.fullName, employeeCode: item.employeeId })),
          officerName: officers.map((item) => item.fullName).filter(Boolean).join('; '),
          employeeCode: officers[0]?.employeeId || '',
          internalDeadline: internal,
          bidNoBidAssessment: { values: assessmentValues },
        });
        const kind = commercialKindOf(opportunity);
        const stopped = choice === 'No Bid' || kind === 'EOI';
        const people = officers.length > 1 ? 'assigned employees' : 'assigned employee';
        record.setNotice(stopped
          ? (choice === 'No Bid' ? `NO BID recorded. The ${people} and commercial team have been notified.` : `EOI approved by GM Commercial. The ${people} and commercial team have been notified.`)
          : 'BID approved and sent to the MD for final approval.');
      } else {
        await tenderPost({
          action: 'bid-decision',
          id: opportunity.id,
          decision: decision === 'Return' ? 'Return' : 'Approve',
          comments,
        });
        record.setNotice(decision === 'Return' ? 'Returned to GM Commercial.' : 'MD final approval recorded. The assigned employee and commercial team have been notified.');
      }
      setConfirming('');
      await record.reload();
    } catch (reason) {
      record.setError(reason instanceof Error ? reason.message : 'The decision was not saved.');
    } finally {
      setBusy(false);
    }
  };

  const review = async (stage: string, decision: 'APPROVE' | 'RETURN') => {
    if (!opportunity) return;
    if (decision === 'RETURN' && !comments.trim()) {
      record.setError('A comment is required to return this review.');
      return;
    }
    setBusy(true);
    record.setError('');
    try {
      await tenderPost({ action: 'approval', id: opportunity.id, approval: { stage, decision, comments } });
      record.setNotice(decision === 'APPROVE' ? `${stage} approved.` : `${stage} returned.`);
      setComments('');
      await record.reload();
    } catch (reason) {
      record.setError(reason instanceof Error ? reason.message : 'The review was not saved.');
    } finally {
      setBusy(false);
    }
  };

  const currentReview = DEPARTMENT_REVIEW_STAGES.find((stage) => !approvals.some((item) => item.stage === stage && item.decision.toUpperCase() === 'APPROVE'));
  const canReview = Boolean(opportunity && departmentalReviewAllowed(opportunity) && currentReview && (md || gm || stageMatchesActor(currentReview, department, roles)));

  /* ---------------------------------------------------------------- presentation */

  const exportExcel = async () => {
    setExporting(true);
    record.setError('');
    try {
      const periodLabel = bounds?.label || 'All time';
      const rows = filtered.map((row) => ({
        Reference: row.referenceNo,
        Title: row.title,
        Client: row.clientName,
        Sector: row.category,
        Type: commercialKindOf(row),
        Priority: row.priority,
        Received: receivedOf(row),
        'Internal Deadline': internalDeadlineOf(row),
        'External Deadline': externalDeadlineOf(row),
        'Approval Stage': bucketMeta(row).label,
        Status: registerStatusOf(row),
        'Assigned Employee': row.ownerName || '',
      }));
      const { current: stats } = kpiStats;
      const payload = await tenderPost<{ fileName: string; contentBase64: string; contentType: string }>({
        action: 'dashboard-export',
        fileName: `DLE-Approvals-${mode === 'All time' ? 'all-time' : month}.xlsx`,
        sheets: [
          { name: 'Approvals', rows },
          {
            name: 'KPI Summary',
            rows: [
              ['Total Opportunities', stats.total],
              ['Approved to Bid', stats.approved],
              ['ITT', stats.itt],
              ['RFQ', stats.rfq],
              ['EOI', stats.eoi],
              ['Overdue', stats.overdue],
            ].map(([Metric, Value]) => ({ Period: periodLabel, Metric, Value })),
          },
        ],
      });
      const bytes = Uint8Array.from(atob(payload.contentBase64), (char) => char.charCodeAt(0));
      const blob = new Blob([bytes], { type: payload.contentType });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.download = payload.fileName;
      anchor.click();
      URL.revokeObjectURL(href);
    } catch (reason) {
      record.setError(reason instanceof Error ? reason.message : 'Unable to export approvals.');
    } finally {
      setExporting(false);
    }
  };

  const gmAssessmentOk = gmBidNoBidAssessmentComplete({ values: assessmentValues });
  const gmBlockers = [
    !officers.length ? 'Assign at least one employee (Assign & Decide tab).' : '',
    !gmAssessmentOk ? `Complete the GM indicators (${GM_INDICATOR_LABEL}) in the assessment.` : '',
    choice === 'No Bid' && !comments.trim() ? 'A reason is required in the comments for NO BID.' : '',
  ].filter(Boolean);
  const activeTurn = proposalTurn ? 'proposal' : gmTurn ? 'gm' : mdTurn ? 'md' : '';
  const showDecisionTab = gmTurn && !proposalTurn;
  const assessmentFirst = proposalWaiting || gmWaiting;
  const activeTab: DetailTab = detailTab === 'decision' && !showDecisionTab ? 'details' : detailTab;
  const tabDefs: Array<[DetailTab, string, number | null]> = [
    ...(assessmentFirst ? [['assessment', 'Bid / No Bid Assessment', null] as [DetailTab, string, number | null]] : []),
    ...(showDecisionTab ? [['decision', 'Assign & Decide', null] as [DetailTab, string, number | null]] : []),
    ['details', 'Overview', null],
    ...(!assessmentFirst ? [['assessment', 'Bid / No Bid Assessment', null] as [DetailTab, string, number | null]] : []),
    ['documents', 'Client Documents', documents.length],
    ['comments', 'Comments', approvals.filter((item) => item.comments).length],
    ['related', 'Related Enquiries', related.length],
    ['history', 'Approval History', audit.length],
  ];

  const internalIso = storedInternal || (external ? internalDeadlineFromExternal(external) : '');
  const lateRecord = opportunity ? overdueOpportunity(opportunity, now) : false;
  const statusText = opportunity
    ? decided === 'Bid' ? 'Bid approved' : decided === 'No Bid' ? 'No Bid' : proposalWaiting ? 'Awaiting Proposal review' : mdWaiting ? 'Awaiting MD final approval' : 'Awaiting GM Commercial'
    : '';
  const alert = (() => {
    if (!opportunity) return null;
    const registerStatus = registerStatusOf(opportunity);
    if (registerStatus === 'Closed' || registerStatus === 'Submitted') return null;
    if (lateRecord) {
      const lateBy = internalDays != null && internalDays < 0 ? -internalDays : externalDays != null && externalDays < 0 ? -externalDays : 0;
      const which = internalDays != null && internalDays < 0 ? `Internal Deadline: ${formatWhen(internalIso)}` : `External Deadline: ${formatWhen(external)}`;
      return { late: true, title: lateBy ? `Overdue by ${lateBy} day${lateBy === 1 ? '' : 's'}` : 'Overdue', sub: which };
    }
    if (internalDays != null && internalIso) {
      return { late: false, title: internalDays === 0 ? 'Internal deadline is today' : `${internalDays} day${internalDays === 1 ? '' : 's'} to internal deadline`, sub: `Internal Deadline: ${formatWhen(internalIso)}` };
    }
    return null;
  })();

  const steps = (() => {
    if (!opportunity) return [];
    const proposalDone = approvals.some((item) => item.stage === 'Proposal Review' && item.decision.toUpperCase() === 'APPROVE') || gmWaiting || Boolean(gmChoice || decided) || mdWaiting;
    const assigned = Boolean(opportunity.ownerName);
    const gmDone = Boolean(gmChoice || decided);
    const mdDone = Boolean(decided) || gmChoice === 'No Bid' || (kind === 'EOI' && Boolean(gmChoice));
    const submitted = registerStatusOf(opportunity) === 'Submitted';
    const list = [
      { label: 'Proposal Review', done: proposalDone, current: !proposalDone && proposalWaiting },
      { label: 'Assign Employee', done: assigned, current: !assigned && gmWaiting },
      { label: 'GM Review', done: gmDone, current: !gmDone && gmWaiting },
      { label: kind === 'EOI' || gmChoice === 'No Bid' ? 'Stops with GM' : 'MD Decision', done: mdDone, current: !mdDone && mdWaiting },
      { label: 'Submission', done: submitted, current: !submitted && decided === 'Bid' },
    ];
    return list;
  })();

  const confirmPanel = confirming ? (
    <div className="ta-confirm">
      <p>
        {activeTurn === 'proposal'
          ? (confirming === 'return' ? 'Return this opportunity for correction?' : `Send to GM Commercial with priority ${reviewPriority}?`)
          : activeTurn === 'gm'
            ? (choice === 'No Bid'
              ? `Record NO BID and notify ${officers.length > 1 ? 'the assigned employees' : 'the assigned employee'} and commercial team?`
              : kind === 'EOI' ? 'Approve this EOI with GM Commercial? It will not go to the MD.' : 'Approve this BID and send it to the MD for final approval?')
            : (confirming === 'return' ? 'Return this opportunity to GM Commercial?' : 'Give MD final approval and notify the assigned employee and commercial team?')}
      </p>
      <div className="ta-btns">
        <button type="button" disabled={busy} onClick={() => setConfirming('')}>Cancel</button>
        <button type="button" className="primary" disabled={busy} onClick={() => run(activeTurn === 'gm' ? 'Approve' : confirming === 'return' ? 'Return' : 'Approve')}>{busy ? 'Saving…' : 'Confirm'}</button>
      </div>
    </div>
  ) : null;

  const delta = (current: number, prior: number | undefined) => {
    if (prior === undefined || !priorBounds) return null;
    const result = compareDelta(current, prior);
    return { text: `${result.delta >= 0 ? '+' : ''}${result.delta} (${result.pct >= 0 ? '+' : ''}${result.pct.toFixed(1)}%) vs ${priorBounds.label}`, tone: result.tone };
  };
  const { current: kc, prior: kp } = kpiStats;
  const periodNote = bounds ? bounds.label : 'All time';
  const openKpi = (label: string) => {
    if (label === 'Total Approvals') {
      setTab('all');
      setKpiFocus('all');
      setPage(1);
      return;
    }
    if (label === 'ITT') { setTab('all'); setKpiFocus('itt'); setPage(1); return; }
    if (label === 'RFQ') { setTab('all'); setKpiFocus('rfq'); setPage(1); return; }
    if (label === 'EOI') { setTab('all'); setKpiFocus('eoi'); setPage(1); return; }
    if (label === 'Overdue') { setTab('all'); setKpiFocus('overdue'); setPage(1); return; }
    if (label === 'Approved to Bid') { setTab('completed'); setKpiFocus('approved'); setPage(1); }
  };

  const kpiCards = [
    { label: 'Total Approvals', value: kc.total, icon: <FileText size={20} />, note: delta(kc.total, kp?.total), focus: 'all' as const },
    { label: 'Approved to Bid', value: kc.approved, icon: <CheckCircle2 size={20} />, note: delta(kc.approved, kp?.approved), focus: 'approved' as const },
    { label: 'ITT', value: kc.itt, icon: <ClipboardList size={20} />, note: { text: periodNote, tone: 'flat' as const }, focus: 'itt' as const },
    { label: 'RFQ', value: kc.rfq, icon: <ListChecks size={20} />, note: { text: periodNote, tone: 'flat' as const }, focus: 'rfq' as const },
    { label: 'EOI', value: kc.eoi, icon: <FileText size={20} />, note: { text: periodNote, tone: 'flat' as const }, focus: 'eoi' as const },
    { label: 'Overdue', value: kc.overdue, icon: <Clock size={20} />, note: { text: `${kc.pending ? ((kc.overdue / kc.pending) * 100).toFixed(1) : '0.0'}% of open`, tone: kc.overdue ? 'down' as const : 'flat' as const }, focus: 'overdue' as const },
  ];

  return (
    <div className="ta">
      <header className="ta-head">
        <div className="ta-title">
          <span className="ta-title-icon"><ClipboardCheck size={22} /></span>
          <div>
            <h1>Approvals</h1>
            <p>Review, assess and authorize commercial opportunities. Proposal reviews first (priority, assessment), then GM Commercial (assign, BID / NO BID), then the MD for ITT and RFQ bids.</p>
          </div>
        </div>
        <div className="ta-tools">
          {mode !== 'All time' && mode !== 'Custom' ? (
            <label>
              Period
              <input
                aria-label="Reporting month"
                type="month"
                value={month}
                onChange={(event) => { if (!event.target.value) return; setMonth(event.target.value); setPage(1); }}
              />
            </label>
          ) : null}
          <div className="ta-seg" role="group" aria-label="Reporting mode">
            {PERIOD_MODES.map((item) => (
              <button key={item} type="button" className={mode === item ? 'active' : ''} onClick={() => { setMode(item); setPage(1); }}>{item}</button>
            ))}
          </div>
          {mode === 'Custom' ? (
            <>
              <input aria-label="Start date" type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1); }} />
              <input aria-label="End date" type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(1); }} />
            </>
          ) : null}
          <button type="button" className="ta-export" disabled={exporting || record.loading} onClick={() => void exportExcel()}>
            <Download size={15} /> {exporting ? 'Exporting…' : 'Export to Excel'}
          </button>
        </div>
      </header>
      <p className="ta-period">
        Period under review: {customInvalid ? 'Choose a valid custom range (start on or before end) — showing all time.' : bounds ? `${bounds.label} · approvals received in period` : 'All time'}
        {bounds ? ` (${formatDashDate(bounds.start.toISOString())} – ${formatDashDate(new Date(bounds.end.getTime() - 1).toISOString())})` : ''}
        {' '}· KPI cards show the approval workload only ({kc.total} in scope · {kc.pending} open)
        {kpiFocus !== 'all' ? <> · Card filter: <strong>{kpiFocus}</strong> <button type="button" className="ta-linkish" onClick={() => setKpiFocus('all')}>Clear</button></> : null}
      </p>

      <div className="ta-kpis">
        {kpiCards.map((card, index) => (
          <button
            type="button"
            className={`ta-kpi k${index}${kpiFocus === card.focus ? ' ta-kpi-active' : ''}`}
            key={card.label}
            onClick={() => openKpi(card.label)}
            aria-pressed={kpiFocus === card.focus}
            title={`Show ${card.label} in the approvals inbox`}
          >
            <span className="ta-kicon">{card.icon}</span>
            <div>
              <strong>{card.value}</strong>
              <small>{card.label}</small>
              {card.note ? <em className={card.note.tone === 'up' ? 'up' : card.note.tone === 'down' ? 'down' : ''}>{card.note.text}</em> : null}
            </div>
          </button>
        ))}
      </div>

      {record.error ? <p role="alert" className="ta-error">{record.error}</p> : null}
      {record.notice ? <p className="ta-notice">{record.notice}</p> : null}

      <div className="ta-work">
        <aside className="ta-inbox">
          <h2>
            {tab === 'completed' ? 'Completed Decisions' : tab === 'all' ? 'Open Approvals' : proposal && !gm && !md ? 'Awaiting Proposal Review' : gm && !md ? 'Awaiting GM Commercial' : md && !gm ? 'Awaiting MD Final Approval' : 'Pending My Action'}
            <span>{filtered.length}</span>
          </h2>
          <div className="ta-queue">
            {([
              ['mine', 'My pending', pendingMine.length],
              ['all', 'All approvals', openApprovals.length],
              ['completed', 'Completed', completed.length],
            ] as const).map(([id, label, count]) => (
              <button key={id} type="button" className={tab === id ? 'active' : ''} onClick={() => { setTab(id); setStageTab('all'); setPage(1); }}>
                {label} ({count})
              </button>
            ))}
          </div>
          {showStageTabs ? (
            <div className="ta-stages" role="tablist" aria-label="Approval stage">
              {STAGE_TABS.filter(([id]) => id !== 'review' || stageCounts.review > 0 || stageTab === 'review').map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={stageTab === id} className={stageTab === id ? 'active' : ''} onClick={() => { setStageTab(id); setPage(1); }}>
                  {label} ({stageCounts[id]})
                </button>
              ))}
            </div>
          ) : null}
          <div className="ta-searchrow">
            <input placeholder="Search by reference, client or project…" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} aria-label="Search approvals" />
            <button type="button" onClick={() => setFiltersOpen((value) => !value)} aria-label="Filter approvals" aria-expanded={filtersOpen}><Filter size={15} /></button>
          </div>
          {filtersOpen ? (
            <div className="ta-filters">
              <select value={priority} onChange={(event) => { setPriority(event.target.value); setPage(1); }} aria-label="Priority filter">
                <option value="">All priorities</option>
                {['High', 'Medium', 'Low'].map((item) => <option key={item}>{item}</option>)}
              </select>
              <input value={sector} onChange={(event) => { setSector(event.target.value); setPage(1); }} placeholder="Sector" aria-label="Sector filter" />
            </div>
          ) : null}
          <div className="ta-list">
            {pageRows.length === 0 ? <p>{record.loading ? 'Loading approvals…' : 'No opportunities in this view.'}</p> : pageRows.map((row) => {
              const due = externalDeadlineOf(row);
              const left = due ? daysUntil(due) : null;
              const meta = bucketMeta(row);
              return (
                <button key={row.id} type="button" className={`ta-item ${row.id === record.selectedId ? 'chosen' : ''}`} onClick={() => { record.setSelectedId(row.id); setConfirming(''); }}>
                  <div className="ta-item-top">
                    <b>{row.referenceNo || '—'}</b>
                    <span className={`ta-badge ${meta.tone}`}>{meta.label}</span>
                  </div>
                  <strong>{row.title}</strong>
                  <small>{row.clientName || '—'}{row.category ? ` · ${row.category}` : ''}</small>
                  <div className="ta-item-foot">
                    <span className={`ta-prio ${row.priority || ''}`}>{row.priority || '—'}</span>
                    <small>{due ? formatWhen(due) : '—'} <span className={`ta-due ${left != null && left < 0 ? 'late' : ''}`}>{left == null ? '' : left < 0 ? 'Overdue' : `${left} days left`}</span></small>
                  </div>
                </button>
              );
            })}
          </div>
          <footer className="ta-pagination">
            <span>Showing {filtered.length === 0 ? 0 : (safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, filtered.length)} of {filtered.length}</span>
            <div className="ta-pages">
              <button type="button" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)} aria-label="Previous page">‹</button>
              {pageWindow(safePage, pageCount).map((item, index) => item === '…'
                ? <span key={`gap-${index}`}>…</span>
                : <button key={item} type="button" className={item === safePage ? 'active' : ''} onClick={() => setPage(item)}>{item}</button>)}
              <button type="button" disabled={safePage >= pageCount} onClick={() => setPage(safePage + 1)} aria-label="Next page">›</button>
              <select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1); }} aria-label="Rows per page">
                {[5, 10].map((size) => <option key={size} value={size}>Show {size}</option>)}
              </select>
            </div>
          </footer>
        </aside>

        <article className="ta-detail">
          {!opportunity ? <p className="ta-empty">{record.loading ? 'Loading opportunity…' : 'Select an opportunity to review it.'}</p> : (
            <>
              <div className="ta-record">
                <div>
                  <div className="ta-record-top">
                    <b className="ta-ref">{opportunity.referenceNo}</b>
                    {kind ? <span className="ta-badge kind">{kind}</span> : null}
                    <span className={`ta-badge ${decided === 'No Bid' ? 'nobid' : decided === 'Bid' ? 'completed' : 'pending'}`}>{statusText}</span>
                    <Link href={`/commercial/tenders/workspace?id=${opportunity.id}`} target="_blank">Open in New Tab</Link>
                  </div>
                  <h2>{opportunity.title}</h2>
                  <p>{opportunity.clientName || '—'}{opportunity.category ? ` · ${opportunity.category}` : ''} · <span className={`ta-prio ${opportunity.priority || ''}`}>{opportunity.priority || '—'} priority</span></p>
                </div>
                {alert ? (
                  <div className={`ta-alert ${alert.late ? 'late' : ''}`} role={alert.late ? 'alert' : undefined}>
                    {alert.late ? <AlertTriangle size={20} /> : <Clock size={20} />}
                    <div><strong>{alert.title}</strong><small>({alert.sub})</small></div>
                  </div>
                ) : null}
              </div>

              <div className="ta-flow" aria-label="Approval workflow">
                {steps.map((step, index) => (
                  <div key={step.label} className={step.done ? 'done' : step.current ? 'current' : ''}>
                    <span>{step.done ? '✓' : index + 1}</span>
                    <small>{step.label}</small>
                    <small>{step.done ? 'Complete' : step.current ? 'Current Stage' : 'Pending'}</small>
                  </div>
                ))}
              </div>
              {decided === 'Bid' ? (
                <div className="ta-dept">
                  <span>Department review:</span>
                  {DEPARTMENT_REVIEW_STAGES.map((stage) => {
                    const done = approvals.some((item) => item.stage === stage && item.decision.toUpperCase() === 'APPROVE');
                    return <span key={stage} className={`ta-badge ${done ? 'done' : currentReview === stage && opportunity.ownerName ? 'current' : ''}`}>{stage}{done ? ' ✓' : ''}</span>;
                  })}
                </div>
              ) : null}

              <nav className="ta-tabs" aria-label="Opportunity sections">
                {tabDefs.map(([id, label, count]) => (
                  <button key={id} type="button" className={activeTab === id ? 'active' : ''} onClick={() => setDetailTab(id)}>
                    {label}{count === null ? '' : ` (${count})`}
                  </button>
                ))}
              </nav>

              <div className="ta-body">
                {activeTab === 'details' ? (
                  <div className="ta-overview">
                    <section>
                      <h3>Opportunity details</h3>
                      <Info label="Project Title" value={opportunity.title} />
                      <Info label="Client" value={opportunity.clientName} />
                      <Info label="Sector" value={opportunity.category} />
                      <Info label="Tender Type" value={opportunity.tenderType || opportunity.contractType} />
                      <Info label="Priority" value={opportunity.priority} />
                      <Info label="Received" value={receivedOf(opportunity) ? formatWhen(receivedOf(opportunity)) : ''} />
                      <div className="ta-pair"><span>Project Scope</span><b>{opportunity.description || '—'}</b></div>
                      <div className="ta-pair"><span>Key Requirements</span><b>{requirements.length ? <ul className="ta-list-plain">{requirements.map((line) => <li key={line}>{line}</li>)}</ul> : <span className="ta-muted">No key requirements have been recorded.</span>}</b></div>
                    </section>
                    <div>
                      <section>
                        <h3>Deadlines</h3>
                        <Deadline label="External Submission Date" value={external ? formatWhen(external) : '—'} days={externalDays} />
                        <Deadline label="Internal Submission Date (Default: 24h)" value={internalIso ? formatWhen(internalIso) : '—'} days={internalDays} />
                        <button type="button" onClick={() => setDetailTab('history')}>View deadline history</button>
                      </section>
                      <section>
                        <h3>Client information</h3>
                        <Info label="Client" value={opportunity.clientName} />
                        <Info label="Contact Person" value={opportunity.contactPerson} />
                        <Info label="Client Reference" value={opportunity.enquiryRef} />
                        <Info label="Sector" value={opportunity.category} />
                        <Info label="Location" value={opportunity.location || opportunity.projectLocation} />
                      </section>
                    </div>
                  </div>
                ) : null}

                {activeTab === 'documents' ? (
                  documents.length === 0 ? <p className="ta-muted">No client documents have been uploaded.</p> : (
                    <section className="ta-card">
                      {documents.map((file) => (
                        <div className="ta-pair" key={file.id}>
                          <span><b style={{ display: 'block', maxWidth: 'none', textAlign: 'left', color: '#0f172a' }}>{file.fileName}</b>{file.category} · {fileSize(file.sizeBytes)} · {formatWhen(file.uploadedAt)}</span>
                          <a href={`/api/commercial/tenders?resource=document&documentId=${file.id}`}>Open</a>
                        </div>
                      ))}
                    </section>
                  )
                ) : null}

                {activeTab === 'assessment' ? (
                  <AssessmentWorkspace
                    key={opportunity.id}
                    opportunity={opportunity}
                    approvals={approvals}
                    decided={decided}
                    showRestricted={gm || md}
                    proposalTurn={proposalTurn}
                    gmTurn={gmTurn}
                    values={assessmentValues}
                    errors={assessmentErrors}
                    onChange={updateAssessmentField}
                  />
                ) : null}

                {activeTab === 'decision' && showDecisionTab ? (
                  <section className="ta-card">
                    <h3>GM Commercial Approval</h3>
                    <p className="ta-muted" style={{ marginBottom: 12 }}>
                      Proposal has completed their assessment. Complete indicators {GM_INDICATOR_LABEL} in the assessment tab, then decide BID or NO BID, assign employee(s), and approve from the buttons below.
                    </p>
                    <div className="ta-choices">
                      <button type="button" className={`ta-choice bid ${choice === 'Bid' ? 'on' : ''}`} disabled={busy} onClick={() => setChoice('Bid')}>
                        <b><CheckCircle2 size={18} /> BID</b>
                        <small>{kind === 'EOI' ? 'Stops with GM Commercial' : 'Goes to the MD next'}</small>
                      </button>
                      <button type="button" className={`ta-choice nobid ${choice === 'No Bid' ? 'on' : ''}`} disabled={busy} onClick={() => setChoice('No Bid')}>
                        <b><XCircle size={18} /> NO BID</b>
                        <small>Stops here · reason required</small>
                      </button>
                    </div>
                    <p className="ta-muted" style={{ marginBottom: 12 }}>
                      {choice === 'Bid'
                        ? (kind === 'EOI' ? 'Assign the employee(s). This EOI stops with GM Commercial and does not go to the MD.' : 'Assign the employee(s). This ITT/RFQ BID goes to the MD for final approval.')
                        : choice === 'No Bid' ? 'Stops here. A reason is required in the comments.' : 'Choose BID or NO BID.'}
                    </p>
                    <div className="ta-decide-grid">
                      <div className="ta-form">
                        <div className="ta-field-label" style={{ marginBottom: 4 }}>Assigned employees <span className="ta-req">*</span></div>
                        <OfficerMultiSearch employees={directory} selected={officers} disabled={busy} onChange={setOfficers} />
                      </div>
                      {choice !== 'No Bid' ? (
                        <label>Internal submission deadline
                          <input type="date" value={internal} onChange={(event) => setInternal(event.target.value)} disabled={busy} />
                        </label>
                      ) : null}
                    </div>
                    <div style={{ minHeight: 160 }} aria-hidden="true" />
                  </section>
                ) : null}

                {activeTab === 'comments' ? (
                  approvals.filter((item) => item.comments).length === 0 ? <p className="ta-muted">No comments yet.</p> : (
                    <section className="ta-card">{approvals.filter((item) => item.comments).map((item) => <Comment key={item.id} item={item} />)}</section>
                  )
                ) : null}

                {activeTab === 'related' ? (
                  related.length === 0 ? <p className="ta-muted">No related enquiry is linked to this opportunity.</p> : (
                    <section className="ta-card">
                      {related.map((row) => (
                        <div className="ta-pair" key={row.id}>
                          <Link href={`/commercial/tenders/enquiries?id=${row.id}`} style={{ color: 'var(--blue)', fontWeight: 700 }}>{row.referenceNo}</Link>
                          <b>{row.title}</b>
                        </div>
                      ))}
                    </section>
                  )
                ) : null}

                {activeTab === 'history' ? (
                  audit.length === 0 ? <p className="ta-muted">No history has been recorded.</p> : (
                    <ol className="ta-history">
                      {audit.map((event) => (
                        <li key={event.id}><b>{event.action}</b> <small>{event.actor} · {formatWhen(event.createdAt)}</small><div>{event.details}</div></li>
                      ))}
                    </ol>
                  )
                ) : null}
              </div>

              <footer className="ta-actions">
                {activeTurn || canReview ? (
                  <div className="ta-dock">
                    {activeTurn === 'proposal' ? (
                      <label>
                        Priority <span className="ta-req">*</span>
                        <select value={reviewPriority} onChange={(event) => setReviewPriority(event.target.value)} disabled={busy} aria-label="Priority">
                          {['High', 'Medium', 'Low'].map((item) => <option key={item} value={item}>{item}</option>)}
                        </select>
                      </label>
                    ) : null}
                    <label>
                      {activeTurn === 'proposal' ? 'Review comments' : activeTurn === 'gm' ? 'Comments / NO BID reason' : activeTurn === 'md' ? 'Comments *' : 'Review comments'}
                      <textarea
                        rows={2}
                        maxLength={1000}
                        value={comments}
                        onChange={(event) => setComments(event.target.value)}
                        disabled={busy}
                        aria-label="Decision comments"
                        placeholder={activeTurn === 'proposal' ? 'Notes for GM Commercial, or the reason if returning for correction...' : activeTurn === 'gm' ? 'Decision notes, or the reason for NO BID...' : activeTurn === 'md' ? 'Final approval notes, or the reason for return...' : 'Comments (required to return this review)...'}
                      />
                    </label>
                  </div>
                ) : <p className="ta-muted">No action is required from you on this opportunity.</p>}

                {activeTurn === 'gm' && gmBlockers.length ? <div className="ta-hint">{gmBlockers.map((text) => <span key={text}>{text}</span>)}</div> : null}
                {confirmPanel}

                {activeTurn === 'proposal' ? (
                  <div className="ta-btns">
                    <button type="button" className="grow" disabled={busy || !comments.trim()} onClick={() => setConfirming('return')}>Return for Correction</button>
                    <button type="button" className="primary" disabled={busy || !reviewPriority} onClick={() => setConfirming('decision')}>Forward to GM Commercial</button>
                  </div>
                ) : null}
                {activeTurn === 'gm' ? (
                  <div className="ta-btns">
                    <button type="button" className="success" disabled={busy || !officers.length || !gmAssessmentOk} onClick={() => { setChoice('Bid'); setConfirming('decision'); }}>
                      {kind === 'EOI' ? 'Approve EOI' : 'Recommend Bid'}
                    </button>
                    <button type="button" className="danger" disabled={busy || !officers.length || !comments.trim() || !gmAssessmentOk} onClick={() => { setChoice('No Bid'); setConfirming('decision'); }}>
                      No Bid
                    </button>
                  </div>
                ) : null}
                {activeTurn === 'md' ? (
                  <div className="ta-btns">
                    <p className="ta-muted grow">Assigned employee{(opportunity.assignedOfficers?.length || 0) > 1 ? 's' : ''}: {opportunity.ownerName || '—'}</p>
                    <button type="button" disabled={busy || !comments.trim()} onClick={() => setConfirming('return')}>Return to GM Commercial</button>
                    <button type="button" className="primary" disabled={busy || !comments.trim()} onClick={() => setConfirming('decision')}>Give final approval</button>
                  </div>
                ) : null}

                {canReview && currentReview ? (
                  <div className="ta-stagebar">
                    <span>{currentReview} can start because the bid is approved and an officer is assigned.</span>
                    <span className="ta-btns">
                      <button type="button" disabled={busy} onClick={() => review(currentReview, 'RETURN')}>Return</button>
                      <button type="button" className="primary" disabled={busy} onClick={() => review(currentReview, 'APPROVE')}>Approve stage</button>
                    </span>
                  </div>
                ) : null}
              </footer>
            </>
          )}
        </article>
      </div>
    </div>
  );
}

function Info({ label, value }: { label: string; value?: string }) {
  return <div className="ta-pair"><span>{label}</span><b>{value || '—'}</b></div>;
}

function Deadline({ label, value, days }: { label: string; value: string; days: number | null }) {
  return (
    <div className="ta-pair">
      <span>{label}</span>
      <b>{value}{days != null ? <em className={days < 0 ? 'late' : ''}>{days < 0 ? 'Overdue' : `${days} days left`}</em> : null}</b>
    </div>
  );
}

function Comment({ item }: { item: TenderApproval }) {
  return <div className="ta-comment-row"><b>{item.actor} · {item.stage} · {item.decision}</b><p>{item.comments}</p><small>{formatWhen(item.createdAt)}</small></div>;
}

/**
 * Single assessment workspace around BidNoBidAssessmentForm (production field IDs).
 * Proposal (11) / GM Commercial (7) counters filter the criteria shown; the section rail pages through the form.
 */
function AssessmentWorkspace({
  opportunity,
  approvals,
  decided,
  showRestricted,
  proposalTurn,
  gmTurn,
  values,
  errors,
  onChange,
}: {
  opportunity: TenderOpportunity;
  approvals: TenderApproval[];
  decided: string;
  showRestricted: boolean;
  proposalTurn: boolean;
  gmTurn: boolean;
  values: Record<string, string>;
  errors: Record<string, string>;
  onChange: (fieldId: string, value: string) => void;
}) {
  const [owner, setOwner] = useState<OwnerFilter>(proposalTurn ? 'preparer' : 'all');
  const [section, setSection] = useState(0);
  const decision = approvals.find((item) => (item.stage === 'GM Commercial Approval' || item.stage === 'MD Final Approval' || item.stage === 'MD Bid / No Bid') && ['BID', 'NO BID'].includes(item.decision.toUpperCase()));
  const assessment = opportunity.bidNoBidAssessment;
  const editableAudience = proposalTurn ? 'preparer' as const : gmTurn ? 'gm' as const : undefined;
  const sectionStats = BID_NO_BID_SECTIONS.map((name, index) => {
    const indicators = indicatorsForAudience(owner).filter((item) => item.section === index);
    return { name, total: indicators.length, done: indicators.filter((item) => indicatorDone(item, values)).length };
  });
  const current = sectionStats[section];
  const errorSections = new Set(
    BID_NO_BID_INDICATORS.filter((item) => item.fields.some((field) => errors[field.id])).map((item) => item.section),
  );
  const hasValues = Object.keys(values).length > 0;

  return (
    <div className="ta-assess">
      <aside>
        <div className="ta-owner">
          <button type="button" className={owner === 'preparer' ? 'on' : ''} onClick={() => setOwner('preparer')} aria-pressed={owner === 'preparer'}>
            <small>Proposal Department</small><b>{PROPOSAL_INDICATOR_COUNT}</b><small>Criteria</small>
          </button>
          <button type="button" className={owner === 'gm' ? 'on' : ''} onClick={() => setOwner('gm')} aria-pressed={owner === 'gm'}>
            <small>GM Commercial</small><b>{GM_INDICATOR_COUNT}</b><small>Criteria</small>
          </button>
        </div>
        <button type="button" className={owner === 'all' ? 'active' : ''} onClick={() => setOwner('all')} aria-pressed={owner === 'all'}>
          <span>All criteria</span><small>{BID_NO_BID_INDICATORS.length}</small>
        </button>
        {sectionStats.map((item, index) => (
          <button key={item.name} type="button" className={`${section === index ? 'active' : ''} ${item.total && item.done === item.total ? 'done' : ''}`} onClick={() => setSection(index)}>
            <span>{item.total && item.done === item.total ? '✓ ' : ''}{item.name}{errorSections.has(index) ? ' ⚠' : ''}</span>
            <small>{item.done}/{item.total}</small>
          </button>
        ))}
      </aside>
      <section className="ta-assess-main">
        <div className="ta-assess-note">
          <strong>Official decision</strong>
          <p>
            {decided
              ? `The recorded decision is ${decided}.`
              : proposalTurn
                ? 'Proposal completes the assessment first, then sends to GM Commercial. Indicators 9, 11, 12, 15, 16, 17 and 18 stay with GM Commercial; your section is not compulsory, but fill what you can before sending.'
                : `No bid decision yet. After Proposal assessment, GM Commercial completes indicators ${GM_INDICATOR_LABEL}, then decides BID or NO BID.`}
          </p>
          {decision ? <p>{decision.actor} · {formatWhen(decision.createdAt)}{decision.comments ? ` · ${decision.comments}` : ''}</p> : null}
          {assessment?.completedAt ? <p>Proposal assessment saved {formatWhen(assessment.completedAt)}{assessment.completedBy ? ` by ${assessment.completedBy}` : ''}.</p> : null}
          {assessment?.gmCompletedAt ? <p>GM assessment completed {formatWhen(assessment.gmCompletedAt)}{assessment.gmCompletedBy ? ` by ${assessment.gmCompletedBy}` : ''}.</p> : null}
        </div>
        <h3>{current.name}</h3>
        {!hasValues ? (
          <p className="ta-muted">No BID / NO BID assessment values yet. Proposal will complete their section on Approvals.</p>
        ) : current.total === 0 ? (
          <p className="ta-muted">No {owner === 'gm' ? 'GM Commercial' : 'Proposal'} criteria in this section.</p>
        ) : (
          <div className="ta-form">
            <BidNoBidAssessmentForm
              values={values}
              errors={errors}
              audience={owner}
              sectionIndex={section}
              editableAudience={editableAudience}
              readOnly={!editableAudience}
              showRestricted={showRestricted}
              lockFromOpportunity={proposalTurn}
              onChange={onChange}
            />
          </div>
        )}
        <div className="ta-section-nav">
          <button type="button" disabled={section === 0} onClick={() => setSection(section - 1)}>Previous section</button>
          <button type="button" disabled={section >= BID_NO_BID_SECTIONS.length - 1} onClick={() => setSection(section + 1)}>Next section</button>
        </div>
      </section>
    </div>
  );
}
