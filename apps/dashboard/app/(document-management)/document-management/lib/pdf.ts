"use client";

import type { Placement } from './types';

/**
 * PDF helpers: pdf.js renders pages in the viewer, pdf-lib writes signed copies. Both load on demand so
 * they stay out of the first page load.
 *
 * Note (proposal section 7): stamping a signature image is visual electronic signing. It does not prove
 * the PDF was not altered afterwards; certificate-based PDF signatures would be needed for that.
 */

type PdfJs = typeof import('pdfjs-dist');
let pdfjsPromise: Promise<PdfJs> | null = null;

/** Scanned PDFs store pages as JBIG2 or JPEG 2000 images. pdf.js decodes those only when these files are served. */
export const PDFJS_DOCUMENT_OPTIONS = {
  wasmUrl: '/pdfjs/wasm/',
  cMapUrl: '/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
} as const;

export function loadPdfjs(): Promise<PdfJs> {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist').then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
      return pdfjs;
    });
  }
  return pdfjsPromise;
}

/** Joins PDFs in order into one PDF. Each file keeps its own page size. */
export async function mergePdfs(parts: Blob[]): Promise<{ pdf: Blob; pages: number }> {
  if (!parts.length) throw new Error('Choose at least one file to combine.');
  const { PDFDocument } = await import('pdf-lib');
  const out = await PDFDocument.create();
  for (const part of parts) {
    let src: import('pdf-lib').PDFDocument;
    try {
      src = await PDFDocument.load(await part.arrayBuffer());
    } catch (e) {
      if (e instanceof Error && /encrypt/i.test(e.name + e.message)) throw new Error('One of the PDFs is password-protected. Remove the password and upload it again.');
      throw new Error('One of the files could not be read as a PDF. It may be damaged.');
    }
    try {
      const copied = await out.copyPages(src, src.getPageIndices());
      for (const page of copied) out.addPage(page);
    } catch {
      throw new Error('One of the files could not be combined. Save it as a new PDF and try again.');
    }
  }
  const pages = out.getPageCount();
  if (!pages) throw new Error('The combined PDF has no pages.');
  const bytes = await out.save();
  return { pdf: new Blob([bytes as BlobPart], { type: 'application/pdf' }), pages };
}

/** Turns one page, or every page, by 90 degrees. The saved PDF keeps that orientation. */
export async function rotatePdf(blob: Blob, page: number | 'all', delta: 90 | -90): Promise<Blob> {
  const { PDFDocument, degrees } = await import('pdf-lib');
  const doc = await PDFDocument.load(await blob.arrayBuffer());
  const pages = page === 'all' ? doc.getPages() : [doc.getPage(page - 1)];
  for (const item of pages) {
    if (!item) throw new Error('That page is not in the document.');
    const next = (((item.getRotation().angle + delta) % 360) + 360) % 360;
    item.setRotation(degrees(next));
  }
  const bytes = await doc.save();
  return new Blob([bytes as BlobPart], { type: 'application/pdf' });
}

/** Returns a reason the PDF cannot be used for signing, or null when it is fine. */
export async function checkPdf(blob: Blob): Promise<string | null> {
  const { PDFDocument } = await import('pdf-lib');
  try {
    const doc = await PDFDocument.load(await blob.arrayBuffer());
    return doc.getPageCount() ? null : 'The PDF has no pages.';
  } catch (e) {
    if (e instanceof Error && /encrypt/i.test(e.name + e.message)) return 'The PDF is password-protected. Remove the password and upload it again.';
    return 'The file could not be read as a PDF. It may be damaged.';
  }
}

const dataUrlBytes = (dataUrl: string) => Uint8Array.from(atob(dataUrl.split(',')[1]), (c) => c.charCodeAt(0));

/**
 * Returns a new PDF with the image placed where the signer put it in the viewer. Placement is in
 * fractions of the page as displayed (rotation applied), so it is mapped back to the page's own space.
 */
export async function stampImage(pdf: Blob, placement: Placement, pngDataUrl: string): Promise<Blob> {
  const { PDFDocument, degrees } = await import('pdf-lib');
  const doc = await PDFDocument.load(await pdf.arrayBuffer());
  const page = doc.getPage(placement.page - 1);
  const png = await doc.embedPng(dataUrlBytes(pngDataUrl));
  const box = page.getCropBox();
  const rot = (((page.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  const { x: cx, y: cy, width: cw, height: ch } = box;
  // Display fraction (u, v) -> page coordinates, per rotation.
  const at = (u: number, v: number) =>
    rot === 90 ? { x: cx + v * cw, y: cy + u * ch } : rot === 180 ? { x: cx + (1 - u) * cw, y: cy + v * ch } : rot === 270 ? { x: cx + (1 - v) * cw, y: cy + (1 - u) * ch } : { x: cx + u * cw, y: cy + (1 - v) * ch };
  const sideways = rot === 90 || rot === 270;
  const origin = at(placement.x, placement.y + placement.h); // the image's bottom-left corner as displayed
  page.drawImage(png, {
    x: origin.x,
    y: origin.y,
    width: placement.w * (sideways ? ch : cw),
    height: placement.h * (sideways ? cw : ch),
    rotate: degrees(rot),
  });
  const bytes = await doc.save();
  return new Blob([bytes as BlobPart], { type: 'application/pdf' });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load the signature image.'));
    img.src = src;
  });
}

/**
 * The signature block that is stamped: the signature above the signer's name, designation and the
 * date and time of signing. Drawn at the box's aspect ratio so the preview matches the output.
 */
export async function composeSignatureBlock(signatureDataUrl: string, caption: { name: string; designation: string; signedAt: Date }, aspect: number, options?: { showName?: boolean }): Promise<string> {
  const showName = options?.showName !== false && !!caption.name.trim();
  const W = 900;
  const H = Math.max(120, Math.round(W / aspect));
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const captionH = showName ? Math.min(H * 0.36, 150) : Math.min(H * 0.22, 90);
  const sig = await loadImage(signatureDataUrl);
  const areaH = H - captionH - 8;
  const scale = Math.min(W / sig.width, areaH / sig.height);
  const sw = sig.width * scale;
  const sh = sig.height * scale;
  ctx.drawImage(sig, (W - sw) / 2, areaH - sh, sw, sh);

  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(W * 0.06, areaH + 4);
  ctx.lineTo(W * 0.94, areaH + 4);
  ctx.stroke();

  const line = captionH / (showName ? 2.6 : 1.8);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const when = caption.signedAt.toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  let textTop = areaH + 12;
  if (showName) {
    ctx.fillStyle = '#0f172a';
    ctx.font = `600 ${Math.round(line)}px Arial, sans-serif`;
    ctx.fillText(caption.name, W / 2, textTop, W * 0.96);
    textTop += line * 1.15;
  }
  ctx.fillStyle = '#334155';
  ctx.font = `${Math.round(line * (showName ? 0.8 : 1))}px Arial, sans-serif`;
  ctx.fillText([caption.designation, when].filter(Boolean).join(' · '), W / 2, textTop, W * 0.96);
  return canvas.toDataURL('image/png');
}

/** Crops transparent (or near-white) margins around the ink. */
export function trimCanvas(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = canvas.getContext('2d')!;
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  let top = height,
    left = width,
    right = -1,
    bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const ink = data[i + 3] > 16 && !(data[i] > 235 && data[i + 1] > 235 && data[i + 2] > 235);
      if (ink) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  if (right < 0) return canvas;
  const pad = 6;
  left = Math.max(0, left - pad);
  top = Math.max(0, top - pad);
  right = Math.min(width - 1, right + pad);
  bottom = Math.min(height - 1, bottom + pad);
  const out = document.createElement('canvas');
  out.width = right - left + 1;
  out.height = bottom - top + 1;
  out.getContext('2d')!.drawImage(canvas, left, top, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

/** Renders a typed name in a handwriting font as a signature image (PNG data URL). */
export async function renderTypedSignature(text: string, fontFamily: string, size: number): Promise<string> {
  const font = `${size}px ${fontFamily}`;
  // The font file downloads on first use; wait for it so the image is not drawn in a fallback font.
  await document.fonts.load(font, text);
  const canvas = document.createElement('canvas');
  const measure = canvas.getContext('2d')!;
  measure.font = font;
  canvas.width = Math.min(2000, Math.ceil(measure.measureText(text).width + size));
  canvas.height = Math.ceil(size * 1.9);
  const ctx = canvas.getContext('2d')!;
  ctx.font = font;
  ctx.fillStyle = '#0f1f4d';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, size / 2, canvas.height / 2);
  return trimCanvas(canvas).toDataURL('image/png');
}

/** True when a signature image has any ink at all. */
export function hasInk(canvas: HTMLCanvasElement) {
  return trimCanvas(canvas) !== canvas;
}

export const signedFileName = (fileName: string, versionNumber: number) => fileName.replace(/(\.pdf)?$/i, `_signed_v${versionNumber}.pdf`);
