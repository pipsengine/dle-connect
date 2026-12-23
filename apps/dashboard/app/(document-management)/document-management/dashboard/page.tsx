"use client";

import { CheckCircle2, Clock, FileStack, FileUp, Hourglass, PenLine, ThumbsUp, XCircle } from 'lucide-react';
import Link from 'next/link';
import { FileIcon, WhereIsIt } from '../components/DocumentList';
import { ButtonLink, Card, PageHeader, PageSkeleton, StatTile, StatusBadge } from '../components/ui';
import { ACTION_LABEL, givenName, hasRole, STATUS, timeAgo, userName } from '../lib/meta';
import { useDocumentControl } from '../lib/store';
import type { DcDocument, DocStatus } from '../lib/types';
import { canSign, canUpload, managesDepartment, pendingStepFor, sourceVersion } from '../lib/workflow';

function DocRow({ d, note }: { d: DcDocument; note?: string }) {
  return (
    <li>
      <Link href={`/document-management/documents/${d.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-slate-50">
        <FileIcon fileName={sourceVersion(d).fileName} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-slate-900">{d.title}</p>
          <p className="truncate text-xs text-slate-500">
            {d.ref} · {note ?? `from ${userName(d.ownerId)}`} · {timeAgo(d.updatedAt)}
          </p>
        </div>
        <StatusBadge status={d.status} />
      </Link>
    </li>
  );
}

export default function DashboardPage() {
  const { state, visible, user, access } = useDocumentControl();
  if (!state) return <PageSkeleton />;

  const pendingMine = visible.filter((d) => pendingStepFor(d, user.id));
  const awaitingOthers = visible.filter((d) => d.status === 'in_review' && (d.ownerId.trim().toLowerCase() === user.id.trim().toLowerCase() || hasRole(user, 'admin', 'auditor') || managesDepartment(user, d.department)));
  const returned = visible.filter((d) => d.ownerId === user.id && (d.status === 'changes_requested' || d.status === 'draft'));
  const count = (...s: DocStatus[]) => visible.filter((d) => s.includes(d.status)).length;
  const visibleIds = new Set(visible.map((d) => d.id));
  const activity = state.audit.filter((e) => e.docId && visibleIds.has(e.docId) && e.action !== 'viewed').slice(0, 8);
  const byStatus = (Object.keys(STATUS) as DocStatus[]).map((s) => ({ s, n: count(s) })).filter((x) => x.n);
  const max = Math.max(1, ...byStatus.map((x) => x.n));
  const hasSignature = !!state.signatures[user.id];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Document Management"
        description={`Welcome, ${givenName(user.name)}. Documents and approvals within your scope.`}
        actions={
          (access ? access.upload : canUpload(user)) && (
            <ButtonLink href="/document-management/upload" icon={<FileUp className="h-4 w-4" />}>
              Upload document
            </ButtonLink>
          )
        }
      />

      {(access ? access.signatures || access.approve : canSign(user)) && !hasSignature && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900">
          <p className="flex items-center gap-2">
            <PenLine className="h-4 w-4 text-blue-600" /> Register your signature so you can sign documents in one step.
          </p>
          <ButtonLink href="/document-management/signatures" variant="secondary">
            Set up signature
          </ButtonLink>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 2xl:grid-cols-6">
        <StatTile label="Total Documents" value={visible.length} icon={<FileStack className="h-5 w-5" />} href="/document-management/documents" />
        <StatTile label="Pending My Approval" value={pendingMine.length} icon={<Clock className="h-5 w-5" />} tone="bg-amber-50 text-amber-600" href="/document-management/pending-my-approval" />
        <StatTile label="Awaiting Others" value={awaitingOthers.length} icon={<Hourglass className="h-5 w-5" />} tone="bg-violet-50 text-violet-600" href="/document-management/awaiting-approval" />
        <StatTile label="Approved" value={count('approved', 'completed')} icon={<ThumbsUp className="h-5 w-5" />} tone="bg-sky-50 text-sky-600" href="/document-management/completed" />
        <StatTile label="Rejected" value={count('rejected')} icon={<XCircle className="h-5 w-5" />} tone="bg-red-50 text-red-600" href="/document-management/rejected" />
        <StatTile label="Completed" value={count('completed')} icon={<CheckCircle2 className="h-5 w-5" />} tone="bg-emerald-50 text-emerald-600" href="/document-management/completed" />
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-6">
          <Card>
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <h2 className="font-semibold text-slate-900">Waiting for your approval</h2>
              <Link href="/document-management/pending-my-approval" className="text-sm font-medium text-blue-600 hover:text-blue-700">
                View all
              </Link>
            </div>
            {pendingMine.length ? (
              <ul className="divide-y divide-slate-100">
                {pendingMine.slice(0, 6).map((d) => (
                  <DocRow key={d.id} d={d} />
                ))}
              </ul>
            ) : (
              <p className="px-5 py-8 text-center text-sm text-slate-500">Nothing is waiting for you.</p>
            )}
          </Card>

          {(awaitingOthers.length > 0 || returned.length > 0) && (
            <Card>
              <div className="border-b border-slate-100 px-5 py-4">
                <h2 className="font-semibold text-slate-900">Your submissions</h2>
              </div>
              <ul className="divide-y divide-slate-100">
                {returned.map((d) => (
                  <DocRow key={d.id} d={d} note={d.status === 'draft' ? 'draft, not submitted' : 'returned to you for changes'} />
                ))}
                {awaitingOthers.map((d) => (
                  <li key={d.id}>
                    <Link href={`/document-management/documents/${d.id}`} className="flex flex-wrap items-center gap-3 px-5 py-3 hover:bg-slate-50">
                      <FileIcon fileName={sourceVersion(d).fileName} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-slate-900">{d.title}</p>
                        <p className="text-xs text-slate-500">{d.ref}</p>
                      </div>
                      <div className="w-56">
                        <WhereIsIt d={d} />
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>

        <div className="space-y-6">
          <Card className="p-5">
            <h2 className="mb-4 font-semibold text-slate-900">Documents by status</h2>
            <ul className="space-y-3">
              {byStatus.map(({ s, n }) => (
                <li key={s}>
                  <div className="mb-1 flex justify-between text-sm">
                    <span className="text-slate-600">{STATUS[s].label}</span>
                    <span className="font-semibold tabular-nums text-slate-900">{n}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                    <div className={`h-full rounded-full ${STATUS[s].dot}`} style={{ width: `${(n / max) * 100}%` }} />
                  </div>
                </li>
              ))}
              {!byStatus.length && <li className="text-sm text-slate-500">No documents in your scope.</li>}
            </ul>
          </Card>

          <Card className="p-5">
            <h2 className="mb-4 font-semibold text-slate-900">Recent activity</h2>
            <ol className="space-y-3">
              {activity.map((e) => {
                const d = visible.find((x) => x.id === e.docId);
                return (
                  <li key={e.id} className="text-sm">
                    <p className="text-slate-700">
                      <span className="font-medium text-slate-900">{userName(e.actorId)}</span> · {ACTION_LABEL[e.action].toLowerCase()}
                    </p>
                    <Link href={`/document-management/documents/${e.docId}`} className="block truncate text-xs text-blue-600 hover:underline">
                      {d?.title ?? e.docRef}
                    </Link>
                    <p className="text-xs text-slate-400">{timeAgo(e.at)}</p>
                  </li>
                );
              })}
              {!activity.length && <li className="text-sm text-slate-500">No activity yet.</li>}
            </ol>
          </Card>
        </div>
      </div>
    </div>
  );
}
