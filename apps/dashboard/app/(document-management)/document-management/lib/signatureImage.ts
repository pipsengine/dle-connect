/**
 * Cleans up an uploaded signature image — typically a phone photo or scan of a signature on paper —
 * by removing the paper background so only the ink remains, on a transparent background.
 *
 * How it works:
 * 1. Estimate the paper colour across the image (the brightest pixels in each small block),
 *    which follows uneven lighting, shadows and tinted paper.
 * 2. Divide each pixel by that local paper colour, so paper becomes pure white everywhere.
 * 3. Turn darkness into opacity with a soft ramp whose thresholds adapt to how noisy the paper is.
 * 4. Drop specks of noise and dark bands along the photo's edges (table, paper edge, shadows).
 * 5. Recover the ink colour (un-mixing it from white) and make faint ink legible.
 */

const WORK_MAX = 1800; // longest side processed
const OUT_MAX_W = 1200;
const OUT_MAX_H = 500;
/** How much washed-out ink colour is restored (1 = unchanged). */
const INK_SATURATION = 1.5;
/** Ink is darkened to at most this luminance (0 = black, 1 = white). */
const INK_MAX_LUM = 0.2;

export type PreparedSignature = {
  dataUrl: string;
  /** True when the background was removed (false when off, or the image already had transparency). */
  removed: boolean;
};

export class NoSignatureFound extends Error {}

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('The image could not be read.'));
    img.src = src;
  });
}

/** Loads, (optionally) removes the background, trims and size-caps an uploaded signature image. */
export async function prepareSignatureImage(file: Blob, removeBackground: boolean): Promise<PreparedSignature> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImg(url);
    const s = Math.min(1, WORK_MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * s));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * s));
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    let removed = false;
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    if (removeBackground && !alreadyTransparent(image.data)) {
      removeBackgroundInPlace(image);
      ctx.putImageData(image, 0, 0);
      removed = true;
    }
    const trimmed = trimToInk(canvas);
    if (!trimmed) throw new NoSignatureFound('No signature was found in the image.');
    const out = fitWithin(trimmed, OUT_MAX_W, OUT_MAX_H);
    return { dataUrl: (removed ? boldenStrokes(out) : out).toDataURL('image/png'), removed };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A PNG that already has a real transparent background is left as it is. */
function alreadyTransparent(d: Uint8ClampedArray) {
  let see = 0,
    clear = 0;
  for (let i = 3; i < d.length; i += 4 * 13) {
    see++;
    if (d[i] < 250) clear++;
  }
  return clear / see > 0.02;
}

export function removeBackgroundInPlace(image: ImageData) {
  const { width: w, height: h, data } = image;
  const n = w * h;

  // ---- 1. Paper colour per block: mean of the block's brightest pixels.
  const block = Math.max(8, Math.round(Math.max(w, h) / 48));
  const gw = Math.ceil(w / block),
    gh = Math.ceil(h / block);
  const g = n === 0 ? 0 : gw * gh;
  const gr = new Float32Array(g),
    gg = new Float32Array(g),
    gb = new Float32Array(g),
    gl = new Float32Array(g);
  for (let by = 0; by < gh; by++) {
    for (let bx = 0; bx < gw; bx++) {
      const x0 = bx * block,
        y0 = by * block,
        x1 = Math.min(w, x0 + block),
        y1 = Math.min(h, y0 + block);
      let max = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          if (l > max) max = l;
        }
      const cut = max * 0.92;
      let r = 0,
        gg2 = 0,
        b = 0,
        k = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          if (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2] >= cut) {
            r += data[i];
            gg2 += data[i + 1];
            b += data[i + 2];
            k++;
          }
        }
      const c = by * gw + bx;
      gr[c] = r / k;
      gg[c] = gg2 / k;
      gb[c] = b / k;
      gl[c] = max;
    }
  }

  // Blocks (~1/48 of the image) are much wider than pen strokes, so each block contains some paper —
  // unless the block is outside the paper altogether (a table, the floor, a deep shadow), which shows as
  // being far darker than the page. Those are cleared entirely, and take the colour of the nearest paper
  // so the estimate stays paper-like at the boundary.
  const ref = Array.from(gl).sort((a, b) => a - b)[Math.floor((g - 1) * 0.95)] ?? 0;
  const isPaper = Uint8Array.from(gl, (l) => (l >= ref * 0.5 ? 1 : 0));
  const pr = Float32Array.from(gr),
    pg = Float32Array.from(gg),
    pb = Float32Array.from(gb);
  {
    const done = Uint8Array.from(isPaper);
    let frontier: number[] = [];
    for (let c = 0; c < g; c++) if (done[c]) frontier.push(c);
    while (frontier.length) {
      const next: number[] = [];
      for (const c of frontier) {
        const bx = c % gw,
          by = (c - bx) / gw;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const xx = bx + dx,
            yy = by + dy;
          if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
          const q = yy * gw + xx;
          if (done[q]) continue;
          done[q] = 1;
          pr[q] = pr[c];
          pg[q] = pg[c];
          pb[q] = pb[c];
          next.push(q);
        }
      }
      frontier = next;
    }
  }
  // Paper blocks bordering the surroundings: dark marks there are the paper's edge or its shadow.
  const nearOut = new Uint8Array(g);
  for (let by = 0; by < gh; by++)
    for (let bx = 0; bx < gw; bx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = bx + dx,
            yy = by + dy;
          if (xx >= 0 && yy >= 0 && xx < gw && yy < gh && !isPaper[yy * gw + xx]) nearOut[by * gw + bx] = 1;
        }
  const blockOf = (p: number) => {
    const x = p % w;
    return Math.floor((p - x) / w / block) * gw + Math.floor(x / block);
  };

  // ---- 2. White-balance every pixel against the local paper colour.
  const wr = new Float32Array(n),
    wg = new Float32Array(n),
    wb = new Float32Array(n),
    lum = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(gh - 1, Math.max(0, (y + 0.5) / block - 0.5));
    const y0 = Math.floor(fy),
      y1 = Math.min(gh - 1, y0 + 1),
      ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(gw - 1, Math.max(0, (x + 0.5) / block - 0.5));
      const x0 = Math.floor(fx),
        x1 = Math.min(gw - 1, x0 + 1),
        tx = fx - x0;
      const a = y0 * gw + x0,
        b = y0 * gw + x1,
        c = y1 * gw + x0,
        d = y1 * gw + x1;
      const bil = (arr: Float32Array) => (arr[a] * (1 - tx) + arr[b] * tx) * (1 - ty) + (arr[c] * (1 - tx) + arr[d] * tx) * ty;
      const p = y * w + x,
        i = p * 4;
      if (!isPaper[Math.floor(y / block) * gw + Math.floor(x / block)]) {
        wr[p] = wg[p] = wb[p] = lum[p] = 1; // outside the paper: treat as blank paper
        continue;
      }
      wr[p] =Math.min(1, data[i] / Math.max(24, bil(pr)));
      wg[p] = Math.min(1, data[i + 1] / Math.max(24, bil(pg)));
      wb[p] = Math.min(1, data[i + 2] / Math.max(24, bil(pb)));
      lum[p] = 0.299 * wr[p] + 0.587 * wg[p] + 0.114 * wb[p];
    }
  }

  // ---- 3. Opacity from darkness. Paper dominates the image, so its median and spread set the thresholds.
  const BINS = 512;
  const hist = new Uint32Array(BINS);
  for (let p = 0; p < n; p++) hist[Math.min(BINS - 1, Math.floor(lum[p] * BINS))]++;
  const median = quantile(hist, n, 0.5) / BINS;
  const dev = new Uint32Array(BINS);
  for (let p = 0; p < n; p++) dev[Math.min(BINS - 1, Math.floor(Math.abs(lum[p] - median) * BINS))]++;
  const mad = quantile(dev, n, 0.5) / BINS;
  const hi = Math.min(0.94, median - Math.max(0.06, 6 * mad));
  const lo = Math.max(0.05, hi - 0.18);
  const alpha = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const t = Math.min(1, Math.max(0, (hi - lum[p]) / (hi - lo)));
    alpha[p] = t * t * (3 - 2 * t);
  }

  // ---- 4. Keep real strokes; drop specks and dark bands hugging the photo's edges.
  const SOLID = 0.25;
  const label = new Int32Array(n).fill(-1);
  const stack = new Int32Array(n);
  const keep: boolean[] = [];
  const sizes: number[] = [];
  const edges: number[] = [];
  const thick: number[] = [];
  const outs: boolean[] = [];
  const boxes: [number, number, number, number][] = [];
  for (let s = 0; s < n; s++) {
    if (label[s] !== -1 || alpha[s] < SOLID) continue;
    const id = sizes.length;
    let top = 0,
      size = 0,
      edge = 0,
      rim = 0,
      out = false,
      bx0 = w,
      by0 = h,
      bx1 = 0,
      by1 = 0;
    stack[top++] = s;
    label[s] = id;
    while (top) {
      const p = stack[--top];
      size++;
      const x = p % w,
        y = (p - x) / w;
      if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) edge++;
      if (!out && nearOut[blockOf(p)]) out = true;
      if (x < bx0) bx0 = x;
      if (x > bx1) bx1 = x;
      if (y < by0) by0 = y;
      if (y > by1) by1 = y;
      if ((x > 0 && alpha[p - 1] < SOLID) || (x < w - 1 && alpha[p + 1] < SOLID) || (y > 0 && alpha[p - w] < SOLID) || (y < h - 1 && alpha[p + w] < SOLID)) rim++;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (label[q] === -1 && alpha[q] >= SOLID) {
            label[q] = id;
            stack[top++] = q;
          }
        }
      }
    }
    sizes.push(size);
    edges.push(edge);
    outs.push(out);
    boxes.push([bx0, by0, bx1, by1]);
    // Average thickness: area / half the outline. A pen stroke is thin; a table edge or shadow is a thick slab.
    thick.push((2 * size) / Math.max(1, rim));
  }
  const maxStroke = Math.max(12, Math.max(w, h) * 0.02);
  const background = sizes.map((size, id) => {
    // Marks touching the area outside the paper are the paper's edge or its shadow.
    if (outs[id]) return true;
    // Things that reach the photo's edge are background (table, paper edge, shadow) when they run along it
    // or are much thicker than a pen stroke; a stroke running off the edge only touches it briefly.
    return edges[id] > 0 && ((edges[id] > 12 && edges[id] > 3 * Math.sqrt(size)) || thick[id] > maxStroke);
  });
  let main = -1;
  for (let id = 0; id < sizes.length; id++) if (!background[id] && (main < 0 || sizes[id] > sizes[main])) main = id;
  const largest = main < 0 ? 0 : sizes[main];
  const minSize = Math.max(5, Math.min(n * 0.00002, largest * 0.01));
  for (let id = 0; id < sizes.length; id++) keep.push(!background[id] && sizes[id] >= minSize);

  // Specks of dust, paper fibres and texture are small and lie away from the signature. Grow the signature
  // outwards from its largest stroke: substantial strokes are always part of it (a separate surname or
  // initials); small marks only when they are close to it (the dot on an "i", a full stop, a short tick).
  if (main >= 0) {
    const [mx0, my0, mx1, my1] = boxes[main];
    // About a letter's height: far enough for the dot on an "i", not for dust across the page.
    const reach = Math.max(10, 0.1 * Math.hypot(mx1 - mx0, my1 - my0));
    const substantial = largest * 0.12;
    let cx0 = mx0,
      cy0 = my0,
      cx1 = mx1,
      cy1 = my1;
    const inSig = new Uint8Array(sizes.length);
    inSig[main] = 1;
    for (let grew = true; grew; ) {
      grew = false;
      for (let id = 0; id < sizes.length; id++) {
        if (!keep[id] || inSig[id]) continue;
        const [x0, y0, x1, y1] = boxes[id];
        const gap = Math.hypot(Math.max(0, cx0 - x1, x0 - cx1), Math.max(0, cy0 - y1, y0 - cy1));
        // Small marks join only when close; substantial strokes join from further away.
        if (gap <= reach || (sizes[id] >= substantial && gap <= reach * 4)) {
          inSig[id] = 1;
          // Only real strokes widen the signature's area, so specks can't chain their way in.
          if (sizes[id] < substantial) continue;
          grew = true;
          cx0 = Math.min(cx0, x0);
          cy0 = Math.min(cy0, y0);
          cx1 = Math.max(cx1, x1);
          cy1 = Math.max(cy1, y1);
        }
      }
    }
    for (let id = 0; id < sizes.length; id++) if (!inSig[id]) keep[id] = false;
  }
  // Soft (anti-aliased) pixels survive only next to a kept stroke.
  const final = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    if (alpha[p] <= 0) continue;
    if (label[p] !== -1) {
      if (keep[label[p]]) final[p] = alpha[p];
      continue;
    }
    const x = p % w,
      y = (p - x) / w;
    let near = false;
    for (let dy = -1; dy <= 1 && !near; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx,
          yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const l = label[yy * w + xx];
        if (l !== -1 && keep[l]) {
          near = true;
          break;
        }
      }
    if (near) final[p] = alpha[p];
  }

  // ---- 5. Ink colour: un-mix from white, and darken faint ink (pencil, light photos) so it stays legible.
  for (let p = 0; p < n; p++) {
    const a = final[p],
      i = p * 4;
    if (a <= 0.004) {
      data[i] = data[i + 1] = data[i + 2] = 255;
      data[i + 3] = 0;
      continue;
    }
    let r = Math.min(1, Math.max(0, (wr[p] - (1 - a)) / a)),
      gC = Math.min(1, Math.max(0, (wg[p] - (1 - a)) / a)),
      b = Math.min(1, Math.max(0, (wb[p] - (1 - a)) / a));
    // Photos wash ink out to a greyish tone: restore some colour (blue pen stays clearly blue)…
    const mean = (r + gC + b) / 3;
    r = Math.max(0, mean + (r - mean) * INK_SATURATION);
    gC = Math.max(0, mean + (gC - mean) * INK_SATURATION);
    b = Math.max(0, mean + (b - mean) * INK_SATURATION);
    // …and make it as dark as a fresh pen stroke.
    const l = 0.299 * r + 0.587 * gC + 0.114 * b;
    if (l > INK_MAX_LUM) {
      const k = INK_MAX_LUM / l;
      r *= k;
      gC *= k;
      b *= k;
    }
    data[i] = Math.round(Math.min(1, r) * 255);
    data[i + 1] = Math.round(Math.min(1, gC) * 255);
    data[i + 2] = Math.round(Math.min(1, b) * 255);
    // Partly covered pixels are boosted so strokes read as solid ink, keeping only a thin smooth edge.
    data[i + 3] = Math.round(Math.min(1, a * 1.8) * 255);
  }
}

function quantile(hist: Uint32Array, total: number, q: number) {
  const target = total * q;
  let acc = 0;
  for (let i = 0; i < hist.length; i++) {
    acc += hist[i];
    if (acc >= target) return i + 0.5;
  }
  return hist.length - 1;
}

/** Crops to the ink (opaque, non-white pixels) with a small margin; null when there is no ink. */
function trimToInk(canvas: HTMLCanvasElement): HTMLCanvasElement | null {
  const { width, height } = canvas;
  const d = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
  let top = height,
    left = width,
    right = -1,
    bottom = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (d[i + 3] > 40 && !(d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235)) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  if (right < 0) return null;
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

/**
 * A signature is stamped into a box only a few centimetres wide, so a fine pen stroke photographed at
 * high resolution ends up thinner than a pixel and looks faint. Thicken strokes that are thin relative
 * to the signature's size by stamping the image over itself in a small disc.
 */
function boldenStrokes(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext('2d')!.getImageData(0, 0, w, h).data;
  let solid = 0,
    rim = 0;
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && d[(y * w + x) * 4 + 3] > 128;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!on(x, y)) continue;
      solid++;
      if (!on(x - 1, y) || !on(x + 1, y) || !on(x, y - 1) || !on(x, y + 1)) rim++;
    }
  if (!solid) return canvas;
  const thickness = (2 * solid) / Math.max(1, rim);
  const target = Math.max(4, Math.max(w, h) * 0.009);
  const radius = Math.min(4, Math.round((target - thickness) / 2));
  if (radius < 1) return canvas;
  const out = document.createElement('canvas');
  out.width = w + radius * 2;
  out.height = h + radius * 2;
  const ctx = out.getContext('2d')!;
  for (let dy = -radius; dy <= radius; dy++)
    for (let dx = -radius; dx <= radius; dx++) if (dx * dx + dy * dy <= radius * radius + radius) ctx.drawImage(canvas, radius + dx, radius + dy);
  return out;
}

function fitWithin(canvas: HTMLCanvasElement, maxW: number, maxH: number) {
  const s = Math.min(1, maxW / canvas.width, maxH / canvas.height);
  if (s === 1) return canvas;
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(canvas.width * s));
  out.height = Math.max(1, Math.round(canvas.height * s));
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, out.width, out.height);
  return out;
}
