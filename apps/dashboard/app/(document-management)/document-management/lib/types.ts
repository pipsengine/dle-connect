/**
 * Document Control & Management module (proposal v0.1, 1 December 2026).
 * Frontend-only data model mirroring the proposal's conceptual entities: Documents, DocumentVersions,
 * UserSignatures, ApprovalWorkflows / ApprovalSteps / DocumentApprovals (held on the document) and
 * DocumentAuditLogs. File contents live in IndexedDB, keyed by version id.
 */

export type Role = 'submitter' | 'approver' | 'controller' | 'admin' | 'auditor';

export interface DcUser {
  id: string;
  name: string;
  designation: string;
  /** Job title from HRIS, shown under the person's name. */
  jobTitle?: string;
  department: string;
  email: string;
  roles: Role[];
  /** Departments this person manages as a line manager. Documents in these departments are visible to them. */
  managedDepartments?: string[];
}

export type DocStatus =
  | 'draft' // uploaded, not yet submitted
  | 'in_review' // moving through the approval route
  | 'changes_requested' // returned to the submitter
  | 'rejected'
  | 'approved' // all approvals recorded; no signed output (Word / Excel source)
  | 'completed'; // all approval and signing steps complete; final PDF available

/** "converted": a PDF made from a Word / Excel original. "combined": one PDF joined from several uploaded files. */
export type VersionKind = 'original' | 'revision' | 'converted' | 'signed' | 'combined';

export interface DocVersion {
  id: string;
  number: number;
  kind: VersionKind;
  fileName: string;
  mimeType: string;
  size: number;
  createdAt: string;
  createdBy: string;
  /** Approval round the version belongs to (a resubmission starts a new round). */
  round: number;
  /** For signed outputs: the version the signature was applied to; for converted PDFs: the version converted. */
  basedOn?: number;
  note?: string;
}

export type SignMethod = 'saved' | 'drawn' | 'typed' | 'upload';

export type WorkflowType = 'individual' | 'sequential' | 'parallel';
export type Decision = 'pending' | 'approved' | 'rejected' | 'changes_requested';

/** Where a signature was placed, as fractions of the displayed page (top-left origin). */
export interface Placement {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Someone outside the system who approves through an emailed link. */
export interface ExternalApprover {
  name: string;
  email: string;
  /** Issued when the step becomes active; a new round or a withdrawal issues new ones. */
  token?: string;
  /** One-time access code sent with the link. */
  code?: string;
  invitedAt?: string;
  expiresAt?: string;
}

export interface ApprovalStep {
  id: string;
  /** Steps with the same stage number act in parallel; stages run in order. */
  stage: number;
  /** A user id, or "ext:<email>" for an external approver. */
  approverId: string;
  external?: ExternalApprover;
  /** Where this approver's signature goes, set by the submitter. */
  placement?: Placement;
  /** Approve and sign (PDF only) or approve only. */
  requireSignature: boolean;
  /** When the approver was asked (notified and emailed) in this round. */
  requestedAt?: string;
  decision: Decision;
  decidedAt?: string;
  comment?: string;
  signature?: { versionId: string; method: SignMethod; placement: Placement };
}

export interface Workflow {
  type: WorkflowType;
  steps: ApprovalStep[];
  round: number;
}

export interface DcDocument {
  id: string;
  ref: string;
  title: string;
  description: string;
  category: string;
  department: string;
  ownerId: string;
  status: DocStatus;
  versions: DocVersion[];
  /** The current source file (latest original or revision). */
  sourceVersionId: string;
  workflow: Workflow | null;
  createdAt: string;
  updatedAt: string;
  submittedAt?: string;
  completedAt?: string;
  /** Last reminder for the current approval stage. Filled when the workspace is loaded. */
  lastReminderAt?: string;
  reminderCount?: number;
}

export type AuditAction =
  | 'uploaded'
  | 'details_updated'
  | 'route_set'
  | 'submitted'
  | 'withdrawn'
  | 'viewed'
  | 'downloaded'
  | 'approved'
  | 'signed'
  | 'rejected'
  | 'changes_requested'
  | 'revision_uploaded'
  | 'converted'
  | 'rotated'
  | 'resubmitted'
  | 'reminder_sent'
  | 'completed'
  | 'deleted'
  | 'signature_registered'
  | 'signature_removed'
  | 'email_sent'
  | 'external_access';

export interface AuditEvent {
  id: string;
  at: string;
  actorId: string;
  action: AuditAction;
  docId?: string;
  /** Kept so the entry stays readable if a draft is deleted. */
  docRef?: string;
  versionNumber?: number;
  detail: string;
}

export interface DcNotification {
  id: string;
  userId: string;
  at: string;
  docId: string;
  message: string;
  read: boolean;
}

export interface UserSignature {
  userId: string;
  /** PNG data URL. */
  dataUrl: string;
  method: 'upload' | 'draw' | 'type';
  updatedAt: string;
}

/**
 * An email the system sends. The frontend-only build keeps them in an outbox; the backend will deliver
 * them through the company mail server.
 */
export interface OutboxEmail {
  id: string;
  at: string;
  to: string;
  toName: string;
  subject: string;
  body: string;
  link?: string;
  docId?: string;
  /** Staff employee code, used to resolve the official mailbox before sending. */
  recipientId?: string;
  /** Branded template fields. The mail service sends these through the DLE Connect email layout. */
  headline?: string;
  intro?: string;
  tone?: 'info' | 'success' | 'warning' | 'danger' | 'neutral';
  statusBadge?: string;
  details?: { label: string; value: string }[];
  note?: string;
  actionLabel?: string;
  /** Final document version attached to a completion email. */
  attachmentVersionId?: string;
  delivery?: 'queued' | 'sent' | 'failed';
  deliveryError?: string;
}

export interface DcState {
  documents: DcDocument[];
  audit: AuditEvent[];
  notifications: DcNotification[];
  signatures: Record<string, UserSignature>;
  emails: OutboxEmail[];
}
