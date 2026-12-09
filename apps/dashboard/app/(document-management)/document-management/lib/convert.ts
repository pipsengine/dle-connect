"use client";

import { extOf } from './meta';

/**
 * Converts Word (.docx) and Excel (.xlsx / .xls) files to a PDF in the browser, so they can be previewed
 * and signed like PDFs. The original file is kept unchanged as the source version.
 *
 * Pages are rendered as images: the converted PDF looks like the document but its text is not
 * selectable. When the backend is built, a server-side converter (e.g. LibreOffice) can produce
 * text-based PDFs instead without changing the rest of the module.
 */

export const CONVERTIBLE = ['docx', 'xlsx', 'xls'];
export const canConvert = (fileName: string) => CONVERTIBLE.includes(extOf(fileName));

export interface Conversion {
  pdf: Blob;
  pages: number;
  /** Shown to the user, e.g. when a large spreadsheet was cut short. */
  note?: string;
}

const PX_TO_PT = 0.75; // CSS pixels are 1/96 in; PDF points are 1/72 in.
const RENDER_SCALE = 2; // render at 2× for sharp text
const MAX_PAGES = 60;
const MAX_ROWS = 3000;
const MAX_COLS = 60;

interface PageImage {
  canvas: HTMLCanvasElement;
  /** PDF page size. */
  widthPt: number;
  heightPt: number;
  /** Where the image goes on the page, and its size, in points. */
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * An off-screen area of the page where the document is laid out for capture. The app's own styles
 * (Tailwind's reset) are rolled back inside it, so Word / Excel content is styled only by its own
 * rules. (An iframe would isolate styles more simply, but the page capture draws nothing inside one.)
 * Nothing here runs scripts: Word content is built by docx-preview as DOM nodes, cells are set as text.
 */
function makeHost(widthPx: number) {
  const root = document.createElement('div');
  root.className = 'dc-convert';
  root.setAttribute('aria-hidden', 'true');
  Object.assign(root.style, { position: 'fixed', left: '-30000px', top: '0', width: `${widthPx}px`, background: '#fff', color: '#000' });
  const reset = document.createElement('style');
  // Unlayered and more specific than the app's reset, but placed first so the document's own styles win.
  reset.textContent = '.dc-convert *,.dc-convert *::before,.dc-convert *::after{all:revert}';
  root.appendChild(reset);
  document.body.appendChild(root);
  return { root, remove: () => root.remove() };
}

async function capture(el: HTMLElement, scale: number): Promise<HTMLCanvasElement> {
  const { default: html2canvas } = await import('html2canvas-pro');
  const canvas = await html2canvas(el, { scale, backgroundColor: '#ffffff', logging: false, useCORS: true });
  // Never produce blank pages silently: something other than white must have been drawn.
  const data = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height).data;
  let painted = false;
  for (let i = 0; i < data.length; i += 4 * 7)
    if (data[i + 3] > 0 && (data[i] < 200 || data[i + 1] < 200 || data[i + 2] < 200)) {
      painted = true;
      break;
    }
  if (!canvas.width || !canvas.height || !painted) throw new Error('blank');
  return canvas;
}

/**
 * Splits a tall canvas into page-height slices. Each cut is moved up to the nearest blank (single
 * colour) pixel row, so lines of text and table rows are not cut in half.
 */
function slice(canvas: HTMLCanvasElement, pageHeightPx: number): HTMLCanvasElement[] {
  if (canvas.height <= pageHeightPx + 2) return [canvas];
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const out: HTMLCanvasElement[] = [];
  let top = 0;
  while (top < canvas.height) {
    let cut = Math.min(canvas.height, top + pageHeightPx);
    if (cut < canvas.height) {
      const search = Math.floor(pageHeightPx * 0.2);
      const from = cut - search;
      const data = ctx.getImageData(0, from, canvas.width, search).data;
      const w = canvas.width;
      for (let row = search - 1; row >= 0; row--) {
        const base = row * w * 4;
        let uniform = true;
        for (let x = 4; x < w * 4; x += 12) {
          if (Math.abs(data[base + x] - data[base]) + Math.abs(data[base + x + 1] - data[base + 1]) + Math.abs(data[base + x + 2] - data[base + 2]) > 24) {
            uniform = false;
            break;
          }
        }
        if (uniform) {
          cut = from + row + 1;
          break;
        }
      }
    }
    const piece = document.createElement('canvas');
    piece.width = canvas.width;
    piece.height = cut - top;
    piece.getContext('2d')!.drawImage(canvas, 0, top, canvas.width, piece.height, 0, 0, canvas.width, piece.height);
    out.push(piece);
    top = cut;
  }
  return out;
}

async function toPdf(pages: PageImage[], title: string): Promise<Blob> {
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setProducer('Document Control (converted for preview and signing)');
  for (const p of pages) {
    // Flatten onto white: JPEG has no transparency, and transparent pixels would turn black.
    const flat = document.createElement('canvas');
    flat.width = p.canvas.width;
    flat.height = p.canvas.height;
    const ctx = flat.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, flat.width, flat.height);
    ctx.drawImage(p.canvas, 0, 0);
    const jpg = await pdf.embedJpg(await (await fetch(flat.toDataURL('image/jpeg', 0.9))).arrayBuffer());
    const page = pdf.addPage([p.widthPt, p.heightPt]);
    // PDF y runs upwards from the bottom of the page.
    page.drawImage(jpg, { x: p.x, y: p.heightPt - p.y - p.h, width: p.w, height: p.h });
  }
  return new Blob([(await pdf.save()) as BlobPart], { type: 'application/pdf' });
}

const pt = (v: string | undefined, fallback: number) => {
  const m = /^([\d.]+)(pt|px|cm|mm|in)?$/.exec((v ?? '').trim());
  if (!m) return fallback;
  const n = parseFloat(m[1]);
  return { pt: n, px: n * PX_TO_PT, cm: (n / 2.54) * 72, mm: (n / 25.4) * 72, in: n * 72 }[m[2] ?? 'px'] ?? fallback;
};

async function convertDocx(file: Blob): Promise<{ pages: PageImage[]; note?: string }> {
  const { renderAsync } = await import('docx-preview');
  const frame = makeHost(1600);
  try {
    const styles = document.createElement('div');
    const host = document.createElement('div');
    frame.root.append(styles, host);
    await renderAsync(file, host, styles, {
      inWrapper: false,
      breakPages: true,
      // Follow the page breaks Word saved with the file, so pages match Word's.
      ignoreLastRenderedPageBreak: false,
      useBase64URL: true,
      renderHeaders: true,
      renderFooters: true,
      renderFootnotes: true,
      renderEndnotes: true,
      renderComments: false,
      renderChanges: false,
      experimental: false,
    });
    await document.fonts?.ready;
    const sections = [...host.querySelectorAll<HTMLElement>('section')];
    if (!sections.length) throw new Error('empty');
    const pages: PageImage[] = [];
    let note: string | undefined;
    for (const section of sections) {
      const widthPt = pt(section.style.width, 595);
      const heightPt = pt(section.style.minHeight || section.style.height, 842);
      const canvas = await capture(section, RENDER_SCALE);
      const pxPerPt = canvas.width / widthPt;
      for (const piece of slice(canvas, Math.round(heightPt * pxPerPt))) {
        if (pages.length >= MAX_PAGES) {
          note = `Only the first ${MAX_PAGES} pages were converted.`;
          break;
        }
        pages.push({ canvas: piece, widthPt, heightPt, x: 0, y: 0, w: widthPt, h: piece.height / pxPerPt });
      }
    }
    return { pages, note };
  } finally {
    frame.remove();
  }
}

async function convertSheet(file: Blob): Promise<{ pages: PageImage[]; note?: string }> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  // A4 landscape with 28pt margins.
  const W = 842;
  const H = 595;
  const M = 28;
  const contentPx = (W - 2 * M) / PX_TO_PT;
  const frame = makeHost(4000);
  const notes: string[] = [];
  const pages: PageImage[] = [];
  try {
    const css = document.createElement('style');
    css.textContent =
      '.dc-convert .sheet{font:11px Calibri,Carlito,Arial,sans-serif;color:#000;background:#fff}.dc-convert .sheet h1{font-size:13px;font-weight:bold;margin:0 0 8px}.dc-convert .sheet table{border-collapse:collapse}.dc-convert .sheet td{border:1px solid #c8ccd2;padding:2px 6px;white-space:nowrap;vertical-align:top;max-width:420px;overflow:hidden;text-overflow:ellipsis}.dc-convert .sheet td.n{text-align:right}';
    frame.root.appendChild(css);
    const area = document.createElement('div');
    frame.root.appendChild(area);
    for (const name of wb.SheetNames) {
      const ws = wb.Sheets[name];
      if (!ws?.['!ref']) continue;
      const range = XLSX.utils.decode_range(ws['!ref']);
      const lastRow = Math.min(range.e.r, range.s.r + MAX_ROWS - 1);
      const lastCol = Math.min(range.e.c, range.s.c + MAX_COLS - 1);
      if (lastRow < range.e.r || lastCol < range.e.c) notes.push(`“${name}” was cut to ${lastRow - range.s.r + 1} rows × ${lastCol - range.s.c + 1} columns.`);

      // Built from cell values with textContent (never as HTML), merging cells as in the sheet.
      const merges = (ws['!merges'] ?? []) as { s: { r: number; c: number }; e: { r: number; c: number } }[];
      const covered = new Set<string>();
      const span = new Map<string, { rows: number; cols: number }>();
      for (const m of merges) {
        span.set(`${m.s.r},${m.s.c}`, { rows: m.e.r - m.s.r + 1, cols: m.e.c - m.s.c + 1 });
        for (let r = m.s.r; r <= m.e.r; r++) for (let c = m.s.c; c <= m.e.c; c++) if (r !== m.s.r || c !== m.s.c) covered.add(`${r},${c}`);
      }
      const wrap = document.createElement('div');
      wrap.className = 'sheet';
      wrap.style.display = 'inline-block';
      wrap.style.padding = '0 1px 1px 0';
      const h1 = document.createElement('h1');
      h1.textContent = name;
      const table = document.createElement('table');
      for (let r = range.s.r; r <= lastRow; r++) {
        const tr = table.insertRow();
        for (let c = range.s.c; c <= lastCol; c++) {
          if (covered.has(`${r},${c}`)) continue;
          const cell = ws[XLSX.utils.encode_cell({ r, c })];
          const td = tr.insertCell();
          td.textContent = cell ? XLSX.utils.format_cell(cell) : '';
          if (cell?.t === 'n') td.className = 'n';
          const sp = span.get(`${r},${c}`);
          if (sp) {
            td.rowSpan = sp.rows;
            td.colSpan = sp.cols;
          }
        }
      }
      wrap.append(h1, table);
      area.replaceChildren(wrap);
      const width = wrap.getBoundingClientRect().width;
      const fit = Math.min(1, contentPx / width);
      const canvas = await capture(wrap, RENDER_SCALE * fit);
      // Canvas pixels per PDF point on the page.
      const pxPerPt = canvas.width / Math.min(width * PX_TO_PT, W - 2 * M);
      for (const piece of slice(canvas, Math.round((H - 2 * M) * pxPerPt))) {
        if (pages.length >= MAX_PAGES) {
          notes.push(`Only the first ${MAX_PAGES} pages were converted.`);
          break;
        }
        pages.push({ canvas: piece, widthPt: W, heightPt: H, x: M, y: M, w: piece.width / pxPerPt, h: piece.height / pxPerPt });
      }
      if (pages.length >= MAX_PAGES) break;
    }
    if (!pages.length) throw new Error('empty');
    return { pages, note: notes.join(' ') || undefined };
  } finally {
    frame.remove();
  }
}

/** Converts a Word or Excel file to PDF. Throws a user-readable error when it cannot. */
export async function convertToPdf(file: Blob, fileName: string): Promise<Conversion> {
  const ext = extOf(fileName);
  let result: { pages: PageImage[]; note?: string };
  try {
    result = ext === 'docx' ? await convertDocx(file) : await convertSheet(file);
  } catch (e) {
    if (e instanceof Error && e.message === 'empty') throw new Error('The file has no content to show.');
    if (e instanceof Error && e.message === 'blank') throw new Error('The file could not be drawn for preview.');
    throw new Error(`The ${ext === 'docx' ? 'Word' : 'Excel'} file could not be read. It may be damaged or password-protected.`);
  }
  const pdf = await toPdf(result.pages, fileName.replace(/\.[^.]+$/, ''));
  return { pdf, pages: result.pages.length, note: result.note };
}

export const convertedFileName = (fileName: string) => `${fileName.replace(/\.[^.]+$/, '')}_converted.pdf`;
