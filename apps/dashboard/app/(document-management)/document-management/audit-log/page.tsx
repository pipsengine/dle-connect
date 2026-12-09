"use client";

import { FileDown, Lock, ScrollText, Search } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Avatar, Button, Card, cx, EmptyState, compactInput, inputClass, PageHeader, PageSkeleton } from '../components/ui';
import { saveBlob } from '../lib/files';
import { ACTION_LABEL, directoryUsers, fmtDateTime, hasRole, userName } from '../lib/meta';
import { useDocumentControl } from '../lib/store';
import type { AuditAction } from '../lib/types';
import { canViewAudit } from '../lib/workflow';

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export default function AuditLogPage() {
  const { state, visible, user } = useDocumentControl();
  const [q, setQ] = useState('');
  const [action, setAction] = useState<AuditAction | ''>('');
  const [actor, setActor] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [showViews, setShowViews] = useState(false);

  const scope = useMemo(() => {
    if (!state) return [];
    if (hasRole(user, 'admin', 'auditor')) return state.audit;
    // Line managers and employees see events for documents already in their scope.
    const ids = new Set(visible.map((d) => d.id));
    return state.audit.filter((e) => (e.docId && ids.has(e.docId)) || e.actorId === user.id);
  }, [state, visible, user]);

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return scope.filter(
      (e) =>
        (showViews || action === 'viewed' || e.action !== 'viewed') &&
        (!action || e.action === action) &&
        (!actor || e.actorId === actor) &&
        (!from || e.at.slice(0, 10) >= from) &&
        (!to || e.at.slice(0, 10) <= to) &&
        (!term || [e.detail, e.docRef ?? '', userName(e.actorId), ACTION_LABEL[e.action]].some((v) => v.toLowerCase().includes(term))),
    );
  }, [scope, q, action, actor, from, to, showViews]);

  if (!state) return <PageSkeleton />;
  const header = <PageHeader title="Audit Log" description="A read-only record of document, workflow and signature events." breadcrumb={[{ label: 'Document Management', href: '/document-management/dashboard' }, { label: 'Audit Log' }]} actions={canViewAudit(user) && (
    <Button
      variant="secondary"
      icon={<FileDown className="h-4 w-4" />}
      onClick={() => {
        const lines = [['Date and time', 'User', 'Action', 'Document', 'Version', 'Detail'], ...rows.map((e) => [fmtDateTime(e.at), userName(e.actorId), ACTION_LABEL[e.action], e.docRef ?? '', e.versionNumber ? `v${e.versionNumber}` : '', e.detail])];
        saveBlob(new Blob([lines.map((l) => l.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv' }), `document-control-audit-${new Date().toISOString().slice(0, 10)}.csv`);
      }}
    >
      Export CSV
    </Button>
  )} />;

  if (!canViewAudit(user))
    return (
      <div className="space-y-6">
        {header}
        <Card>
          <EmptyState icon={<Lock className="h-6 w-6" />} title="Audit records are restricted" description="The audit log shows only the documents you are allowed to see." />
        </Card>
      </div>
    );

  return (
    <div className="space-y-6">
      {header}
      <Card>
        <div className="flex flex-wrap items-end gap-3 border-b border-slate-100 p-4">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search detail, reference or user…" className={cx(inputClass, 'pl-10')} aria-label="Search audit log" />
          </div>
          <select value={action} onChange={(e) => setAction(e.target.value as AuditAction | '')} className={compactInput} aria-label="Action">
            <option value="">All actions</option>
            {(Object.keys(ACTION_LABEL) as AuditAction[]).map((a) => (
              <option key={a} value={a}>
                {ACTION_LABEL[a]}
              </option>
            ))}
          </select>
          <select value={actor} onChange={(e) => setActor(e.target.value)} className={compactInput} aria-label="User">
            <option value="">All users</option>
            {directoryUsers().map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
          <label className="text-xs text-slate-500">
            From
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={cx(compactInput, 'mt-1 block py-2')} />
          </label>
          <label className="text-xs text-slate-500">
            To
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={cx(compactInput, 'mt-1 block py-2')} />
          </label>
          <label className="flex items-center gap-2 pb-2.5 text-sm text-slate-600">
            <input type="checkbox" checked={showViews} onChange={(e) => setShowViews(e.target.checked)} className="h-4 w-4 accent-blue-600" />
            Include views
          </label>
        </div>
        {rows.length === 0 ? (
          <EmptyState icon={<ScrollText className="h-6 w-6" />} title="No matching entries" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead className="bg-slate-50/80 text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Date and time</th>
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Document</th>
                  <th className="px-4 py-3">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.slice(0, 500).map((e) => (
                  <tr key={e.id} className="align-top">
                    <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-600">{fmtDateTime(e.at)}</td>
                    <td className="px-4 py-3">
                      <span className="flex items-center gap-2 whitespace-nowrap text-slate-800">
                        <Avatar userId={e.actorId} size="sm" /> {userName(e.actorId)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-medium text-slate-900">{ACTION_LABEL[e.action]}</td>
                    <td className="whitespace-nowrap px-4 py-3">
                      {e.docId && state.documents.some((d) => d.id === e.docId) ? (
                        <Link href={`/document-management/documents/${e.docId}`} className="text-blue-600 hover:underline">
                          {e.docRef}
                        </Link>
                      ) : (
                        <span className="text-slate-500">{e.docRef ?? '—'}</span>
                      )}
                      {e.versionNumber ? <span className="text-slate-400"> · v{e.versionNumber}</span> : null}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{e.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="flex items-center gap-1.5 border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
          <Lock className="h-3.5 w-3.5" /> {rows.length} entr{rows.length === 1 ? 'y' : 'ies'}
          {rows.length > 500 && ' (first 500 shown; export for all)'}. Entries cannot be edited or deleted.
        </p>
      </Card>
    </div>
  );
}
