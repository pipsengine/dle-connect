"use client";

import { FileUp, Loader2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ACCEPT_ATTR, CATEGORIES, checkFileType, DEPARTMENTS, fileSize, isPdfName, MAX_FILE_MB } from '../lib/meta';
import { canConvert, convertToPdf } from '../lib/convert';
import { checkPdf } from '../lib/pdf';
import { routeInputOf, useDocumentControl, type DetailsInput, type RouteInput } from '../lib/store';
import type { DcDocument } from '../lib/types';
import { isPdfDoc, pdfBase, routeProblem, sourceVersion } from '../lib/workflow';
import { FileIcon } from './DocumentList';
import { PlacementEditor } from './Placement';
import { RouteEditor, emptyRoute } from './RouteEditor';
import { Button, cx, Modal, SelectField, TextArea, TextField } from './ui';

export type DetailErrors = Partial<Record<keyof DetailsInput, string>>;

export function validateDetails(d: DetailsInput): DetailErrors {
  const e: DetailErrors = {};
  if (!d.title.trim()) e.title = 'Enter a title.';
  else if (d.title.trim().length > 160) e.title = 'Keep the title under 160 characters.';
  if (!d.category) e.category = 'Choose a category.';
  if (!d.department) e.department = 'Choose a department.';
  return e;
}

/** Signing is PDF-only, so non-PDF routes never ask for signatures (or keep signature positions). */
export const routeFor = (route: RouteInput, pdf: boolean): RouteInput => ({
  ...route,
  steps: route.steps.map((s) => {
    const requireSignature = pdf && s.requireSignature;
    return { ...s, requireSignature, placement: requireSignature ? s.placement : undefined, external: s.external ? { name: s.external.name.trim(), email: s.external.email.trim() } : undefined };
  }),
});
export function DetailsFields({ value, onChange, errors }: { value: DetailsInput; onChange: (v: DetailsInput) => void; errors: DetailErrors }) {
  const set = <K extends keyof DetailsInput>(k: K, v: DetailsInput[K]) => onChange({ ...value, [k]: v });
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <TextField label="Title" value={value.title} onChange={(v) => set('title', v)} required error={errors.title} className="sm:col-span-2" />
      <TextArea label="Description" value={value.description} onChange={(v) => set('description', v)} rows={2} placeholder="What the document is and what approval is needed for" className="sm:col-span-2" />
      <SelectField label="Category" value={value.category} onChange={(v) => set('category', v)} options={[{ value: '', label: 'Choose…' }, ...CATEGORIES.map((c) => ({ value: c, label: c }))]} hint={errors.category && <span className="text-red-600">{errors.category}</span>} />
      <SelectField label="Department" value={value.department} onChange={(v) => set('department', v)} options={[{ value: '', label: 'Choose…' }, ...DEPARTMENTS.map((c) => ({ value: c, label: c }))]} hint={errors.department && <span className="text-red-600">{errors.department}</span>} />
    </div>
  );
}

export interface UploadCheck {
  /** Blocks the upload. */
  problem: string | null;
  /** PDF made from a Word / Excel file, used for preview and signing. */
  converted: Blob | null;
  /** Information for the user (conversion limits, files that cannot be signed). */
  note?: string;
}

/**
 * Checks type and size, that a PDF opens and is not password-protected, and converts Word / Excel
 * files to PDF so they can be previewed and signed.
 */
export async function checkUpload(file: File): Promise<UploadCheck> {
  const problem = checkFileType(file);
  if (problem) return { problem, converted: null };
  if (isPdfName(file.name)) return { problem: await checkPdf(file), converted: null };
  if (!canConvert(file.name)) return { problem: null, converted: null, note: 'Older .doc files cannot be previewed or signed here. Save it as .docx or PDF in Word to collect signatures; otherwise it is approved without a signature.' };
  try {
    const c = await convertToPdf(file, file.name);
    return { problem: null, converted: c.pdf, note: `Converted to a ${c.pages}-page PDF for preview and signing. The original file is kept.${c.note ? ` ${c.note}` : ''}` };
  } catch (e) {
    return { problem: null, converted: null, note: `${e instanceof Error ? e.message : 'The file could not be converted.'} It can still be uploaded, but it will be approved without a preview or signature.` };
  }
}

export function FileDrop({ file, onFile, checking, error, note, label = 'Choose a file or drag it here' }: { file: File | null; onFile: (f: File | null) => void; checking?: boolean; error?: string | null; note?: string; label?: string }) {
  const [over, setOver] = useState(false);
  if (file)
    return (
      <div>
        <div className={cx('flex items-center gap-3 rounded-xl border p-3', error ? 'border-red-300 bg-red-50/40' : 'border-slate-200 bg-slate-50/60')}>
          <FileIcon fileName={file.name} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-slate-900">{file.name}</p>
            <p className="text-xs text-slate-500">{fileSize(file.size)}</p>
          </div>
          {checking && (
            <span className="flex items-center gap-1.5 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
              {canConvert(file.name) ? 'Converting to PDF…' : 'Checking…'}
            </span>
          )}
          <button type="button" onClick={() => onFile(null)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/60 hover:text-slate-600" aria-label="Remove file">
            <X className="h-4 w-4" />
          </button>
        </div>
        {error && <p className="mt-1.5 text-sm text-red-600">{error}</p>}
        {!error && note && !checking && <p className="mt-1.5 text-sm text-slate-600">{note}</p>}
      </div>
    );
  return (
    <div>
      <label
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          onFile(e.dataTransfer.files[0] ?? null);
        }}
        className={cx('flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-10 text-center transition', over ? 'border-blue-500 bg-blue-50/60' : 'border-slate-300 bg-slate-50/60 hover:border-blue-400 hover:bg-blue-50/30')}
      >
        <FileUp className="h-8 w-8 text-slate-400" />
        <span className="text-sm font-semibold text-slate-700">{label}</span>
        <span className="text-xs text-slate-500">PDF, Word (DOC/DOCX) or Excel (XLS/XLSX) · up to {MAX_FILE_MB} MB</span>
        <input type="file" accept={ACCEPT_ATTR} className="sr-only" onChange={(e) => onFile(e.target.files?.[0] ?? null)} aria-label="Document file" />
      </label>
      {error && <p className="mt-1.5 text-sm text-red-600">{error}</p>}
    </div>
  );
}

/** Edit a draft's (or returned document's) details and approval route. */
export function EditDocumentDialog({ doc, onClose }: { doc: DcDocument; onClose: () => void }) {
  const { updateDocument, loadFile, toast } = useDocumentControl();
  const pdf = isPdfDoc(doc);
  const [details, setDetails] = useState<DetailsInput>({ title: doc.title, description: doc.description, category: doc.category, department: doc.department });
  const [route, setRoute] = useState<RouteInput>(() => routeInputOf(doc) ?? emptyRoute());
  const [tried, setTried] = useState(false);
  const [blob, setBlob] = useState<Blob | null | undefined>(undefined);
  // Positions are set on the PDF (the file itself, or the PDF converted from a Word / Excel file).
  const baseId = pdfBase(doc)?.id;
  useEffect(() => {
    if (!baseId) return;
    let live = true;
    loadFile(baseId).then((b) => live && setBlob(b ?? null));
    return () => {
      live = false;
    };
  }, [baseId, loadFile]);
  const errors = tried ? validateDetails(details) : {};
  const routeError = tried ? routeProblem(route.steps, doc.ownerId) : null;

  const save = () => {
    setTried(true);
    if (Object.keys(validateDetails(details)).length || routeProblem(route.steps, doc.ownerId)) return;
    updateDocument(doc.id, { ...details, title: details.title.trim(), description: details.description.trim() }, routeFor(route, pdf));
    toast('Document updated.');
    onClose();
  };

  return (
    <Modal
      open
      size="xl"
      onClose={onClose}
      title="Edit document"
      subtitle={`${doc.ref} · ${sourceVersion(doc).fileName}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save}>Save changes</Button>
        </>
      }
    >
      <div className="space-y-6">
        <DetailsFields value={details} onChange={setDetails} errors={errors} />
        <div>
          <h3 className="mb-3 text-sm font-semibold text-slate-800">Approval route</h3>
          <RouteEditor value={route} onChange={setRoute} ownerId={doc.ownerId} pdf={pdf} error={routeError} />
        </div>
        {pdf && (
          <div>
            <h3 className="mb-3 text-sm font-semibold text-slate-800">Signature positions</h3>
            <PlacementEditor blob={blob} route={route} onChange={setRoute} />
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Upload a revised file as a new version (draft or returned for changes). */
export function RevisionDialog({ doc, onClose }: { doc: DcDocument; onClose: () => void }) {
  const { uploadRevision, toast } = useDocumentControl();
  const [file, setFile] = useState<File | null>(null);
  const [check, setCheck] = useState<UploadCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const problem = check?.problem ?? null;

  const pick = async (f: File | null) => {
    setFile(f);
    setCheck(null);
    if (!f) return;
    setChecking(true);
    setCheck(await checkUpload(f));
    setChecking(false);
  };

  const save = async () => {
    if (!file || problem || checking) return;
    setBusy(true);
    try {
      await uploadRevision(doc.id, file, note, check?.converted);
      toast(`Revision uploaded as v${doc.versions.length + 1}.`);
      onClose();
    } catch {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title="Upload revision"
      subtitle={`${doc.ref} · current source v${sourceVersion(doc).number}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={busy} disabled={!file || !!problem || checking}>
            Upload revision
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FileDrop file={file} onFile={(f) => void pick(f)} checking={checking} error={problem} note={check?.note} label="Choose the revised file" />
        <TextArea label="What changed" value={note} onChange={setNote} rows={2} placeholder="e.g. Added the timesheet summary and corrected total hours" />
        <p className="text-xs text-slate-500">Earlier versions are kept in the version history.</p>
      </div>
    </Modal>
  );
}
