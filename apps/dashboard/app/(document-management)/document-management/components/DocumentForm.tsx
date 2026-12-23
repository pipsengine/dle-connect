"use client";

import { ChevronDown, ChevronUp, FileUp, Loader2, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ACCEPT_ATTR, CATEGORIES, checkFileType, DEPARTMENTS, fileSize, isPdfName, MAX_FILE_MB } from '../lib/meta';
import { canConvert, convertToPdf } from '../lib/convert';
import { checkPdf, mergePdfs, rotatePdf } from '../lib/pdf';
import { routeInputOf, useDocumentControl, type DetailsInput, type PacketUpload, type RouteInput } from '../lib/store';
import type { DcDocument } from '../lib/types';
import { isPdfDoc, pdfBase, routeProblem, sourceVersion } from '../lib/workflow';
import { FileIcon } from './DocumentList';
import { PlacementEditor } from './Placement';
import { PdfViewer } from './PdfViewer';
import { RouteEditor, emptyRoute } from './RouteEditor';
import { Button, cx, inputClass, Modal, SelectField, TextArea, TextField } from './ui';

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
function DepartmentSearch({ value, onChange, error }: { value: string; onChange: (department: string) => void; error?: string }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const term = query.trim().toLowerCase();
  const matches = DEPARTMENTS.filter((department) => !term || department.toLowerCase().includes(term));
  const shown = open || !value ? query : value;

  return (
    <div className="relative" onBlur={() => setOpen(false)}>
      <label className="mb-1.5 block text-sm font-medium text-slate-700" htmlFor="document-department">
        Department <span className="text-red-600">*</span>
      </label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          id="document-department"
          value={shown}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
            if (!event.target.value.trim()) onChange('');
          }}
          onFocus={() => {
            setQuery('');
            setOpen(true);
          }}
          placeholder="Search department"
          aria-label="Search department"
          aria-expanded={open}
          aria-autocomplete="list"
          className={cx(inputClass, 'pl-9', error && 'border-red-400 focus:border-red-500 focus:ring-red-50')}
        />
      </div>
      {open && (
        <ul className="absolute z-30 mt-1 max-h-64 w-full overflow-auto rounded-xl border border-slate-200 bg-white py-1 shadow-lg" role="listbox">
          {matches.map((department) => (
            <li key={department}>
              <button
                type="button"
                role="option"
                aria-selected={department === value}
                className="w-full px-3 py-2 text-left text-sm text-slate-800 hover:bg-blue-50"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  onChange(department);
                  setQuery('');
                  setOpen(false);
                }}
              >
                {department}
              </button>
            </li>
          ))}
          {matches.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">No department matches “{query.trim()}”.</li>}
        </ul>
      )}
      {error && <p className="mt-1.5 text-sm text-red-600">{error}</p>}
    </div>
  );
}

export function DetailsFields({ value, onChange, errors }: { value: DetailsInput; onChange: (v: DetailsInput) => void; errors: DetailErrors }) {
  const set = <K extends keyof DetailsInput>(k: K, v: DetailsInput[K]) => onChange({ ...value, [k]: v });
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <TextField label="Title" value={value.title} onChange={(v) => set('title', v)} required error={errors.title} className="sm:col-span-2" />
      <TextArea label="Description" value={value.description} onChange={(v) => set('description', v)} rows={2} placeholder="What the document is and what approval is needed for" className="sm:col-span-2" />
      <SelectField label="Category" value={value.category} onChange={(v) => set('category', v)} options={[{ value: '', label: 'Choose…' }, ...CATEGORIES.map((c) => ({ value: c, label: c }))]} hint={errors.category && <span className="text-red-600">{errors.category}</span>} />
      <DepartmentSearch value={value.department} onChange={(department) => set('department', department)} error={errors.department} />
    </div>
  );
}

const MAX_PACKET_FILES = 15;

export interface PacketItem {
  key: string;
  file: File;
  phase: 'checking' | 'done';
  problem: string | null;
  pdf: Blob | null;
  pages?: number;
  note?: string;
}

async function prepareFile(file: File): Promise<Pick<PacketItem, 'problem' | 'pdf' | 'pages' | 'note'>> {
  const problem = checkFileType(file);
  if (problem) return { problem, pdf: null };
  if (isPdfName(file.name)) {
    const issue = await checkPdf(file);
    if (issue) return { problem: issue, pdf: null };
    const { PDFDocument } = await import('pdf-lib');
    const pages = (await PDFDocument.load(await file.arrayBuffer())).getPageCount();
    return { problem: null, pdf: file, pages };
  }
  if (!canConvert(file.name)) return { problem: null, pdf: null, note: 'Older .doc files cannot be previewed or signed here. Save it as .docx or PDF in Word to collect signatures; otherwise it is approved without a signature.' };
  try {
    const converted = await convertToPdf(file, file.name);
    return { problem: null, pdf: converted.pdf, pages: converted.pages, note: `Converted to a ${converted.pages}-page PDF for preview and signing. The original file is kept.${converted.note ? ` ${converted.note}` : ''}` };
  } catch (e) {
    return { problem: null, pdf: null, note: `${e instanceof Error ? e.message : 'The file could not be converted.'} It can still be uploaded, but it will be approved without a preview or signature.` };
  }
}

export interface PacketController {
  items: PacketItem[];
  busy: boolean;
  problem: string | null;
  notice: string | null;
  /** The PDF that is previewed and signed. Null when the only file cannot be a PDF. */
  signPdf: Blob | null;
  pages: number | null;
  orderKey: string;
  addFiles: (files: File[]) => void;
  remove: (key: string) => void;
  move: (key: string, direction: -1 | 1) => void;
  /** Turns the PDF that will be previewed, signed, and stored. */
  rotateSignPdf: (page: number, delta: 90 | -90, allPages: boolean) => Promise<void>;
  toUpload: (title: string) => PacketUpload | null;
}

/** Several files, checked and joined into one PDF. One file keeps the single-file rules. */
export function usePacketUpload(): PacketController {
  const [items, setItems] = useState<PacketItem[]>([]);
  const [merged, setMerged] = useState<{ pdf: Blob; pages: number } | null>(null);
  const mergedRef = useRef(merged);
  mergedRef.current = merged;
  const [mergeProblem, setMergeProblem] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const addFiles = (incoming: File[]) => {
    const files = incoming.filter((file) => file);
    if (!files.length) return;
    const room = MAX_PACKET_FILES - itemsRef.current.length;
    const taken = files.slice(0, Math.max(0, room));
    setNotice(files.length > taken.length ? `A combined document can include up to ${MAX_PACKET_FILES} files.` : null);
    if (!taken.length) return;
    const added = taken.map((file, index) => ({ key: `p${Date.now().toString(36)}${index}${Math.random().toString(36).slice(2, 6)}`, file, phase: 'checking' as const, problem: null, pdf: null }));
    const next = [...itemsRef.current, ...added];
    itemsRef.current = next;
    setItems(next);
    for (const item of added) {
      void prepareFile(item.file).then((prepared) => {
        setItems((list) => list.map((row) => (row.key === item.key ? { ...row, phase: 'done', ...prepared } : row)));
      });
    }
  };

  const remove = (key: string) => {
    setNotice(null);
    const next = itemsRef.current.filter((item) => item.key !== key);
    itemsRef.current = next;
    setItems(next);
  };

  const move = (key: string, direction: -1 | 1) => {
    const current = itemsRef.current;
    const index = current.findIndex((item) => item.key === key);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= current.length) return;
    const next = [...current];
    const [row] = next.splice(index, 1);
    next.splice(target, 0, row);
    itemsRef.current = next;
    setItems(next);
  };

  useEffect(() => {
    if (items.some((item) => item.phase === 'checking')) {
      setMerging(false);
      setMerged(null);
      setMergeProblem(null);
      return;
    }
    if (items.length <= 1) {
      setMerging(false);
      setMerged(null);
      setMergeProblem(null);
      return;
    }
    const blocked = items.find((item) => item.problem);
    if (blocked) {
      setMerging(false);
      setMerged(null);
      setMergeProblem(blocked.problem);
      return;
    }
    const missing = items.find((item) => !item.pdf);
    if (missing) {
      setMerging(false);
      setMerged(null);
      setMergeProblem(`${missing.file.name} cannot be included in a combined document. Remove it, or save it as PDF, .docx or Excel.`);
      return;
    }
    let live = true;
    setMerging(true);
    setMergeProblem(null);
    void mergePdfs(items.map((item) => item.pdf!))
      .then((result) => {
        if (!live) return;
        if (result.pdf.size > MAX_FILE_MB * 1024 * 1024) {
          setMerged(null);
          setMergeProblem(`The combined PDF is ${fileSize(result.pdf.size)}. It must be ${MAX_FILE_MB} MB or smaller.`);
        } else setMerged(result);
        setMerging(false);
      })
      .catch((reason) => {
        if (!live) return;
        setMerged(null);
        setMergeProblem(reason instanceof Error ? reason.message : 'The files could not be combined.');
        setMerging(false);
      });
    return () => {
      live = false;
    };
  }, [items]);

  const checking = items.some((item) => item.phase === 'checking');
  const fileProblem = items.find((item) => item.problem)?.problem ?? null;
  const signPdf = items.length === 1 ? (items[0].phase === 'done' ? items[0].pdf : null) : merged?.pdf ?? null;
  const pages = items.length === 1 ? (items[0].pages ?? null) : merged?.pages ?? null;

  const rotateSignPdf = async (page: number, delta: 90 | -90, allPages: boolean) => {
    const current = itemsRef.current.length === 1 ? itemsRef.current[0]?.pdf : mergedRef.current?.pdf;
    if (!current) return;
    const next = await rotatePdf(current, allPages ? 'all' : page, delta);
    if (itemsRef.current.length === 1) {
      setItems((list) => list.map((row, index) => (index === 0 ? { ...row, pdf: next } : row)));
      return;
    }
    setMerged((value) => (value ? { ...value, pdf: next } : value));
  };

  return {
    items,
    busy: checking || merging,
    problem: fileProblem || mergeProblem,
    notice,
    signPdf,
    pages,
    orderKey: items.map((item) => item.key).join('|'),
    addFiles,
    remove,
    move,
    rotateSignPdf,
    toUpload: (title) => {
      if (checking || merging || fileProblem || mergeProblem || !items.length) return null;
      if (items.length > 1 && !merged) return null;
      // A rotated PDF is stored in place of the original PDF. Word and Excel originals stay as uploaded.
      const files = items.map((item) => (items.length === 1 && item.pdf && isPdfName(item.file.name) ? new File([item.pdf], item.file.name, { type: 'application/pdf' }) : item.file));
      return { files, pdfs: items.map((item) => item.pdf), combined: items.length > 1 ? merged!.pdf : null, title };
    },
  };
}

export function PacketPicker({ packet, error, label = 'Choose files or drag them here', preview = false, onRotated }: { packet: PacketController; error?: string | null; label?: string; preview?: boolean; onRotated?: () => void }) {
  const [over, setOver] = useState(false);
  const take = (list: FileList | null) => {
    packet.addFiles(list ? Array.from(list) : []);
  };

  return (
    <div className="space-y-3">
      {packet.items.length > 0 && (
        <div>
          <p className="mb-2 text-xs text-slate-500">Files are combined from top to bottom. Use the arrows to change the order.</p>
          <ul className="space-y-2">
            {packet.items.map((item, index) => {
              const rowError = item.problem;
              return (
                <li key={item.key} className={cx('flex items-center gap-3 rounded-xl border p-3', rowError ? 'border-red-300 bg-red-50/40' : 'border-slate-200 bg-slate-50/60')}>
                  <span className="w-5 shrink-0 text-center text-sm font-semibold text-slate-500">{index + 1}</span>
                  <FileIcon fileName={item.file.name} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-900">{item.file.name}</p>
                    <p className="text-xs text-slate-500">
                      {fileSize(item.file.size)}
                      {item.phase === 'done' && item.pages ? ` · ${item.pages} ${item.pages === 1 ? 'page' : 'pages'}` : ''}
                    </p>
                    {item.phase === 'checking' && (
                      <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />
                        {canConvert(item.file.name) ? 'Converting to PDF…' : 'Checking…'}
                      </p>
                    )}
                    {rowError && <p className="mt-0.5 text-xs text-red-600">{rowError}</p>}
                    {!rowError && item.phase === 'done' && packet.items.length === 1 && item.note && <p className="mt-0.5 text-xs text-slate-600">{item.note}</p>}
                  </div>
                  <div className="flex shrink-0 items-center">
                    <button type="button" onClick={() => packet.move(item.key, -1)} disabled={index === 0} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 disabled:pointer-events-none disabled:opacity-30" aria-label={`Move ${item.file.name} up`}>
                      <ChevronUp className="h-4 w-4" />
                    </button>
                    <button type="button" onClick={() => packet.move(item.key, 1)} disabled={index === packet.items.length - 1} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 disabled:pointer-events-none disabled:opacity-30" aria-label={`Move ${item.file.name} down`}>
                      <ChevronDown className="h-4 w-4" />
                    </button>
                    <button type="button" onClick={() => packet.remove(item.key)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/60 hover:text-slate-600" aria-label={`Remove ${item.file.name}`}>
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <label
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          take(e.dataTransfer.files);
        }}
        className={cx('flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center transition', over ? 'border-blue-500 bg-blue-50/60' : 'border-slate-300 bg-slate-50/60 hover:border-blue-400 hover:bg-blue-50/30')}
      >
        <FileUp className="h-8 w-8 text-slate-400" />
        <span className="text-sm font-semibold text-slate-700">{packet.items.length ? 'Add another file' : label}</span>
        <span className="text-xs text-slate-500">PDF, Word (DOC/DOCX) or Excel (XLS/XLSX) · up to {MAX_PACKET_FILES} files · each up to {MAX_FILE_MB} MB</span>
        <input
          type="file"
          multiple
          accept={ACCEPT_ATTR}
          className="sr-only"
          aria-label="Document files"
          onChange={(e) => {
            take(e.target.files);
            e.target.value = '';
          }}
        />
      </label>
      {packet.busy && packet.items.length > 1 && (
        <p className="flex items-center gap-1.5 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
          {packet.items.some((item) => item.phase === 'checking') ? 'Preparing the files…' : 'Combining the files into one PDF…'}
        </p>
      )}
      {!packet.busy && packet.items.length > 1 && packet.signPdf && packet.pages && (
        <p className="text-sm text-slate-600">
          {packet.items.length} files combined into one {packet.pages}-page PDF ({fileSize(packet.signPdf.size)}). The original files are kept.
        </p>
      )}
      {packet.notice && <p className="text-sm text-amber-700">{packet.notice}</p>}
      {(error || (packet.items.some((item) => item.problem) ? null : packet.problem)) && <p className="text-sm text-red-600">{error || packet.problem}</p>}
      {preview && packet.signPdf && !packet.busy && (
        <div className="space-y-2">
          <p className="text-sm text-slate-500">If a scanned page is sideways or upside down, rotate it before you continue. Turn on All pages when every page needs the same turn.</p>
          <PdfViewer
            blob={packet.signPdf}
            minHeight={420}
            onRotate={async (page, delta, allPages) => {
              await packet.rotateSignPdf(page, delta, allPages);
              onRotated?.();
            }}
          />
        </div>
      )}
    </div>
  );
}

/** Edit a draft's (or returned document's) details and approval route. */
export function EditDocumentDialog({ doc, onClose }: { doc: DcDocument; onClose: () => void }) {
  const { updateDocument, loadFile, rotateDocument, toast } = useDocumentControl();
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
            <PlacementEditor
              blob={blob}
              route={route}
              onChange={setRoute}
              onRotate={async (page, delta, allPages) => {
                const versionId = await rotateDocument(doc.id, page, delta, allPages);
                setBlob((await loadFile(versionId)) ?? null);
                setRoute((current) => ({ ...current, steps: current.steps.map((step) => ({ ...step, placement: undefined })) }));
                toast('The page was rotated and saved. Place the signatures again.');
              }}
            />
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Upload a revised file, or several files combined into one PDF, as a new version. */
export function RevisionDialog({ doc, onClose }: { doc: DcDocument; onClose: () => void }) {
  const { uploadRevision, toast } = useDocumentControl();
  const packet = usePacketUpload();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const upload = packet.toUpload(doc.title);

  const save = async () => {
    if (!upload) return;
    setBusy(true);
    try {
      await uploadRevision(doc.id, upload, note);
      toast(upload.files.length > 1 ? `${upload.files.length} files combined into the revised document.` : `Revision uploaded as v${doc.versions.length + 1}.`);
      onClose();
    } catch {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      size="xl"
      onClose={onClose}
      title="Upload revision"
      subtitle={`${doc.ref} · current source v${sourceVersion(doc).number}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={busy} disabled={!upload}>
            Upload revision
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <PacketPicker packet={packet} label="Choose the revised files" preview />
        <TextArea label="What changed" value={note} onChange={setNote} rows={2} placeholder="e.g. Added the timesheet summary and corrected total hours" />
        <p className="text-xs text-slate-500">Earlier versions are kept. Several files are combined into one PDF, and each original file stays on the record.</p>
      </div>
    </Modal>
  );
}
