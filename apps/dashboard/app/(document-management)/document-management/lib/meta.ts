import type { AuditAction, DcUser, DocStatus, Role, VersionKind, WorkflowType } from './types';

/**
 * Staff directory loaded from DLE_Enterprise HRIS. The signed-in user is included with portal roles.
 */
let directory: DcUser[] = [];

export function setDirectory(users: DcUser[]) {
  directory = users;
  const names = new Set(BASE_DEPARTMENTS);
  for (const user of users) {
    if (user.department) names.add(user.department);
  }
  DEPARTMENTS.splice(0, DEPARTMENTS.length, ...[...names].sort((a, b) => a.localeCompare(b)));
}

export const directoryUsers = () => directory;

const sameId = (a: string | undefined, b: string | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export const userById = (id: string | undefined): DcUser | undefined => directory.find((u) => sameId(u.id, id));
/**
 * Display name for a user id. External people appear in audit entries as "ext:Name <email>" and in
 * approval steps as "ext:<email>".
 */
export function userName(id: string | undefined) {
  if (id?.startsWith('ext:')) {
    const m = /^ext:(.*) <(.*)>$/.exec(id);
    return m ? `${m[1]} (external)` : `${id.slice(4)} (external)`;
  }
  return userById(id)?.name ?? 'Unknown user';
}

const HONORIFIC = /^(mr|mrs|ms|miss|dr|engr|eng|prof|professor|chief|alhaji|alhaja|pastor|rev|reverend|sir|dame|hon|barr|arc|mallam|malam|hajiya|prince|princess)\.?$/i;

/** First name for a greeting, skipping a leading title such as "Mr." */
export function givenName(fullName: string) {
  const name = fullName
    .split(/\s+/)
    .map((part) => part.trim())
    .find((part) => part && !HONORIFIC.test(part));
  if (!name) return 'there';
  return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
}

/** Full name with a leading title such as "Mr." or "Mrs." removed. */
export function nameWithoutTitle(fullName: string) {
  const parts = fullName.split(/\s+/).map((part) => part.trim()).filter(Boolean);
  while (parts.length > 1 && HONORIFIC.test(parts[0])) parts.shift();
  return parts.join(' ');
}

/** A payroll or job code such as P0146, L2796 or PJT04, with no job description. */
const bareStaffCode = (value: string, employeeId: string) => {
  const text = value.trim();
  if (!text) return true;
  if (employeeId && text.toLowerCase() === employeeId.toLowerCase()) return true;
  return /^[A-Z]{1,6}\d{0,6}$/i.test(text);
};

/** Drops a leading job code. "PJT04 - AG. IT MANAGER" becomes "AG. IT MANAGER". */
const titleWithoutCode = (value: string | undefined) => {
  const text = (value || '').trim();
  const coded = text.match(/^([A-Za-z][A-Za-z0-9]{0,12})\s*[-–—]\s+(.+)$/);
  return (coded ? coded[2] : text).trim();
};

/** Job title shown under a person's name. An employee code is never used here. */
export function jobTitleOf(user: { id?: string; jobTitle?: string; designation?: string } | undefined) {
  const id = (user?.id || '').trim();
  const candidates = [titleWithoutCode(user?.jobTitle), titleWithoutCode(user?.designation)];
  return candidates.find((title) => title && !bareStaffCode(title, id)) || '';
}

export const isExternalId = (id: string) => id.startsWith('ext:');
export const externalId = (email: string) => `ext:${email.trim().toLowerCase()}`;
export const externalActor = (name: string, email: string) => `ext:${name} <${email}>`;
export const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());
export const userByEmail = (email: string) => directory.find((u) => u.email.toLowerCase() === email.trim().toLowerCase());
/** External sign-in links stay valid for this many days. */
export const EXTERNAL_LINK_DAYS = 14;
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

export const ROLE_LABEL: Record<Role, string> = {
  submitter: 'Document Submitter',
  approver: 'Approver / Signatory',
  controller: 'Document Controller',
  admin: 'System Administrator',
  auditor: 'Auditor (read-only)',
};

export const hasRole = (u: DcUser | undefined, ...roles: Role[]) => !!u && u.roles.some((r) => roles.includes(r));
export const approvers = () => directory.filter((u) => u.roles.includes('approver'));

export const CATEGORIES = ['Memo', 'Invoice', 'Purchase Request', 'Contract', 'Report', 'Form', 'Policy', 'Other'];
const BASE_DEPARTMENTS = ['Administration', 'Engineering', 'Finance', 'HSE', 'Human Resources', 'IT', 'Management', 'Procurement', 'Projects', 'Quality'];
export const DEPARTMENTS: string[] = [...BASE_DEPARTMENTS];

export const STATUS: Record<DocStatus, { label: string; tone: string; dot: string }> = {
  draft: { label: 'Draft', tone: 'bg-slate-100 text-slate-700', dot: 'bg-slate-400' },
  in_review: { label: 'In review', tone: 'bg-amber-50 text-amber-700', dot: 'bg-amber-500' },
  changes_requested: { label: 'Changes requested', tone: 'bg-violet-50 text-violet-700', dot: 'bg-violet-500' },
  rejected: { label: 'Rejected', tone: 'bg-red-50 text-red-700', dot: 'bg-red-500' },
  approved: { label: 'Approved', tone: 'bg-sky-50 text-sky-700', dot: 'bg-sky-500' },
  completed: { label: 'Completed', tone: 'bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
};

export const WORKFLOW_TYPES: { value: WorkflowType; label: string; description: string }[] = [
  { value: 'individual', label: 'Individual', description: 'One designated approver.' },
  { value: 'sequential', label: 'Sequential', description: 'Approvers act in order; the next is notified when the previous step is done.' },
  { value: 'parallel', label: 'Parallel', description: 'All selected approvers review at the same stage.' },
];

export const VERSION_KIND: Record<VersionKind, string> = { original: 'Original', revision: 'Revision', converted: 'Converted PDF', signed: 'Signed output', combined: 'Combined PDF' };

/** File name for the PDF joined from several uploads. */
export function combinedFileName(title: string) {
  const base = title
    .replace(/\.pdf$/i, '')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 120);
  return `${base || 'Combined document'}.pdf`;
}

export const ACTION_LABEL: Record<AuditAction, string> = {
  uploaded: 'Uploaded',
  details_updated: 'Details updated',
  route_set: 'Approval route set',
  submitted: 'Submitted for approval',
  withdrawn: 'Withdrawn',
  viewed: 'Viewed',
  downloaded: 'Downloaded',
  approved: 'Approved',
  signed: 'Signature applied',
  rejected: 'Rejected',
  changes_requested: 'Changes requested',
  revision_uploaded: 'Revision uploaded',
  converted: 'Converted to PDF',
  rotated: 'Rotated',
  resubmitted: 'Resubmitted',
  reminder_sent: 'Reminder sent',
  completed: 'Workflow completed',
  deleted: 'Draft deleted',
  signature_registered: 'Signature registered',
  signature_removed: 'Signature removed',
  email_sent: 'Email sent',
  external_access: 'External access',
};

// --- Files ------------------------------------------------------------------------------------------

/** Accepted at launch (proposal 3.1 / 6); final list still to be confirmed. */
export const ACCEPTED_TYPES: Record<string, string[]> = {
  pdf: ['application/pdf'],
  doc: ['application/msword'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  xls: ['application/vnd.ms-excel'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
};
export const ACCEPT_ATTR = Object.keys(ACCEPTED_TYPES)
  .map((e) => `.${e}`)
  .join(',');
export const MAX_FILE_MB = 15;

export const extOf = (fileName: string) => fileName.split('.').pop()?.toLowerCase() ?? '';
export const isPdfName = (fileName: string) => extOf(fileName) === 'pdf';

/** Extension and MIME type must agree (browsers sometimes report an empty type, which is allowed). */
export function checkFileType(file: { name: string; type: string; size: number }): string | null {
  const ext = extOf(file.name);
  const mimes = ACCEPTED_TYPES[ext];
  if (!mimes) return 'Only PDF, Word (DOC/DOCX) and Excel (XLS/XLSX) files are accepted.';
  if (file.type && !mimes.includes(file.type) && file.type !== 'application/octet-stream') return `The file content type (${file.type}) does not match a .${ext} file.`;
  if (file.size === 0) return 'The file is empty.';
  if (file.size > MAX_FILE_MB * 1024 * 1024) return `Files must be ${MAX_FILE_MB} MB or smaller.`;
  return null;
}

export const fileSize = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

// --- Dates ------------------------------------------------------------------------------------------

/** "12 Nov 2026" */
export const fmtDate = (iso: string | undefined) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
/** "12 Nov 2026, 14:05" */
export const fmtDateTime = (iso: string | undefined) =>
  iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

export function timeAgo(iso: string, now = Date.now()) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d < 30 ? `${d} day${d === 1 ? '' : 's'} ago` : fmtDate(iso);
}
