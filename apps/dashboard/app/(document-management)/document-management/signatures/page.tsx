"use client";

import { Download, ImageUp, Lock, PenLine, ShieldCheck, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { SignaturePad, type SignaturePadHandle } from '../components/SignaturePad';
import { TypedSignature, type TypedSignatureHandle } from '../components/TypedSignature';
import { Badge, Button, Card, ConfirmDialog, EmptyState, PageHeader, PageSkeleton, Segmented } from '../components/ui';
import { saveBlob } from '../lib/files';
import { fmtDateTime } from '../lib/meta';
import { NoSignatureFound, prepareSignatureImage } from '../lib/signatureImage';
import { useDocumentControl } from '../lib/store';
import { canSign } from '../lib/workflow';

const MAX_SIGNATURE_MB = 10;
const SIGNATURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export default function SignaturesPage() {
  const { state, user, saveSignature, removeSignature, toast } = useDocumentControl();
  const [method, setMethod] = useState<'draw' | 'upload' | 'type'>('type');
  const [hasInk, setHasInk] = useState(false);
  const [hasText, setHasText] = useState(true);
  const typed = useRef<TypedSignatureHandle>(null);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState('');
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [cleanBackground, setCleanBackground] = useState(true);
  const [removed, setRemoved] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const pad = useRef<SignaturePadHandle>(null);

  if (!state) return <PageSkeleton />;
  const sig = state.signatures[user.id];
  const showEditor = !sig || editing;

  const header = <PageHeader title="Signature Management" description="Register the signature you apply when approving documents." breadcrumb={[{ label: 'Document Management', href: '/document-management/dashboard' }, { label: 'Signature Management' }]} />;

  if (!canSign(user))
    return (
      <div className="space-y-6">
        {header}
        <Card>
          <EmptyState icon={<Lock className="h-6 w-6" />} title="Signature profiles are for approvers" description={`${user.name} does not hold the Approver / Signatory role, so no signature can be registered for this account.`} />
        </Card>
      </div>
    );

  const prepare = async (file: File, clean: boolean) => {
    setUploadError('');
    setUploaded(null);
    setProcessing(true);
    // Let the "Removing background…" state paint before the (synchronous) pixel work starts.
    await new Promise((r) => setTimeout(r, 30));
    try {
      const result = await prepareSignatureImage(file, clean);
      setUploaded(result.dataUrl);
      setRemoved(result.removed);
    } catch (e) {
      setUploadError(e instanceof NoSignatureFound ? 'No signature could be found in this image. Make sure the signature is clear, dark and fills most of the photo.' : 'The image could not be read.');
    } finally {
      setProcessing(false);
    }
  };

  const onFile = async (file: File | undefined) => {
    setUploadError('');
    setUploaded(null);
    setSourceFile(null);
    if (!file) return;
    if (!SIGNATURE_TYPES.includes(file.type)) return setUploadError('Upload a PNG, JPEG or WebP image — a photo or scan of your signature works.');
    if (file.size > MAX_SIGNATURE_MB * 1024 * 1024) return setUploadError(`The image must be ${MAX_SIGNATURE_MB} MB or smaller.`);
    setSourceFile(file);
    await prepare(file, cleanBackground);
  };

  /** Saves the signature as a transparent PNG, e.g. for use in emails or other documents. */
  const downloadSignature = async (dataUrl: string) => {
    try {
      const blob = await (await fetch(dataUrl)).blob();
      saveBlob(blob, `${user.name.replace(/[^\w-]+/g, '_')}_signature.png`);
      toast('Signature downloaded as a transparent PNG.');
    } catch {
      toast('The signature could not be downloaded.', 'error');
    }
  };

  const save = async () => {
    const dataUrl = method === 'draw' ? pad.current?.toDataUrl() : method === 'type' ? await typed.current?.toDataUrl() : uploaded;
    if (!dataUrl) return toast({ draw: 'Draw your signature first.', type: 'Type your name first.', upload: 'Choose a signature image first.' }[method], 'error');
    try {
      await saveSignature(dataUrl, method);
    } catch {
      return;
    }
    toast(sig ? 'Signature replaced.' : 'Signature registered.');
    setEditing(false);
    setUploaded(null);
    setSourceFile(null);
    setHasInk(false);
  };

  return (
    <div className="space-y-6">
      {header}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="p-5 sm:p-6">
          {sig && !editing ? (
            <div>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-semibold text-slate-900">Your registered signature</h2>
                  <p className="mt-0.5 text-sm text-slate-500">
                    {{ draw: 'Drawn on screen', upload: 'Uploaded image', type: 'Typed' }[sig.method]} · updated {fmtDateTime(sig.updatedAt)}
                  </p>
                </div>
                <Badge className="bg-emerald-50 text-emerald-700">
                  <ShieldCheck className="h-3.5 w-3.5" /> Active
                </Badge>
              </div>
              <div className="mt-5 flex min-h-44 items-center justify-center rounded-xl border border-slate-200 bg-[repeating-conic-gradient(#f8fafc_0_25%,#fff_0_50%)] bg-[length:20px_20px] p-6">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={sig.dataUrl} alt={`Signature of ${user.name}`} className="max-h-36 max-w-full object-contain" />
              </div>
              <div className="mt-5 flex flex-wrap gap-2">
                <Button icon={<PenLine className="h-4 w-4" />} onClick={() => setEditing(true)}>
                  Replace or redraw
                </Button>
                <Button variant="secondary" icon={<Download className="h-4 w-4" />} onClick={() => void downloadSignature(sig.dataUrl)}>
                  Download PNG
                </Button>
                <Button variant="ghost" icon={<Trash2 className="h-4 w-4" />} onClick={() => setConfirmRemove(true)} className="text-red-600 hover:bg-red-50">
                  Remove
                </Button>
              </div>
            </div>
          ) : (
            showEditor && (
              <div className="space-y-5">
                <div>
                  <h2 className="font-semibold text-slate-900">{sig ? 'Replace your signature' : 'Register your signature'}</h2>
                  <p className="mt-0.5 text-sm text-slate-500">Type your name in a handwriting style, draw it on screen, or upload an image of your signature.</p>
                </div>
                <Segmented
                  label="Method"
                  value={method}
                  onChange={setMethod}
                  options={[
                    { value: 'type', label: 'Type signature' },
                    { value: 'draw', label: 'Draw signature' },
                    { value: 'upload', label: 'Upload signature' },
                  ]}
                />
                {method === 'type' ? (
                  <TypedSignature ref={typed} defaultName={user.name} onChange={setHasText} />
                ) : method === 'draw' ? (
                  <SignaturePad ref={pad} onChange={setHasInk} />
                ) : (
                  <div className="space-y-3">
                    <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/60 px-4 py-8 text-center hover:border-blue-400 hover:bg-blue-50/30">
                      <ImageUp className="h-7 w-7 text-slate-400" />
                      <span className="text-sm font-medium text-slate-700">{sourceFile ? `${sourceFile.name} · choose another` : 'Choose a photo or scan of your signature'}</span>
                      <span className="text-xs text-slate-500">Sign on plain white paper and take a photo · PNG, JPEG or WebP · max {MAX_SIGNATURE_MB} MB</span>
                      <input
                        type="file"
                        accept={SIGNATURE_TYPES.join(',')}
                        className="sr-only"
                        onChange={(e) => {
                          void onFile(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                        aria-label="Signature image"
                      />
                    </label>
                    <label className="flex items-start gap-2 text-sm text-slate-700">
                      <input
                        type="checkbox"
                        className="mt-0.5 h-4 w-4 rounded border-slate-300"
                        checked={cleanBackground}
                        disabled={processing}
                        onChange={(e) => {
                          setCleanBackground(e.target.checked);
                          if (sourceFile) void prepare(sourceFile, e.target.checked);
                        }}
                      />
                      <span>
                        Remove background automatically
                        <span className="block text-xs text-slate-500">Removes the paper, shadows and specks so only the ink is kept. Images that already have a transparent background are left as they are.</span>
                      </span>
                    </label>
                    {processing && <p className="text-sm text-slate-500">{cleanBackground ? 'Removing background…' : 'Preparing image…'}</p>}
                    {uploadError && <p className="text-sm text-red-600">{uploadError}</p>}
                    {uploaded && (
                      <div>
                        <p className="mb-1.5 flex flex-wrap items-center gap-2 text-sm font-medium text-slate-700">
                          Preview
                          {removed && <Badge className="bg-emerald-50 text-emerald-700">Background removed</Badge>}
                          {cleanBackground && !removed && <span className="text-xs font-normal text-slate-500">Image already has a transparent background</span>}
                          <button type="button" onClick={() => void downloadSignature(uploaded)} className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline">
                            <Download className="h-3.5 w-3.5" /> Download PNG
                          </button>
                        </p>
                        <div className="flex min-h-36 items-center justify-center rounded-xl border border-slate-200 bg-[repeating-conic-gradient(#f8fafc_0_25%,#fff_0_50%)] bg-[length:20px_20px] p-5">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={uploaded} alt="Uploaded signature preview" className="max-h-32 max-w-full object-contain" />
                        </div>
                      </div>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
                  <Button onClick={() => void save()} disabled={method === 'draw' ? !hasInk : method === 'type' ? !hasText : !uploaded}>
                    {sig ? 'Save new signature' : 'Save signature'}
                  </Button>
                  {sig && (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setEditing(false);
                        setUploaded(null);
                        setSourceFile(null);
                        setHasInk(false);
                      }}
                    >
                      Cancel
                    </Button>
                  )}
                </div>
              </div>
            )
          )}
        </Card>

        <Card className="h-fit space-y-3 p-5 text-sm text-slate-600">
          <h3 className="flex items-center gap-2 font-semibold text-slate-900">
            <ShieldCheck className="h-4 w-4 text-blue-600" /> How your signature is used
          </h3>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Only you can apply your signature, and only when you approve a document assigned to you.</li>
            <li>Each use is recorded in the audit log with the document, version, page and time.</li>
            <li>You confirm every signature before it is applied; the original file is never changed — a separate signed copy is created.</li>
            <li>It goes where the document&apos;s submitter placed your signature box.</li>
            <li>You can also type or draw a one-off signature while signing instead of using this one.</li>
          </ul>
          <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800">Placing a signature image on a PDF is visual electronic signing. It does not by itself prove the PDF was not altered after signing.</p>
        </Card>
      </div>

      <ConfirmDialog
        open={confirmRemove}
        title="Remove your signature?"
        message="You will need to register a signature again, or draw one when signing."
        confirmLabel="Remove"
        danger
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => {
          removeSignature();
          setConfirmRemove(false);
          toast('Signature removed.');
        }}
      />
    </div>
  );
}
