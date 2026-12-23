"use client";

import { Move, PenLine } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { userName } from '../lib/meta';
import type { RouteInput, RouteStepInput } from '../lib/store';
import type { Placement } from '../lib/types';
import { PdfViewer } from './PdfViewer';
import { cx } from './ui';

export type Box = Omit<Placement, 'page'>;
const SIZE = { w: 0.3, h: 0.1 };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The first default spot on a page that does not cover one already taken. */
export function nextFreeSpot(taken: Placement[], page: number): Placement {
  const onPage = taken.filter((t) => t.page === page);
  const spots = [0.78, 0.66, 0.54, 0.42].flatMap((y) => [0.58, 0.11, 0.345].map((x) => ({ x, y, ...SIZE })));
  return { page, ...(spots.find((s) => !onPage.some((t) => overlaps(s, t))) ?? { x: 0.58, y: 0.78, ...SIZE }) };
}

export const routeStepName = (s: RouteStepInput, i: number) => (s.external ? s.external.name.trim() || s.external.email.trim() || `External approver ${i + 1}` : s.approverId ? userName(s.approverId) : `Approver ${i + 1}`);

const TONES = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#db2777', '#0891b2'];
export const toneFor = (i: number) => TONES[i % TONES.length];

export interface BoxItem {
  key: number;
  label: string;
  box: Box;
  color: string;
  active: boolean;
  image?: string | null;
}

/**
 * Signature boxes drawn over a page. With `onChange` the active box can be dragged (or moved with the
 * arrow keys) and resized from its corner, and clicking the page moves it there.
 */
export function PlacementBoxes({
  size,
  items,
  onChange,
  onActivate,
  onPagePoint,
  pointLabel,
}: {
  size: { width: number; height: number };
  items: BoxItem[];
  onChange?: (key: number, box: Box) => void;
  onActivate?: (key: number) => void;
  /** Click on the page (outside a box), in page fractions. */
  onPagePoint?: (fx: number, fy: number) => void;
  pointLabel?: string;
}) {
  const drag = useRef<{ key: number; mode: 'move' | 'resize'; sx: number; sy: number; start: Box } | null>(null);
  const editable = !!onChange;

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !onChange) return;
    const dx = (e.clientX - d.sx) / size.width;
    const dy = (e.clientY - d.sy) / size.height;
    if (d.mode === 'move') onChange(d.key, { ...d.start, x: clamp(d.start.x + dx, 0, 1 - d.start.w), y: clamp(d.start.y + dy, 0, 1 - d.start.h) });
    else onChange(d.key, { ...d.start, w: clamp(d.start.w + dx, 0.1, 1 - d.start.x), h: clamp(d.start.h + dy, 0.04, 1 - d.start.y) });
  };
  const start = (item: BoxItem, mode: 'move' | 'resize', e: React.PointerEvent) => {
    e.stopPropagation();
    if (!editable) return;
    if (!item.active) onActivate?.(item.key);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* pointer already released */
    }
    drag.current = { key: item.key, mode, sx: e.clientX, sy: e.clientY, start: item.box };
  };
  const end = () => {
    drag.current = null;
  };

  return (
    <div
      className={cx('absolute inset-0', onPagePoint && 'cursor-crosshair')}
      onPointerDown={(e) => {
        if (!onPagePoint) return;
        const r = e.currentTarget.getBoundingClientRect();
        onPagePoint((e.clientX - r.left) / size.width, (e.clientY - r.top) / size.height);
      }}
      title={pointLabel}
    >
      {items.map((item) => (
        <div
          key={item.key}
          role={editable ? 'button' : undefined}
          aria-label={editable ? `Signature position for ${item.label}: drag to move` : `Signature position for ${item.label}`}
          tabIndex={editable ? 0 : undefined}
          onPointerDown={(e) => start(item, 'move', e)}
          onPointerMove={onMove}
          onPointerUp={end}
          onPointerCancel={end}
          onFocus={() => editable && !item.active && onActivate?.(item.key)}
          onKeyDown={(e) => {
            if (!onChange) return;
            const step = e.shiftKey ? 0.05 : 0.01;
            const k: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
            if (!k[e.key]) return;
            e.preventDefault();
            onChange(item.key, { ...item.box, x: clamp(item.box.x + k[e.key][0], 0, 1 - item.box.w), y: clamp(item.box.y + k[e.key][1], 0, 1 - item.box.h) });
          }}
          className={cx('absolute touch-none rounded-sm', editable ? 'cursor-move' : '', item.active ? 'z-10' : 'opacity-70')}
          style={{
            left: item.box.x * size.width,
            top: item.box.y * size.height,
            width: item.box.w * size.width,
            height: item.box.h * size.height,
            outline: `2px ${item.image ? 'solid' : 'dashed'} ${item.color}`,
            outlineOffset: 1,
            background: item.image ? 'rgba(255,255,255,0.4)' : `${item.color}14`,
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {item.image && <img src={item.image} alt="" draggable={false} className="pointer-events-none h-full w-full select-none" />}
          {!item.image && (
            <span className="pointer-events-none flex h-full items-center justify-center gap-1 px-1 text-center text-[11px] font-semibold" style={{ color: item.color }}>
              <PenLine className="h-3 w-3 shrink-0" /> <span className="truncate">{item.label}</span>
            </span>
          )}
          <span className="pointer-events-none absolute -top-5 left-0 inline-flex max-w-[220px] items-center gap-1 truncate whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold text-white" style={{ background: item.color }}>
            {editable && item.active && <Move className="h-3 w-3" />} {item.label}
          </span>
          {editable && item.active && (
            <span
              role="button"
              aria-label={`Resize ${item.label}'s signature`}
              onPointerDown={(e) => start(item, 'resize', e)}
              onPointerMove={onMove}
              onPointerUp={end}
              onPointerCancel={end}
              className="absolute -bottom-2 -right-2 h-4 w-4 cursor-nwse-resize touch-none rounded-sm border-2 border-white shadow"
              style={{ background: item.color }}
            />
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * For the submitter: shows the PDF and lets them set where each signing approver signs. Approvers then
 * sign at that position. New signers get a free spot on the last page.
 */
export function PlacementEditor({ blob, route, onChange, onRotate }: { blob: Blob | null | undefined; route: RouteInput; onChange: (r: RouteInput) => void; onRotate?: (page: number, delta: 90 | -90, allPages: boolean) => void | Promise<void> }) {
  const [pages, setPages] = useState(0);
  const [page, setPage] = useState(1);
  const [chosen, setChosen] = useState<number | null>(null);
  const [fitHeight] = useState(() => (typeof window === 'undefined' ? 640 : Math.max(420, Math.round(window.innerHeight * 0.7))));
  const signers = route.steps.map((s, i) => ({ s, i })).filter((x) => x.s.requireSignature);
  const active = chosen != null && route.steps[chosen]?.requireSignature ? chosen : (signers[0]?.i ?? null);

  // Give every signer a position once the page count is known (and pull positions back onto the
  // document if a shorter file replaced the original).
  useEffect(() => {
    if (!pages) return;
    const taken = route.steps.flatMap((s) => (s.requireSignature && s.placement && s.placement.page <= pages ? [s.placement] : []));
    let changed = false;
    const steps = route.steps.map((s) => {
      if (!s.requireSignature || (s.placement && s.placement.page <= pages)) return s;
      const placement = nextFreeSpot(taken, pages);
      taken.push(placement);
      changed = true;
      return { ...s, placement };
    });
    if (changed) onChange({ ...route, steps });
  }, [pages, route, onChange]);

  const setBox = (i: number, box: Box) => onChange({ ...route, steps: route.steps.map((s, j) => (j === i ? { ...s, placement: { page, ...box } } : s)) });

  if (!signers.length) return <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">No approver in the route signs. Tick “Signs” for an approver to place their signature.</p>;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Approver to place">
        {signers.map(({ s, i }) => (
          <button
            key={i}
            type="button"
            role="radio"
            aria-checked={active === i}
            onClick={() => {
              setChosen(i);
              if (s.placement) setPage(s.placement.page);
            }}
            className={cx('inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-sm transition', active === i ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300')}
          >
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: toneFor(i) }} />
            {routeStepName(s, i)}
            {s.placement && <span className={cx('text-xs', active === i ? 'text-slate-300' : 'text-slate-400')}>p.{s.placement.page}</span>}
          </button>
        ))}
      </div>
      <p className="text-sm text-slate-500">Choose an approver, go to the page, then drag their box into place or click where it should go. Drag the corner to resize.</p>
      <PdfViewer
        blob={blob}
        page={page}
        onRotate={onRotate}
        onPageChange={setPage}
        onPages={(n) => {
          setPages(n);
          setPage(n);
        }}
        fitHeight={fitHeight}
        minHeight={fitHeight + 40}
        overlay={(size) => (
          <PlacementBoxes
            size={size}
            items={signers
              .filter(({ s }) => s.placement?.page === page)
              .map(({ s, i }) => ({ key: i, label: routeStepName(s, i), box: s.placement!, color: toneFor(i), active: i === active }))}
            onChange={setBox}
            onActivate={setChosen}
            pointLabel={active != null ? `Click to place ${routeStepName(route.steps[active], active)}'s signature here` : undefined}
            onPagePoint={(fx, fy) => {
              if (active == null) return;
              const b = route.steps[active].placement ?? { page, x: 0, y: 0, ...SIZE };
              setBox(active, { w: b.w, h: b.h, x: clamp(fx - b.w / 2, 0, 1 - b.w), y: clamp(fy - b.h / 2, 0, 1 - b.h) });
            }}
          />
        )}
      />
      {active != null && route.steps[active].placement && route.steps[active].placement!.page !== page && (
        <p className="text-xs text-slate-500">
          {routeStepName(route.steps[active], active)} signs on page {route.steps[active].placement!.page}. Click on this page to move the signature here.
        </p>
      )}
    </div>
  );
}
