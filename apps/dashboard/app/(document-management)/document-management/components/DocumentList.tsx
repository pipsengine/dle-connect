"use client";

import { ArrowDownUp, FileText, FileUp, Search, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { CATEGORIES, DEPARTMENTS, extOf, fmtDate, hasRole, STATUS, timeAgo, userName } from '../lib/meta';
import { useDocumentControl } from '../lib/store';
import type { DcDocument, DcUser, DocStatus } from '../lib/types';
import { managesDepartment, outstandingSteps, packetParts, pendingStepFor, progress, sourceVersion, stepName } from '../lib/workflow';
import { Avatar, ButtonLink, Card, cx, EmptyState, compactInput, inputClass, PageHeader, PageSkeleton, StatusBadge } from './ui';

export type ListView = 'all' | 'mine' | 'pending' | 'awaiting' | 'completed' | 'rejected';

const VIEWS: Record<ListView, { title: string; description: string; empty: string; filter: (d: DcDocument, u: DcUser) => boolean }> = {
  all: { title: 'All Documents', description: 'Every document within your permitted scope.', empty: 'No documents yet.', filter: () => true },
  mine: { title: 'My Uploads', description: 'Documents you uploaded, including drafts.', empty: 'You have not uploaded any documents.', filter: (d, u) => d.ownerId === u.id },
  pending: { title: 'Pending My Approval', description: 'Documents waiting for your decision.', empty: 'Nothing is waiting for your approval.', filter: (d, u) => !!pendingStepFor(d, u.id) },
  awaiting: {
    title: 'Awaiting Approval',
    description: 'Documents in review that are waiting on approvers.',
    empty: 'No documents are waiting on approvers.',
    filter: (d, u) => d.status === 'in_review' && (d.ownerId.trim().toLowerCase() === u.id.trim().toLowerCase() || hasRole(u, 'admin', 'auditor') || managesDepartment(u, d.department)),
  },
  completed: { title: 'Completed', description: 'Documents whose approval (and signing, for PDFs) is complete.', empty: 'No completed documents yet.', filter: (d) => d.status === 'completed' || d.status === 'approved' },
  rejected: { title: 'Rejected', description: 'Documents rejected during approval.', empty: 'No rejected documents.', filter: (d) => d.status === 'rejected' },
};

type Sort = 'updated' | 'created' | 'title';

const FILE_TONE: Record<string, string> = { pdf: 'bg-red-50 text-red-600', doc: 'bg-blue-50 text-blue-600', docx: 'bg-blue-50 text-blue-600', xls: 'bg-emerald-50 text-emerald-600', xlsx: 'bg-emerald-50 text-emerald-600' };

export function FileIcon({ fileName }: { fileName: string }) {
  const ext = extOf(fileName);
  return (
    <span className={cx('flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-xl', FILE_TONE[ext] ?? 'bg-slate-100 text-slate-500')}>
      <FileText className="h-4 w-4" />
      <span className="text-[9px] font-bold uppercase leading-none">{ext}</span>
    </span>
  );
}

/** "With Emeka Obi" / "Step 1 of 2" style summary of where the document is. */
export function WhereIsIt({ d }: { d: DcDocument }) {
  const p = progress(d);
  const waiting = outstandingSteps(d);
  if (d.status === 'in_review' && waiting.length)
    return (
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <div className="flex -space-x-1.5">
            {waiting.map((s) => (
              <Avatar key={s.id} userId={s.approverId} name={stepName(s)} size="sm" />
            ))}
          </div>
          <span className="truncate text-sm text-slate-700">{waiting.map(stepName).join(', ')}</span>
        </div>
        <div className="mt-1.5 flex items-center gap-2">
          <div className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-amber-500" style={{ width: `${(p.done / Math.max(1, p.total)) * 100}%` }} />
          </div>
          <span className="text-xs text-slate-500">
            {p.done}/{p.total} approved
          </span>
        </div>
      </div>
    );
  if (d.status === 'draft') return <span className="text-sm text-slate-400">Not submitted</span>;
  if (d.status === 'changes_requested') return <span className="text-sm text-slate-600">With {userName(d.ownerId)}</span>;
  if (d.status === 'rejected') return <span className="text-sm text-slate-600">Closed</span>;
  return <span className="text-sm text-slate-600">{p.total ? `${p.done}/${p.total} approved` : '—'}</span>;
}

export function DocumentList({ view }: { view: ListView }) {
  const { state, visible, user, access } = useDocumentControl();
  const router = useRouter();
  const cfg = VIEWS[view];
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [department, setDepartment] = useState('');
  const [status, setStatus] = useState<DocStatus | ''>('');
  const [sort, setSort] = useState<Sort>('updated');

  const base = useMemo(() => visible.filter((d) => cfg.filter(d, user)), [visible, cfg, user]);
  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return base
      .filter((d) => !category || d.category === category)
      .filter((d) => !department || d.department === department)
      .filter((d) => !status || d.status === status)
      .filter((d) => !term || [d.title, d.ref, d.description, userName(d.ownerId), d.category, d.department, sourceVersion(d).fileName, ...packetParts(d).map((part) => part.fileName)].some((v) => v.toLowerCase().includes(term)))
      .sort((a, b) => (sort === 'title' ? a.title.localeCompare(b.title) : sort === 'created' ? b.createdAt.localeCompare(a.createdAt) : b.updatedAt.localeCompare(a.updatedAt)));
  }, [base, q, category, department, status, sort]);

  if (!state) return <PageSkeleton />;
  const filtered = q || category || department || status;
  const statuses = [...new Set(base.map((d) => d.status))];

  return (
    <div className="space-y-6">
      <PageHeader
        title={cfg.title}
        description={cfg.description}
        breadcrumb={[{ label: 'Document Management', href: '/document-management/dashboard' }, { label: cfg.title }]}
        actions={
          (access ? access.upload : user.roles.some((r) => r === 'submitter' || r === 'controller')) && (
            <ButtonLink href="/document-management/upload" icon={<FileUp className="h-4 w-4" />}>
              Upload document
            </ButtonLink>
          )
        }
      />

      <Card>
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title, reference, owner, file name…" className={cx(inputClass, 'pl-10')} aria-label="Search documents" />
          </div>
          <select value={category} onChange={(e) => setCategory(e.target.value)} className={compactInput} aria-label="Category">
            <option value="">All categories</option>
            {CATEGORIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <select value={department} onChange={(e) => setDepartment(e.target.value)} className={compactInput} aria-label="Department">
            <option value="">All departments</option>
            {DEPARTMENTS.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          {statuses.length > 1 && (
            <select value={status} onChange={(e) => setStatus(e.target.value as DocStatus | '')} className={compactInput} aria-label="Status">
              <option value="">All statuses</option>
              {statuses.map((s) => (
                <option key={s} value={s}>
                  {STATUS[s].label}
                </option>
              ))}
            </select>
          )}
          <label className="flex items-center gap-2 text-sm text-slate-500">
            <ArrowDownUp className="h-4 w-4" />
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className={compactInput} aria-label="Sort by">
              <option value="updated">Last updated</option>
              <option value="created">Upload date</option>
              <option value="title">Title</option>
            </select>
          </label>
          {filtered && (
            <button
              type="button"
              onClick={() => {
                setQ('');
                setCategory('');
                setDepartment('');
                setStatus('');
              }}
              className="inline-flex items-center gap-1 text-sm font-medium text-slate-500 hover:text-slate-800"
            >
              <X className="h-4 w-4" /> Clear
            </button>
          )}
        </div>

        {rows.length === 0 ? (
          <EmptyState icon={<FileText className="h-6 w-6" />} title={filtered ? 'No documents match these filters' : cfg.empty} description={filtered ? 'Try a different search or clear the filters.' : undefined} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] text-left text-sm">
              <thead className="bg-slate-50/80 text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Document</th>
                  <th className="px-4 py-3">Department</th>
                  <th className="px-4 py-3">Owner</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Current approver</th>
                  <th className="px-4 py-3">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((d) => (
                  <tr key={d.id} onClick={() => router.push(`/document-management/documents/${d.id}`)} className="cursor-pointer hover:bg-slate-50/80">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <FileIcon fileName={sourceVersion(d).fileName} />
                        <div className="min-w-0">
                          <Link href={`/document-management/documents/${d.id}`} onClick={(e) => e.stopPropagation()} className="block truncate font-semibold text-slate-900 hover:text-blue-700">
                            {d.title}
                          </Link>
                          <p className="text-xs text-slate-500">
                            {d.ref} · {d.category}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{d.department}</td>
                    <td className="px-4 py-3">
                      <span className="flex items-center gap-2 text-slate-700">
                        <Avatar userId={d.ownerId} size="sm" />
                        {userName(d.ownerId)}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={d.status} />
                    </td>
                    <td className="max-w-[240px] px-4 py-3">
                      <WhereIsIt d={d} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-500" title={fmtDate(d.updatedAt)}>
                      {timeAgo(d.updatedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
          {rows.length} of {base.length} document{base.length === 1 ? '' : 's'}
        </p>
      </Card>
    </div>
  );
}
