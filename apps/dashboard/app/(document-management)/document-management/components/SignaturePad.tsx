"use client";

import { Eraser, Undo2 } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { trimCanvas } from '../lib/pdf';

export interface SignaturePadHandle {
  /** Trimmed PNG data URL of the drawing, or null when nothing was drawn. */
  toDataUrl: () => string | null;
  clear: () => void;
}

type Stroke = { x: number; y: number }[];

export const SIGNATURE_INKS = [
  { id: 'navy', label: 'Navy', color: '#0f1f4d' },
  { id: 'black', label: 'Black', color: '#111827' },
  { id: 'blue', label: 'Blue', color: '#1d4ed8' },
  { id: 'red', label: 'Dark red', color: '#9f1239' },
] as const;

/** On-screen signature pad for mouse, touch screen or stylus. */
export const SignaturePad = forwardRef<SignaturePadHandle, { onChange?: (hasInk: boolean) => void; height?: number }>(function SignaturePad({ onChange, height = 190 }, ref) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const drawing = useRef(false);
  const [count, setCount] = useState(0);
  const [ink, setInk] = useState<string>(SIGNATURE_INKS[0].color);
  const inkRef = useRef(ink);
  inkRef.current = ink;
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });

  const redraw = useCallback(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = c.getBoundingClientRect();
    if (c.width !== Math.round(rect.width * dpr)) {
      c.width = Math.round(rect.width * dpr);
      c.height = Math.round(rect.height * dpr);
    }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.strokeStyle = inkRef.current;
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const s of strokes.current) {
      ctx.beginPath();
      if (s.length === 1) {
        ctx.arc(s[0].x, s[0].y, 1.3, 0, Math.PI * 2);
        ctx.fillStyle = inkRef.current;
        ctx.fill();
        continue;
      }
      ctx.moveTo(s[0].x, s[0].y);
      // Smooth with midpoints.
      for (let i = 1; i < s.length - 1; i++) {
        const mx = (s[i].x + s[i + 1].x) / 2;
        const my = (s[i].y + s[i + 1].y) / 2;
        ctx.quadraticCurveTo(s[i].x, s[i].y, mx, my);
      }
      const last = s[s.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    }
  }, []);

  useEffect(() => {
    redraw();
    const ro = new ResizeObserver(redraw);
    if (canvas.current) ro.observe(canvas.current);
    return () => ro.disconnect();
  }, [redraw]);

  useEffect(() => {
    redraw();
  }, [ink, redraw]);

  const changed = () => {
    setCount(strokes.current.length);
    onChangeRef.current?.(strokes.current.length > 0);
  };

  const point = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  useImperativeHandle(ref, () => ({
    toDataUrl: () => {
      if (!strokes.current.length || !canvas.current) return null;
      redraw();
      return trimCanvas(canvas.current).toDataURL('image/png');
    },
    clear: () => {
      strokes.current = [];
      redraw();
      changed();
    },
  }));

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Signature colour">
        <span className="text-xs font-medium text-slate-600">Colour</span>
        {SIGNATURE_INKS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={ink === option.color}
            aria-label={option.label}
            title={option.label}
            onClick={() => setInk(option.color)}
            className={`h-7 w-7 rounded-full border-2 ${ink === option.color ? 'border-slate-900' : 'border-white'} shadow-sm`}
            style={{ background: option.color }}
          />
        ))}
      </div>
      <div className="relative rounded-xl border-2 border-dashed border-slate-300 bg-white">
        <canvas
          ref={canvas}
          style={{ height, touchAction: 'none' }}
          className="block w-full cursor-crosshair rounded-xl"
          aria-label="Signature pad: draw your signature"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drawing.current = true;
            strokes.current.push([point(e)]);
            redraw();
          }}
          onPointerMove={(e) => {
            if (!drawing.current) return;
            strokes.current[strokes.current.length - 1].push(point(e));
            redraw();
          }}
          onPointerUp={() => {
            if (!drawing.current) return;
            drawing.current = false;
            changed();
          }}
          onPointerCancel={() => {
            drawing.current = false;
            changed();
          }}
        />
        <div className="pointer-events-none absolute inset-x-8 bottom-10 border-b border-slate-300" />
        {count === 0 && <p className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-sm text-slate-400">Sign here with a mouse, finger or stylus</p>}
      </div>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={() => {
            strokes.current.pop();
            redraw();
            changed();
          }}
          disabled={!count}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40"
        >
          <Undo2 className="h-3.5 w-3.5" /> Undo stroke
        </button>
        <button
          type="button"
          onClick={() => {
            strokes.current = [];
            redraw();
            changed();
          }}
          disabled={!count}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40"
        >
          <Eraser className="h-3.5 w-3.5" /> Clear
        </button>
      </div>
    </div>
  );
});
