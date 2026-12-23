/**
 * Document Management grants. Everyday pages are the employee baseline.
 * Email outbox, the audit log, and company-wide records are separate grants.
 * A published Access Control choice that mentions any document page replaces the baseline pages.
 */

export const DOCUMENT_PAGE = {
  dashboard: 'page.document-management.dashboard.view',
  documents: 'page.document-management.documents.view',
  upload: 'page.document-management.upload.view',
  myUploads: 'page.document-management.my-uploads.view',
  pending: 'page.document-management.pending.view',
  awaiting: 'page.document-management.awaiting.view',
  completed: 'page.document-management.completed.view',
  rejected: 'page.document-management.rejected.view',
  signatures: 'page.document-management.signatures.view',
  emailOutbox: 'page.document-management.email-outbox.view',
  audit: 'page.document-management.audit.view',
  company: 'page.document-management.company.view',
} as const;

export type DocumentPageKey = keyof typeof DOCUMENT_PAGE;

const PAGE_PREFIX = 'page.document-management.';

export const DOCUMENT_PORTAL_VIEW = [
  'view_document_management',
  'documents.view',
  'documents.download',
  DOCUMENT_PAGE.dashboard,
  DOCUMENT_PAGE.documents,
  DOCUMENT_PAGE.myUploads,
  DOCUMENT_PAGE.pending,
  DOCUMENT_PAGE.awaiting,
  DOCUMENT_PAGE.completed,
  DOCUMENT_PAGE.rejected,
  DOCUMENT_PAGE.signatures,
];

export const DOCUMENT_PORTAL_WORK = [
  ...DOCUMENT_PORTAL_VIEW,
  'documents.create',
  'documents.edit',
  'documents.submit',
  'documents.approve',
  'documents.reject',
  DOCUMENT_PAGE.upload,
];

export type DocumentAccess = {
  enter: boolean;
  dashboard: boolean;
  documents: boolean;
  upload: boolean;
  myUploads: boolean;
  pending: boolean;
  awaiting: boolean;
  completed: boolean;
  rejected: boolean;
  signatures: boolean;
  emailOutbox: boolean;
  audit: boolean;
  company: boolean;
  approve: boolean;
  reject: boolean;
};

const has = (permissions: string[], key: string) => permissions.includes('*') || permissions.includes(key) || permissions.includes(`${key.split('.').slice(0, -1).join('.')}.*`);

/** Which portal pages and actions this permission list allows. Company-wide records are never implied by documents.*. */
export function documentAccess(permissions: string[], isGlobalAdmin = false): DocumentAccess {
  const all = isGlobalAdmin || permissions.includes('*');
  const moduleAdmin = all || permissions.includes('documents.*');
  // A page opens only from its own grant. documents.* does not turn pages back on after an admin removes them.
  const page = (key: string) => all || has(permissions, key);
  const company = all || permissions.includes(DOCUMENT_PAGE.company) || permissions.includes('page.document-management.company.*');
  return {
    enter: all || moduleAdmin || permissions.includes('documents.view') || permissions.includes('view_document_management') || permissions.some((item) => item.startsWith(PAGE_PREFIX)),
    dashboard: page(DOCUMENT_PAGE.dashboard),
    documents: page(DOCUMENT_PAGE.documents),
    upload: page(DOCUMENT_PAGE.upload),
    myUploads: page(DOCUMENT_PAGE.myUploads),
    pending: page(DOCUMENT_PAGE.pending),
    awaiting: page(DOCUMENT_PAGE.awaiting),
    completed: page(DOCUMENT_PAGE.completed),
    rejected: page(DOCUMENT_PAGE.rejected),
    signatures: page(DOCUMENT_PAGE.signatures),
    emailOutbox: page(DOCUMENT_PAGE.emailOutbox),
    audit: page(DOCUMENT_PAGE.audit),
    company,
    approve: all || moduleAdmin || permissions.includes('documents.approve'),
    reject: all || moduleAdmin || permissions.includes('documents.reject'),
  };
}

/**
 * When an admin has published any Document Management page, those published pages are the ones that stay on.
 * A role baseline page that was unticked is removed.
 */
export function applyDocumentPageChoice(permissions: string[], published: string[]): string[] {
  const chosen = published.filter((permission) => permission.startsWith(PAGE_PREFIX));
  if (!chosen.length) return permissions;
  const rest = permissions.filter((permission) => !permission.startsWith(PAGE_PREFIX));
  const next = [...rest, ...chosen];
  const canEnter = chosen.some((permission) => permission.endsWith('.view') || permission.endsWith('.*'));
  const withoutDoor = canEnter ? next : next.filter((permission) => permission !== 'view_document_management' && permission !== 'documents.view');
  if (canEnter) {
    if (!withoutDoor.includes('view_document_management')) withoutDoor.push('view_document_management');
    if (!withoutDoor.includes('documents.view')) withoutDoor.push('documents.view');
  }
  return Array.from(new Set(withoutDoor));
}

/** The portal page a path belongs to. A single document stays available to anyone who can enter. */
export function documentPageForPath(pathname: string): DocumentPageKey | 'record' | null {
  const path = pathname.split('?')[0].replace(/\/$/, '') || '/';
  if (path === '/document-management' || path === '/document-management/dashboard') return 'dashboard';
  if (path === '/document-management/documents') return 'documents';
  if (path.startsWith('/document-management/documents/')) return 'record';
  if (path.startsWith('/document-management/upload')) return 'upload';
  if (path.startsWith('/document-management/my-uploads')) return 'myUploads';
  if (path.startsWith('/document-management/pending-my-approval')) return 'pending';
  if (path.startsWith('/document-management/awaiting-approval')) return 'awaiting';
  if (path.startsWith('/document-management/completed')) return 'completed';
  if (path.startsWith('/document-management/rejected')) return 'rejected';
  if (path.startsWith('/document-management/signatures')) return 'signatures';
  if (path.startsWith('/document-management/email-outbox')) return 'emailOutbox';
  if (path.startsWith('/document-management/audit-log')) return 'audit';
  return null;
}
