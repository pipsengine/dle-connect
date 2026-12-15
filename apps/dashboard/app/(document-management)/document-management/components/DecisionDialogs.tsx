"use client";

import { Check, ImageUp, Info, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { jobTitleOf, nameWithoutTitle } from '../lib/meta';
import { composeSignatureBlock } from '../lib/pdf';
import { NoSignatureFound, prepareSignatureImage } from '../lib/signatureImage';
import { useDocumentControl, useDocumentControlOptional, type SignatureInput } from '../lib/store';
import type { ApprovalStep, DcDocument, Placement, SignMethod } from '../lib/types';
import { workingVersion } from '../lib/workflow';
import { nextFreeSpot, PlacementBoxes } from './Placement';
import { PdfViewer } from './PdfViewer';
import { SignaturePad, type SignaturePadHandle } from './SignaturePad';
import { TypedSignature, type TypedSignatureHandle } from './TypedSignature';
import { Button, cx, Modal, Segmented, TextArea } from './ui';

export interface Signer {
  name: string;
  designation: string;
  /** Registered signature, if any (staff only). */
  saved?: string | null;
}

const MAX_SIGNATURE_MB = 10;
const SIGNATURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

/**
 * Sign: choose a saved, typed, drawn or uploaded signature and review it at the position the
 * submitter set. Used by staff and by external approvers.
 */
export function SignAndApproveDialog({ doc, step, signer, onApprove, onClose, loadFile: loadFileProp, notify }: { doc: DcDocument; step: ApprovalStep; signer: Signer; onApprove: (comment: string, signature: SignatureInput) => Promise<void>; onClose: () => void; loadFile?: (versionId: string) => Promise<Blob | undefined>; notify?: (message: string, tone?: 'error' | 'info' | 'success') => void }) {
  const portal = useDocumentControlOptional();
  const loadFile = loadFileProp ?? portal?.loadFile;
  const toast = notify ?? portal?.toast ?? ((_message: string, _tone?: 'error' | 'info' | 'success') => undefined);
  const [stage, setStage] = useState<1 | 2>(1);
  const [method, setMethod] = useState<SignMethod>(signer.saved ? 'saved' : 'typed');
  const [signature, setSignature] = useState<string | null>(null);
  const [ready, setReady] = useState(true);
  const pad = useRef<SignaturePadHandle>(null);
  const typed = useRef<TypedSignatureHandle>(null);
  const [blob, setBlob] = useState<Blob | null | undefined>(undefined);
  const [fileProblem, setFileProblem] = useState('');
  const [pages, setPages] = useState(0);
  const [pageSize, setPageSize] = useState<{ width: number; height: number } | null>(null);
  const [block, setBlock] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState('');
  const [processing, setProcessing] = useState(false);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const working = workingVersion(doc);
  // Fixed when the dialog opens, so the stamped date matches the preview.
  const [signedAt] = useState(() => new Date());
  const [fitHeight] = useState(() => Math.max(380, Math.round(window.innerHeight * 0.55)));

  // The submitter's position (kept on the document if a revision has fewer pages).
  const taken = (doc.workflow?.steps ?? []).flatMap((s) => (s.signature ? [s.signature.placement] : []));
  const placement: Placement | null = !pages ? null : step.placement ? { ...step.placement, page: Math.min(step.placement.page, pages) } : nextFreeSpot(taken, pages);

  const loadFileRef = useRef(loadFile);
  loadFileRef.current = loadFile;
  useEffect(() => {
    let live = true;
    setFileProblem('');
    setBlob(undefined);
    const read = loadFileRef.current;
    if (!read) {
      setBlob(null);
      setFileProblem('The document could not be loaded.');
      return;
    }
    read(working.id).then(
      (b) => {
        if (live) setBlob(b ?? null);
      },
      (error) => {
        if (!live) return;
        setBlob(null);
        setFileProblem(error instanceof Error ? error.message : 'The document could not be loaded.');
      },
    );
    return () => {
      live = false;
    };
  }, [working.id]);

  // Drawn at the box's on-page aspect ratio so the preview is exactly what gets stamped.
  const aspect = placement && pageSize ? (placement.w * pageSize.width) / (placement.h * pageSize.height) : null;
  const roundedAspect = aspect ? Math.round(aspect * 20) / 20 : null;
  useEffect(() => {
    if (!signature || !roundedAspect) return;
    let live = true;
    const showName = method !== 'typed';
    composeSignatureBlock(signature, { name: nameWithoutTitle(signer.name), designation: jobTitleOf(signer), signedAt }, roundedAspect, { showName }).then((b) => live && setBlock(b));
    return () => {
      live = false;
    };
  }, [signature, roundedAspect, signer.name, signer.designation, signedAt, method]);

  const onSignatureFile = async (file: File | undefined) => {
    setUploadError('');
    setUploaded(null);
    setReady(false);
    if (!file) return;
    if (!SIGNATURE_TYPES.includes(file.type)) {
      setUploadError('Upload a PNG, JPEG or WebP image.');
      return;
    }
    if (file.size > MAX_SIGNATURE_MB * 1024 * 1024) {
      setUploadError(`The image must be ${MAX_SIGNATURE_MB} MB or smaller.`);
      return;
    }
    setProcessing(true);
    try {
      const result = await prepareSignatureImage(file, true);
      setUploaded(result.dataUrl);
      setReady(true);
    } catch (error) {
      setUploadError(error instanceof NoSignatureFound ? 'No signature could be found in this image. Use a clear, dark signature on a plain background.' : 'The image could not be read.');
    } finally {
      setProcessing(false);
    }
  };

  const next = async () => {
    const img = method === 'saved' ? signer.saved : method === 'drawn' ? pad.current?.toDataUrl() : method === 'upload' ? uploaded : await typed.current?.toDataUrl();
    if (!img) {
      const message = method === 'drawn' ? 'Draw your signature first.' : method === 'upload' ? 'Choose a signature image first.' : 'Type your name first.';
      return toast(message, 'error');
    }
    setSignature(img);
    setBlock(null);
    setStage(2);
  };

  const submit = async () => {
    if (!block || !placement) return;
    setBusy(true);
    try {
      await onApprove(comment, { block, placement, method });
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'The signature could not be applied.', 'error');
      setBusy(false);
    }
  };

  const options: { value: SignMethod; label: string }[] = [...(signer.saved ? [{ value: 'saved' as const, label: 'My saved signature' }] : []), { value: 'typed', label: 'Type' }, { value: 'drawn', label: 'Draw' }, { value: 'upload', label: 'Upload' }];

  return (
    <Modal
      open
      size="xl"
      onClose={() => !busy && onClose()}
      title="Sign"
      subtitle={`${doc.ref} · ${doc.title} · signing v${working.number}`}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button variant="secondary" onClick={() => (stage === 1 ? onClose() : setStage(1))} disabled={busy}>
            {stage === 1 ? 'Cancel' : 'Back'}
          </Button>
          {stage === 1 ? (
            <Button onClick={() => void next()} disabled={!ready}>
              Continue
            </Button>
          ) : (
            <Button icon={<Check className="h-4 w-4" />} onClick={submit} loading={busy} disabled={!block}>
              Sign
            </Button>
          )}
        </div>
      }
    >
      <ol className="mb-5 flex flex-wrap items-center gap-2 text-sm">
        {['Signature', 'Review and confirm'].map((label, i) => (
          <li key={label} className="flex items-center gap-2">
            {i > 0 && <span className="h-px w-6 bg-slate-200" />}
            <span className={cx('flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold', stage > i + 1 ? 'bg-emerald-500 text-white' : stage === i + 1 ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-500')}>{stage > i + 1 ? <Check className="h-3.5 w-3.5" /> : i + 1}</span>
            <span className={cx(stage === i + 1 ? 'font-semibold text-slate-900' : 'text-slate-500')}>{label}</span>
          </li>
        ))}
      </ol>

      {stage === 1 && (
        <div className="space-y-4">
          <Segmented
            label="Signature to apply"
            value={method}
            onChange={(m) => {
              setMethod(m);
              setReady(m === 'upload' ? !!uploaded : m !== 'drawn');
            }}
            options={options}
          />
          {method === 'saved' && signer.saved && (
            <div className="flex min-h-40 items-center justify-center rounded-xl border border-slate-200 bg-[repeating-conic-gradient(#f8fafc_0_25%,#fff_0_50%)] bg-[length:20px_20px] p-6">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={signer.saved} alt="Your saved signature" className="max-h-32 max-w-full object-contain" />
            </div>
          )}
          {method === 'typed' && <TypedSignature ref={typed} defaultName={nameWithoutTitle(signer.name)} onChange={setReady} />}
          {method === 'drawn' && <SignaturePad ref={pad} onChange={setReady} />}
          {method === 'upload' && (
            <div className="space-y-3">
              <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/60 px-4 py-8 text-center hover:border-blue-400 hover:bg-blue-50/30">
                <ImageUp className="h-7 w-7 text-slate-400" />
                <span className="text-sm font-medium text-slate-700">Choose a photo or scan of your signature</span>
                <span className="text-xs text-slate-500">PNG, JPEG or WebP · max {MAX_SIGNATURE_MB} MB</span>
                <input
                  type="file"
                  accept={SIGNATURE_TYPES.join(',')}
                  className="sr-only"
                  onChange={(event) => {
                    void onSignatureFile(event.target.files?.[0]);
                    event.target.value = '';
                  }}
                  aria-label="Signature image"
                />
              </label>
              {processing && <p className="text-sm text-slate-500">Preparing image…</p>}
              {uploadError && <p className="text-sm text-red-600">{uploadError}</p>}
              {uploaded && (
                <div className="flex min-h-36 items-center justify-center rounded-xl border border-slate-200 bg-[repeating-conic-gradient(#f8fafc_0_25%,#fff_0_50%)] bg-[length:20px_20px] p-5">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={uploaded} alt="Uploaded signature preview" className="max-h-32 max-w-full object-contain" />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {stage === 2 && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0 space-y-2">
            <p className="flex items-start gap-2 text-sm text-slate-600">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-500" />
              Your signature goes where the submitter placed it{placement ? ` on page ${placement.page}` : ''}. {method === 'typed' ? 'Your job title and the signing time are printed under it.' : 'Your name, job title and the signing time are printed under it.'}
            </p>
            <PdfViewer
              blob={blob}
              problem={fileProblem}
              page={placement?.page ?? 1}
              onPageChange={() => undefined}
              onPages={setPages}
              onRendered={setPageSize}
              fitHeight={fitHeight}
              minHeight={fitHeight + 40}
              overlay={(size) => placement && <PlacementBoxes size={size} items={[{ key: 0, label: nameWithoutTitle(signer.name), box: placement, color: '#2563eb', active: true, image: block }]} />}
            />
          </div>
          <div className="space-y-4">
            <TextArea label="Comment (optional)" value={comment} onChange={setComment} rows={3} placeholder="Recorded with your approval" />
            <p className="flex gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-500">
              <ShieldCheck className="h-4 w-4 shrink-0 text-slate-400" />A new signed version is created; v{working.number} stays unchanged. This is visual electronic signing; it does not cryptographically seal the PDF.
            </p>
          </div>
        </div>
      )}
    </Modal>
  );
}

export type DecisionKind = 'approve' | 'reject' | 'changes';

/** Approve (no signature), reject or request changes. Rejection and change requests need a reason. */
export function DecisionDialog({ doc, kind, onSubmit, onClose }: { doc: DcDocument; kind: DecisionKind; onSubmit: (comment: string) => Promise<void> | void; onClose: () => void }) {
  const { toast } = useDocumentControl();
  const [comment, setComment] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const cfg = {
    approve: { title: 'Approve document', label: 'Comment (optional)', button: 'Approve', placeholder: 'Recorded with your approval', done: 'Document approved.' },
    reject: { title: 'Reject document', label: 'Reason for rejection', button: 'Reject', placeholder: 'Explain why the document is rejected', done: 'Document rejected. The submitter has been notified.' },
    changes: { title: 'Request changes', label: 'What needs to change', button: 'Return to submitter', placeholder: 'Describe the changes or clarification needed', done: 'Returned to the submitter for changes.' },
  }[kind];
  const needsReason = kind !== 'approve';
  const error = tried && needsReason && !comment.trim() ? 'Enter a reason.' : undefined;

  const submit = async () => {
    setTried(true);
    if (needsReason && !comment.trim()) return;
    setBusy(true);
    try {
      await onSubmit(comment);
      toast(cfg.done);
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Something went wrong.', 'error');
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title={cfg.title}
      subtitle={`${doc.ref} · ${doc.title}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={kind === 'reject' ? 'danger' : 'primary'} onClick={submit} loading={busy}>
            {cfg.button}
          </Button>
        </>
      }
    >
      <TextArea label={cfg.label} value={comment} onChange={setComment} rows={4} placeholder={cfg.placeholder} required={needsReason} error={error} />
      {kind === 'reject' && <p className="mt-3 text-sm text-slate-500">Rejection ends the approval route. The submitter can upload a corrected document as a new submission.</p>}
      {kind === 'changes' && <p className="mt-3 text-sm text-slate-500">The document goes back to the submitter, who can upload a revision and resubmit. The route then starts again from the first approver.</p>}
    </Modal>
  );
}
