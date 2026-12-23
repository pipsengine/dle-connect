import { departmentsMatch } from '@/lib/it-asset-department';
import { externalId, hasRole, isEmail, isExternalId, isPdfName, userByEmail, userById, userName } from './meta';
import type { ApprovalStep, DcDocument, DcUser, DocVersion } from './types';

/**
 * Pure workflow and permission rules. The pages and the store both use these, so the rules live in one
 * place and can move to the backend unchanged.
 */

export const sourceVersion = (d: DcDocument) => d.versions.find((v) => v.id === d.sourceVersionId) ?? d.versions[0];

/** Note prefix on each file that was joined into a combined PDF. */
export const PACKET_PART_NOTE = 'Part of the combined document';

/** Files joined into the current combined PDF, in upload order. */
export function packetParts(d: DcDocument): DocVersion[] {
  const source = sourceVersion(d);
  if (source.kind !== 'combined') return [];
  const earlier = d.versions.reduce((max, v) => (v.kind === 'combined' && v.number < source.number ? Math.max(max, v.number) : max), 0);
  return d.versions.filter((v) => v.number > earlier && v.number < source.number && (v.note ?? '').startsWith(PACKET_PART_NOTE)).sort((a, b) => a.number - b.number);
}

/** The combined PDF a stored file belongs to, when it was uploaded as part of one. */
export function packetForPart(d: DcDocument, part: DocVersion): DocVersion | null {
  if (!(part.note ?? '').startsWith(PACKET_PART_NOTE)) return null;
  return d.versions.filter((v) => v.kind === 'combined' && v.number > part.number).sort((a, b) => a.number - b.number)[0] ?? null;
}

/** The PDF shown for a version: a later rotated or converted PDF when there is one, otherwise the file itself when it is a PDF. */
export const pdfFor = (d: DcDocument, v: DocVersion): DocVersion | null => {
  const derived = d.versions.filter((x) => x.kind === 'converted' && x.basedOn === v.number).sort((a, b) => b.number - a.number)[0];
  if (derived) return derived;
  return isPdfName(v.fileName) ? v : null;
};

/** The PDF that is previewed and signed: the source itself, or the PDF converted from a Word / Excel source. */
export const pdfBase = (d: DcDocument) => pdfFor(d, sourceVersion(d));

/** True when the document can be previewed and signed (a PDF, or converted to one). */
export const isPdfDoc = (d: DcDocument) => !!pdfBase(d);

/** The lowest stage that still has an outstanding step while the document is in review. */
export function activeStage(d: DcDocument): number | null {
  if (d.status !== 'in_review' || !d.workflow) return null;
  const pending = d.workflow.steps.filter((s) => s.decision === 'pending').map((s) => s.stage);
  return pending.length ? Math.min(...pending) : null;
}

/** Steps waiting on someone right now. */
export const outstandingSteps = (d: DcDocument): ApprovalStep[] => {
  const stage = activeStage(d);
  return stage == null ? [] : d.workflow!.steps.filter((s) => s.stage === stage && s.decision === 'pending');
};

export const pendingStepFor = (d: DcDocument, userId: string) => outstandingSteps(d).find((s) => s.approverId === userId);

export function progress(d: DcDocument) {
  const steps = d.workflow?.steps ?? [];
  return { done: steps.filter((s) => s.decision === 'approved').length, total: steps.length };
}

export const stages = (steps: ApprovalStep[]) => [...new Set(steps.map((s) => s.stage))].sort((a, b) => a - b);

/** The PDF a new signature is applied to: the latest signed output of this round, else the source. */
export function workingVersion(d: DcDocument): DocVersion {
  const round = d.workflow?.round ?? 1;
  const signed = d.versions.filter((v) => v.kind === 'signed' && v.round === round);
  return signed.length ? signed.reduce((a, b) => (b.number > a.number ? b : a)) : (pdfBase(d) ?? sourceVersion(d));
}

/** The approved / signed result offered as "the final document". */
export function finalVersion(d: DcDocument): DocVersion | null {
  if (d.status === 'completed') return workingVersion(d);
  if (d.status === 'approved') return sourceVersion(d);
  return null;
}

// --- Visibility ---------------------------------------------------------------------------------------

const sameId = (a: string | undefined, b: string | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

export const isInvolved = (d: DcDocument, userId: string) => sameId(d.ownerId, userId) || !!d.workflow?.steps.some((s) => sameId(s.approverId, userId));

/** IT and the Global Super Administrator. Their portal roles include admin and auditor. */
export const seesEverything = (u: DcUser | undefined) => hasRole(u, 'admin', 'auditor');

/** Line manager of the department the document is filed under. */
export function managesDepartment(u: DcUser | undefined, department: string) {
  if (!u || !department.trim()) return false;
  return (u.managedDepartments || []).some((item) => departmentsMatch(item, department));
}

/**
 * IT and the Global Super Administrator see every document.
 * A line manager sees every document filed under a department they manage.
 * Everyone else sees documents they uploaded, and documents sent to them once they leave draft.
 */
export function canView(d: DcDocument, u: DcUser | undefined) {
  if (!u) return false;
  if (seesEverything(u)) return true;
  if (managesDepartment(u, d.department)) return true;
  if (sameId(d.ownerId, u.id)) return true;
  if (d.status === 'draft') return false;
  return !!d.workflow?.steps.some((s) => sameId(s.approverId, u.id));
}

export const canUpload = (u: DcUser | undefined) => hasRole(u, 'submitter', 'controller');
export const canSign = (u: DcUser | undefined) => hasRole(u, 'approver');
/** The audit page is scoped to documents the user can already see. */
export const canViewAudit = (u: DcUser | undefined) => !!u?.id;

/** Owner edits while the document is not in someone else's hands. */
export const canEdit = (d: DcDocument, u: DcUser | undefined) => !!u && d.ownerId === u.id && (d.status === 'draft' || d.status === 'changes_requested');
export const canWithdraw = (d: DcDocument, u: DcUser | undefined) => !!u && d.ownerId === u.id && d.status === 'in_review';
export const canRemind = (d: DcDocument, u: DcUser | undefined) => !!u && d.status === 'in_review' && (sameId(d.ownerId, u.id) || managesDepartment(u, d.department) || hasRole(u, 'admin'));

/** The approver's display name (staff member or external person). */
export const stepName = (s: { approverId: string; external?: { name: string; email: string } }) => (s.external ? s.external.name || s.external.email : userName(s.approverId));

/** Finds the step an external approval link belongs to. */
export function findByToken(docs: DcDocument[], token: string): { doc: DcDocument; step: ApprovalStep } | null {
  for (const doc of docs) {
    const step = doc.workflow?.steps.find((s) => s.external?.token === token);
    if (step) return { doc, step };
  }
  return null;
}

type RouteStepLike = { approverId: string; external?: { name: string; email: string } };

/** Validates an approval route before submission. */
export function routeProblem(steps: RouteStepLike[], ownerId: string): string | null {
  if (!steps.length) return 'Add at least one approver.';
  for (const s of steps) {
    if (s.external) {
      if (!s.external.name.trim()) return 'Enter the name of each external approver.';
      if (!isEmail(s.external.email)) return `Enter a valid email address for ${s.external.name.trim() || 'the external approver'}.`;
      const staff = userByEmail(s.external.email);
      if (staff) return `${s.external.email} belongs to ${staff.name}. Choose them from the staff list instead.`;
    } else if (!s.approverId) return 'Choose an approver for every step.';
  }
  const ids = steps.map((s) => (s.external ? externalId(s.external.email) : s.approverId));
  if (new Set(ids).size !== ids.length) return 'Each approver can appear only once in the route.';
  if (ids.includes(ownerId)) return 'The submitter cannot approve their own document.';
  if (ids.some((id) => !isExternalId(id) && !hasRole(userById(id), 'approver'))) return 'Every staff approver must hold the Approver / Signatory role.';
  return null;
}

/** True when an external link can still be used. */
export function linkProblem(doc: DcDocument, step: ApprovalStep, now = Date.now()): string | null {
  if (step.decision !== 'pending') return 'You have already responded to this request. Thank you.';
  if (doc.status !== 'in_review') return 'This document is no longer waiting for approval.';
  if (!outstandingSteps(doc).some((s) => s.id === step.id)) return 'This request is not active yet.';
  if (step.external?.expiresAt && new Date(step.external.expiresAt).getTime() < now) return 'This link has expired. Ask the sender to send a reminder for a new link.';
  return null;
}
