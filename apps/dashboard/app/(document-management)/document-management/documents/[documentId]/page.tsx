"use client";

import { AlertTriangle, BellRing, Check, CheckCircle2, Clock, Download, FileDown, FileSearch, FileUp, Lock, Mail, MessageSquareWarning, Pencil, PenLine, Send, Trash2, Undo2, XCircle } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { DecisionDialog, SignAndApproveDialog } from '../../components/DecisionDialogs';
import { EditDocumentDialog, RevisionDialog } from '../../components/DocumentForm';
import { FileIcon } from '../../components/DocumentList';
import { PdfViewer } from '../../components/PdfViewer';
import { Avatar, Badge, Button, Card, ConfirmDialog, cx, EmptyState, PageHeader, PageSkeleton, StatusBadge } from '../../components/ui';
import { saveBlob } from '../../lib/files';
import { ACTION_LABEL, fileSize, fmtDate, fmtDateTime, jobTitleOf, userById, userName, VERSION_KIND, WORKFLOW_TYPES } from '../../lib/meta';
import { useDocumentControl } from '../../lib/store';
import type { ApprovalStep, AuditEvent, DcDocument, DocVersion } from '../../lib/types';
import { manualReminderBlockedUntil } from '@/lib/document-management/reminders';
import { activeStage, canEdit, canRemind, canView, canWithdraw, finalVersion, isPdfDoc, outstandingSteps, packetForPart, packetParts, pdfBase, pdfFor, pendingStepFor, sourceVersion, stages, stepName, workingVersion } from '../../lib/workflow';

type Dialog = 'sign' | 'approve' | 'reject' | 'changes' | 'edit' | 'revision' | 'delete' | 'withdraw' | null;

function StepRow({ step, doc }: { step: ApprovalStep; doc: DcDocument }) {
  const u = userById(step.approverId);
  const waiting = activeStage(doc) === step.stage && step.decision === 'pending';
  const icon =
    step.decision === 'approved' ? (
      <CheckCircle2 className="h-5 w-5 text-emerald-500" />
    ) : step.decision === 'rejected' ? (
      <XCircle className="h-5 w-5 text-red-500" />
    ) : step.decision === 'changes_requested' ? (
      <MessageSquareWarning className="h-5 w-5 text-violet-500" />
    ) : waiting ? (
      <Clock className="h-5 w-5 text-amber-500" />
    ) : (
      <span className="m-0.5 block h-4 w-4 rounded-full border-2 border-slate-300" />
    );
  const state = { approved: 'Approved', rejected: 'Rejected', changes_requested: 'Requested changes', pending: waiting ? 'Waiting for decision' : doc.status === 'in_review' ? 'Not yet reached' : 'Pending' }[step.decision];
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-medium text-slate-900">{stepName(step)}</span>
          <span className="text-xs text-slate-500">{step.external ? step.external.email : jobTitleOf(u)}</span>
          {step.external && (
            <Badge className="bg-cyan-50 text-cyan-700">
              <Mail className="h-3 w-3" /> External
            </Badge>
          )}
          {step.requireSignature && (
            <Badge className={step.signature ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}>
              <PenLine className="h-3 w-3" /> {step.signature ? 'Signed' : 'Signs'}
              {(step.signature?.placement ?? step.placement) && ` · p.${(step.signature?.placement ?? step.placement)!.page}`}
            </Badge>
          )}
        </div>
        <p className={cx('text-sm', waiting ? 'font-medium text-amber-700' : 'text-slate-500')}>
          {state}
          {step.decidedAt && ` · ${fmtDateTime(step.decidedAt)}`}
        </p>
        {waiting && step.external?.invitedAt && (
          <p className="text-xs text-slate-500">
            Link emailed {fmtDateTime(step.external.invitedAt)} · expires {fmtDate(step.external.expiresAt)} ·{' '}
            <Link href="/document-management/email-outbox" className="text-blue-600 hover:underline">
              view email
            </Link>
          </p>
        )}
        {step.comment && <p className="mt-1 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">“{step.comment}”</p>}
      </div>
    </li>
  );
}

function csvCell(v: string | number | undefined) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export default function DocumentPage() {
  const { documentId } = useParams<{ documentId: string }>();
  const router = useRouter();
  const { state, user, access, loadFile, download, logView, logAuditExport, submitDocument, withdrawDocument, deleteDraft, remind, approve, reject, requestChanges, rotateDocument, toast } = useDocumentControl();
  const mayApprove = !access || access.approve;
  const mayReject = !access || access.reject;
  const doc = state?.documents.find((d) => d.id === documentId);
  const allowed = !!doc && canView(doc, user);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [file, setFile] = useState<{ id: string; blob: Blob | null } | null>(null);
  const [fileProblem, setFileProblem] = useState('');
  const logged = useRef('');

  const version: DocVersion | undefined = doc ? doc.versions.find((v) => v.id === chosen) ?? finalVersion(doc) ?? workingVersion(doc) : undefined;

  // Record that the document was opened (once per user per visit).
  useEffect(() => {
    if (!allowed || logged.current === `${documentId}:${user.id}`) return;
    logged.current = `${documentId}:${user.id}`;
    logView(documentId);
  }, [allowed, documentId, user.id, logView]);

  // Word / Excel versions are shown through the PDF converted from them.
  const shown = doc && version ? pdfFor(doc, version) : null;
  const versionId = shown?.id;
  const loadFileRef = useRef(loadFile);
  loadFileRef.current = loadFile;
  useEffect(() => {
    if (!versionId || !allowed) return;
    let live = true;
    setFileProblem('');
    loadFileRef.current(versionId).then(
      (blob) => {
        if (live) setFile({ id: versionId, blob: blob ?? null });
      },
      (error) => {
        if (!live) return;
        setFile({ id: versionId, blob: null });
        setFileProblem(error instanceof Error ? error.message : 'The document could not be loaded.');
      },
    );
    return () => {
      live = false;
    };
  }, [versionId, allowed]);

  const history = useMemo(() => (state?.audit ?? []).filter((e) => e.docId === documentId), [state, documentId]);

  if (!state) return <PageSkeleton />;
  if (!doc || !allowed)
    return (
      <Card>
        <EmptyState
          icon={doc ? <Lock className="h-6 w-6" /> : <FileSearch className="h-6 w-6" />}
          title={doc ? 'You do not have access to this document' : 'Document not found'}
          description={doc ? `${user.name} is not the owner or an approver of this document.` : 'It may have been a draft that was deleted.'}
          action={
            <Button variant="secondary" onClick={() => router.push('/document-management/documents')}>
              Back to documents
            </Button>
          }
        />
      </Card>
    );

  const myStep = pendingStepFor(doc, user.id);
  const pdf = isPdfDoc(doc);
  const final = finalVersion(doc);
  const waiting = outstandingSteps(doc);
  const reminderBlockedUntil = manualReminderBlockedUntil(doc.lastReminderAt);
  const lastDecision = doc.workflow?.steps.find((s) => s.decision === 'rejected' || s.decision === 'changes_requested');
  const blob = file && file.id === shown?.id ? file.blob : undefined;
  const isOwner = doc.ownerId === user.id;

  const exportHistory = () => {
    const rows = [['Date and time', 'User', 'Action', 'Version', 'Detail'], ...[...history].reverse().map((e: AuditEvent) => [fmtDateTime(e.at), userName(e.actorId), ACTION_LABEL[e.action], e.versionNumber ? `v${e.versionNumber}` : '', e.detail])];
    saveBlob(new Blob([rows.map((r) => r.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv' }), `${doc.ref}_history.csv`);
    logAuditExport(doc);
  };

  const submit = () => {
    const problem = submitDocument(doc.id);
    if (problem) {
      toast(problem, 'error');
      setDialog('edit');
    } else toast(doc.status === 'changes_requested' ? 'Resubmitted for approval.' : 'Submitted for approval.');
  };

  const actions = (
    <>
      {myStep && (mayApprove || mayReject) && (
        <>
          {mayReject && (
            <Button variant="secondary" icon={<MessageSquareWarning className="h-4 w-4" />} onClick={() => setDialog('changes')}>
              Request changes
            </Button>
          )}
          {mayReject && (
            <Button variant="secondary" icon={<XCircle className="h-4 w-4" />} onClick={() => setDialog('reject')} className="text-red-600 hover:border-red-300 hover:bg-red-50">
              Reject
            </Button>
          )}
          {mayApprove && (myStep.requireSignature && pdf ? (
            <Button icon={<PenLine className="h-4 w-4" />} onClick={() => setDialog('sign')}>
              Sign
            </Button>
          ) : (
            <Button icon={<Check className="h-4 w-4" />} onClick={() => setDialog('approve')}>
              Approve
            </Button>
          ))}
        </>
      )}
      {canEdit(doc, user) && (
        <>
          {doc.status === 'draft' && (
            <Button variant="ghost" icon={<Trash2 className="h-4 w-4" />} onClick={() => setDialog('delete')} className="text-red-600 hover:bg-red-50">
              Delete draft
            </Button>
          )}
          <Button variant="secondary" icon={<Pencil className="h-4 w-4" />} onClick={() => setDialog('edit')}>
            Edit
          </Button>
          <Button variant="secondary" icon={<FileUp className="h-4 w-4" />} onClick={() => setDialog('revision')}>
            Upload revision
          </Button>
          <Button icon={<Send className="h-4 w-4" />} onClick={submit}>
            {doc.status === 'changes_requested' ? 'Resubmit' : 'Submit for approval'}
          </Button>
        </>
      )}
      {canWithdraw(doc, user) && (
        <Button variant="secondary" icon={<Undo2 className="h-4 w-4" />} onClick={() => setDialog('withdraw')}>
          Withdraw
        </Button>
      )}
      {canRemind(doc, user) && (
        <Button
          variant="secondary"
          icon={<BellRing className="h-4 w-4" />}
          disabled={!!reminderBlockedUntil}
          title={reminderBlockedUntil ? `A reminder was sent recently. You can send another after ${fmtDateTime(reminderBlockedUntil)}.` : undefined}
          onClick={() => {
            void remind(doc.id).then(
              (names) => toast(`Reminder emailed to ${(names.length ? names : waiting.map(stepName)).join(', ')}.`),
              (error) => toast(error instanceof Error ? error.message : 'The reminder could not be sent.', 'error'),
            );
          }}
        >
          Send reminder
        </Button>
      )}
      {final && (
        <Button icon={<Download className="h-4 w-4" />} onClick={() => void download(doc, final)}>
          Download {doc.status === 'completed' ? 'signed PDF' : 'approved file'}
        </Button>
      )}
    </>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={doc.title}
        breadcrumb={[{ label: 'Document Management', href: '/document-management/dashboard' }, { label: 'All Documents', href: '/document-management/documents' }, { label: doc.ref }]}
        actions={actions}
      />
      <div className="-mt-3 flex flex-wrap items-center gap-2 text-sm text-slate-500">
        <StatusBadge status={doc.status} />
        <span>{doc.ref}</span>·<span>{doc.category}</span>·<span>{doc.department}</span>
        {doc.status === 'in_review' && doc.lastReminderAt && (
          <>
            ·<span>Last reminder {fmtDateTime(doc.lastReminderAt)}</span>
          </>
        )}
      </div>

      {myStep && (
        <div className="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <Clock className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
          <p>
            <strong>Your decision is needed.</strong> Review the document below, then {myStep.requireSignature && pdf ? 'approve and sign it' : 'approve it'}, request changes or reject it.
          </p>
        </div>
      )}
      {doc.status === 'changes_requested' && lastDecision && (
        <div className="flex gap-3 rounded-2xl border border-violet-200 bg-violet-50 p-4 text-sm text-violet-900">
          <MessageSquareWarning className="mt-0.5 h-5 w-5 shrink-0 text-violet-500" />
          <div>
            <p>
              <strong>{stepName(lastDecision)}</strong> asked for changes on {fmtDateTime(lastDecision.decidedAt)}:
            </p>
            <p className="mt-1">“{lastDecision.comment}”</p>
            {isOwner && <p className="mt-2 text-violet-700">Upload a revision if needed, then resubmit. Approval starts again from the first approver.</p>}
          </div>
        </div>
      )}
      {doc.status === 'rejected' && lastDecision && (
        <div className="flex gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-900">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-500" />
          <div>
            <p>
              Rejected by <strong>{stepName(lastDecision)}</strong> on {fmtDateTime(lastDecision.decidedAt)}:
            </p>
            <p className="mt-1">“{lastDecision.comment}”</p>
          </div>
        </div>
      )}
      {(doc.status === 'completed' || doc.status === 'approved') && (
        <div className="flex gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" />
          <p>
            {doc.status === 'completed' ? (
              <>
                All approval and signing steps were completed on {fmtDateTime(doc.completedAt)}. The final signed document is <strong>v{final?.number}</strong>.
              </>
            ) : (
              <>Approved on {fmtDateTime(doc.completedAt)}. This file could not be converted to PDF, so it was approved without a signed copy.</>
            )}
          </p>
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-4">
          {doc.versions.length > 1 && (
            <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Version to view">
              {[...doc.versions].reverse().map((v) => (
                <button
                  key={v.id}
                  type="button"
                  role="tab"
                  aria-selected={v.id === version?.id}
                  onClick={() => setChosen(v.id)}
                  className={cx('max-w-xs truncate rounded-xl border px-3 py-1.5 text-sm transition', v.id === version?.id ? 'border-blue-500 bg-blue-50 font-semibold text-blue-700' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300')}
                  title={v.fileName}
                >
                  v{v.number} · {v.kind === 'original' || v.kind === 'revision' ? v.fileName : VERSION_KIND[v.kind]}
                </button>
              ))}
            </div>
          )}
          {version && shown && shown.id !== version.id && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm">
              <FileIcon fileName={version.fileName} />
              <p className="min-w-0 flex-1 text-slate-600">
                Showing <strong className="text-slate-800">{version.fileName}</strong> converted to PDF. Download the original for the exact file.
              </p>
              <Button variant="secondary" icon={<Download className="h-4 w-4" />} onClick={() => void download(doc, version)}>
                Original
              </Button>
            </div>
          )}
          {version && shown ? (
            <PdfViewer
              key={shown.id}
              blob={blob}
              problem={fileProblem}
              minHeight={640}
              onRotate={canEdit(doc, user) && shown.id === pdfBase(doc)?.id ? async (page, delta, allPages) => {
                try {
                  await rotateDocument(doc.id, page, delta, allPages);
                  toast('The page was rotated and saved. Set the signature positions again before you submit.');
                } catch (error) {
                  toast(error instanceof Error ? error.message : 'The page could not be rotated.', 'error');
                }
              } : undefined}
            />
          ) : (
            version && (
              <Card className="p-6">
                <div className="flex flex-wrap items-center gap-4">
                  <FileIcon fileName={version.fileName} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-slate-900">{version.fileName}</p>
                    <p className="text-sm text-slate-500">
                      {fileSize(version.size)}
                      {packetForPart(doc, version) ? ' · This file is included in the combined PDF. Open that PDF to review the packet, or download this original.' : ' · This file could not be converted for preview. Download it to review it.'}
                    </p>
                  </div>
                  {packetForPart(doc, version) && (
                    <Button variant="secondary" onClick={() => setChosen(packetForPart(doc, version)!.id)}>
                      Combined PDF
                    </Button>
                  )}
                  <Button variant="secondary" icon={<Download className="h-4 w-4" />} onClick={() => void download(doc, version)}>
                    Download
                  </Button>
                </div>
              </Card>
            )
          )}
          {blob === null && <p className="text-sm text-red-600">{fileProblem || 'This file is not available in this browser.'}</p>}
        </div>

        <div className="space-y-6">
          <Card className="p-5">
            <h2 className="mb-3 font-semibold text-slate-900">Details</h2>
            {doc.description && <p className="mb-4 text-sm text-slate-600">{doc.description}</p>}
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
              <dt className="text-slate-500">Reference</dt>
              <dd className="font-medium text-slate-900">{doc.ref}</dd>
              <dt className="text-slate-500">Owner</dt>
              <dd className="flex items-center gap-2 text-slate-900">
                <Avatar userId={doc.ownerId} size="sm" /> {userName(doc.ownerId)}
              </dd>
              <dt className="text-slate-500">Uploaded</dt>
              <dd className="text-slate-900">{fmtDateTime(doc.createdAt)}</dd>
              {doc.submittedAt && (
                <>
                  <dt className="text-slate-500">Submitted</dt>
                  <dd className="text-slate-900">{fmtDateTime(doc.submittedAt)}</dd>
                </>
              )}
              {doc.completedAt && (
                <>
                  <dt className="text-slate-500">{doc.status === 'completed' ? 'Completed' : 'Approved'}</dt>
                  <dd className="text-slate-900">{fmtDateTime(doc.completedAt)}</dd>
                </>
              )}
              <dt className="text-slate-500">{sourceVersion(doc).kind === 'combined' ? 'Combined file' : 'Source file'}</dt>
              <dd className="break-words text-slate-900">
                {sourceVersion(doc).fileName} <span className="text-slate-500">(v{sourceVersion(doc).number})</span>
              </dd>
              {packetParts(doc).length > 0 && (
                <>
                  <dt className="text-slate-500">Files included</dt>
                  <dd className="break-words text-slate-900">
                    <ol className="list-decimal space-y-0.5 pl-4">
                      {packetParts(doc).map((part) => (
                        <li key={part.id}>{part.fileName}</li>
                      ))}
                    </ol>
                  </dd>
                </>
              )}
            </dl>
          </Card>

          <Card className="p-5">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="font-semibold text-slate-900">Approval route</h2>
              {doc.workflow && <Badge className="bg-slate-100 text-slate-600">{WORKFLOW_TYPES.find((t) => t.value === doc.workflow!.type)?.label}</Badge>}
            </div>
            {doc.workflow ? (
              <div className="space-y-4">
                {stages(doc.workflow.steps).map((stage) => {
                  const inStage = doc.workflow!.steps.filter((s) => s.stage === stage);
                  return (
                    <div key={stage}>
                      {stages(doc.workflow!.steps).length > 1 && <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Step {stage}</p>}
                      {inStage.length > 1 && <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">All of these approvers, in any order</p>}
                      <ul className="space-y-3">
                        {inStage.map((s) => (
                          <StepRow key={s.id} step={s} doc={doc} />
                        ))}
                      </ul>
                    </div>
                  );
                })}
                {doc.workflow.round > 1 && <p className="text-xs text-slate-500">Approval round {doc.workflow.round}. Earlier rounds are in the history.</p>}
              </div>
            ) : (
              <p className="text-sm text-slate-500">No route set yet.{isOwner && ' Use Edit to choose approvers before submitting.'}</p>
            )}
          </Card>

          <Card className="p-5">
            <h2 className="mb-3 font-semibold text-slate-900">Versions</h2>
            <ul className="divide-y divide-slate-100">
              {[...doc.versions].reverse().map((v) => (
                <li key={v.id} className="flex items-center gap-3 py-2.5">
                  <span className={cx('flex h-8 w-10 shrink-0 items-center justify-center rounded-lg text-xs font-bold', v.kind === 'signed' ? 'bg-emerald-50 text-emerald-700' : v.kind === 'combined' ? 'bg-blue-50 text-blue-700' : 'bg-slate-100 text-slate-600')}>v{v.number}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-900" title={v.fileName}>
                      {VERSION_KIND[v.kind]}
                      {v.kind === 'signed' && v.basedOn ? ` (from v${v.basedOn})` : ''}
                      {v.id === final?.id && <span className="ml-1.5 text-xs font-semibold text-emerald-600">Final</span>}
                    </p>
                    <p className="truncate text-xs text-slate-500">
                      {v.fileName} · {userName(v.createdBy)} · {fmtDate(v.createdAt)} · {fileSize(v.size)}
                    </p>
                    {v.note && <p className="text-xs text-slate-500">{v.note}</p>}
                  </div>
                  <button type="button" onClick={() => void download(doc, v)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800" aria-label={`Download v${v.number}`}>
                    <Download className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          </Card>

          <Card className="p-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="font-semibold text-slate-900">History</h2>
              <button type="button" onClick={exportHistory} className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700">
                <FileDown className="h-3.5 w-3.5" /> Export CSV
              </button>
            </div>
            <ol className="relative max-h-[420px] space-y-3 overflow-y-auto border-l border-slate-200 pl-4">
              {history.map((e) => (
                <li key={e.id} className="relative">
                  <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-slate-300" />
                  <p className="text-sm text-slate-800">
                    <span className="font-medium">{ACTION_LABEL[e.action]}</span>
                    {e.versionNumber ? <span className="text-slate-500"> · v{e.versionNumber}</span> : null}
                  </p>
                  <p className="text-xs text-slate-500">
                    {userName(e.actorId)} · {fmtDateTime(e.at)}
                  </p>
                  {e.action !== 'viewed' && e.detail && <p className="mt-0.5 text-xs text-slate-600">{e.detail}</p>}
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>

      {dialog === 'sign' && myStep && (
        <SignAndApproveDialog
          doc={doc}
          step={myStep}
          signer={{ name: user.name, designation: jobTitleOf(user), saved: state.signatures[user.id]?.dataUrl ?? null }}
          onApprove={async (comment, signature) => {
            await approve(doc.id, comment, signature);
            toast('Approved and signed. Signed copy saved as a new version.');
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {(dialog === 'approve' || dialog === 'reject' || dialog === 'changes') && (
        <DecisionDialog doc={doc} kind={dialog} onSubmit={(comment) => (dialog === 'approve' ? approve(doc.id, comment) : dialog === 'reject' ? reject(doc.id, comment) : requestChanges(doc.id, comment))} onClose={() => setDialog(null)} />
      )}
      {dialog === 'edit' && <EditDocumentDialog doc={doc} onClose={() => setDialog(null)} />}
      {dialog === 'revision' && (
        <RevisionDialog
          doc={doc}
          onClose={() => {
            setDialog(null);
            setChosen(null);
          }}
        />
      )}
      <ConfirmDialog
        open={dialog === 'delete'}
        title="Delete this draft?"
        message="The draft and its files are removed. The audit log keeps a record that it was deleted."
        confirmLabel="Delete draft"
        danger
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          deleteDraft(doc.id);
          toast('Draft deleted.');
          router.push('/document-management/my-uploads');
        }}
      />
      <ConfirmDialog
        open={dialog === 'withdraw'}
        title="Withdraw from approval?"
        message="The document returns to draft and approvers are told it was withdrawn. Any signatures from this round are kept in the version history but will not count when you submit again."
        confirmLabel="Withdraw"
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          withdrawDocument(doc.id);
          setDialog(null);
          toast('Withdrawn and returned to draft.');
        }}
      />
    </div>
  );
}
