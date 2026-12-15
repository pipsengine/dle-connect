"use client";

import { ChevronLeft, ChevronRight, Loader2, Maximize2, Minimize2, ZoomIn, ZoomOut } from 'lucide-react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { loadPdfjs } from '../lib/pdf';
import { cx } from './ui';

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/**
 * In-browser PDF viewer (pdf.js): page navigation, zoom and full screen. `overlay` draws on top of the
 * current page, at the page's displayed size (used to place signatures).
 */
export function PdfViewer({
  blob,
  page: controlledPage,
  onPageChange,
  onPages,
  onRendered,
  overlay,
  fitHeight,
  className,
  minHeight = 520,
  problem,
}: {
  blob: Blob | null | undefined;
  page?: number;
  onPageChange?: (page: number) => void;
  onPages?: (count: number) => void;
  /** Called with the displayed page size after each render. */
  onRendered?: (size: { width: number; height: number }) => void;
  overlay?: (size: { width: number; height: number }) => ReactNode;
  /** When set, pages are scaled to fit this height too (whole page visible). */
  fitHeight?: number;
  className?: string;
  minHeight?: number;
  /** Shown when the file request failed. `blob === undefined` means the request is still running. */
  problem?: string;
}) {
  const [pdf, setPdf] = useState<{ doc: PDFDocumentProxy; blob: Blob } | null>(null);
  const [failed, setFailed] = useState<{ blob: Blob; message: string } | null>(null);
  const [ownPage, setOwnPage] = useState(1);
  const page = controlledPage ?? ownPage;
  const setPage = (p: number) => (onPageChange ? onPageChange(p) : setOwnPage(p));
  const [zoom, setZoom] = useState(1);
  const [full, setFull] = useState(false);
  const [width, setWidth] = useState(0);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [rendering, setRendering] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const onPagesRef = useRef(onPages);
  const onRenderedRef = useRef(onRendered);
  useEffect(() => {
    onPagesRef.current = onPages;
    onRenderedRef.current = onRendered;
  });

  // Load the document.
  useEffect(() => {
    if (!blob) return;
    let cancelled = false;
    let destroy: (() => void) | undefined;
    (async () => {
      try {
        const pdfjs = await loadPdfjs();
        const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
        destroy = () => void task.destroy();
        const doc = await task.promise;
        if (cancelled) return;
        setPdf({ doc, blob });
        onPagesRef.current?.(doc.numPages);
      } catch (e) {
        if (!cancelled) setFailed({ blob, message: e instanceof Error && e.name === 'PasswordException' ? 'This PDF is password-protected and cannot be previewed.' : 'This PDF could not be displayed. It may be damaged.' });
      }
    })();
    return () => {
      cancelled = true;
      destroy?.();
    };
  }, [blob]);

  // Track the available width.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const sync = () => setFull(document.fullscreenElement === frame.current);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  const doc = pdf && pdf.blob === blob ? pdf.doc : null;
  const pages = doc?.numPages ?? 0;
  const current = Math.min(Math.max(1, page), Math.max(1, pages));

  // Render the current page at the fitted width × zoom.
  useEffect(() => {
    if (!doc || !width || !canvas.current) return;
    let cancelled = false;
    let task: RenderTask | null = null;
    (async () => {
      setRendering(true);
      const p = await doc.getPage(current);
      if (cancelled) return;
      const base = p.getViewport({ scale: 1 });
      const fit = Math.min(Math.min(width - 32, 1100) / base.width, fitHeight ? fitHeight / base.height : Infinity);
      const viewport = p.getViewport({ scale: fit * zoom });
      const dpr = window.devicePixelRatio || 1;
      const c = canvas.current!;
      c.width = Math.floor(viewport.width * dpr);
      c.height = Math.floor(viewport.height * dpr);
      c.style.width = `${Math.floor(viewport.width)}px`;
      c.style.height = `${Math.floor(viewport.height)}px`;
      task = p.render({ canvas: c, canvasContext: c.getContext('2d')!, viewport, transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0] });
      try {
        await task.promise;
        if (!cancelled) {
          const shown = { width: Math.floor(viewport.width), height: Math.floor(viewport.height) };
          setSize(shown);
          onRenderedRef.current?.(shown);
        }
      } catch {
        /* cancelled by a newer render */
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, current, zoom, width, fitHeight]);

  const error = failed && failed.blob === blob ? failed.message : null;
  const loading = !!blob && !doc && !error;
  const zi = ZOOMS.indexOf(zoom);

  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void frame.current?.requestFullscreen?.();
  };

  const tool = 'rounded-lg p-1.5 text-slate-600 hover:bg-slate-200/70 disabled:opacity-40 disabled:hover:bg-transparent';

  return (
    <div ref={frame} className={cx('flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-slate-100', full && 'rounded-none', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2">
        <div className="flex items-center gap-1">
          <button type="button" className={tool} onClick={() => setPage(current - 1)} disabled={current <= 1} aria-label="Previous page">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="min-w-[92px] text-center text-sm tabular-nums text-slate-600">{pages ? `Page ${current} of ${pages}` : '—'}</span>
          <button type="button" className={tool} onClick={() => setPage(current + 1)} disabled={current >= pages} aria-label="Next page">
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" className={tool} onClick={() => setZoom(ZOOMS[zi - 1])} disabled={zi <= 0} aria-label="Zoom out">
            <ZoomOut className="h-4 w-4" />
          </button>
          <button type="button" onClick={() => setZoom(1)} className="min-w-[52px] rounded-lg px-1.5 py-1 text-sm tabular-nums text-slate-600 hover:bg-slate-200/70" title="Fit to width">
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" className={tool} onClick={() => setZoom(ZOOMS[zi + 1])} disabled={zi >= ZOOMS.length - 1} aria-label="Zoom in">
            <ZoomIn className="h-4 w-4" />
          </button>
          <span className="mx-1 h-5 w-px bg-slate-200" />
          <button type="button" className={tool} onClick={toggleFull} aria-label={full ? 'Exit full screen' : 'Full screen'}>
            {full ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
        </div>
      </div>
      <div ref={scroller} className="relative flex-1 overflow-auto p-4" style={{ minHeight: full ? undefined : minHeight }}>
        {(loading || error || !blob) && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-slate-500">
            {error ? error : problem ? problem : blob === undefined || loading ? (
              <>
                <Loader2 className="h-6 w-6 animate-spin text-slate-400" /> Loading document…
              </>
            ) : (
              'No file to display.'
            )}
          </div>
        )}
        <div className={cx('relative mx-auto w-fit bg-white shadow-[0_2px_12px_rgba(15,23,42,0.15)]', (!doc || error) && 'invisible')}>
          <canvas ref={canvas} className="block" aria-label={`Page ${current}`} />
          {size && overlay && !rendering && <div className="absolute inset-0">{overlay(size)}</div>}
        </div>
      </div>
    </div>
  );
}
