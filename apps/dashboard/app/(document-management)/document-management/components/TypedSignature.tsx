"use client";

import { forwardRef, useImperativeHandle, useState } from 'react';
import { renderTypedSignature } from '../lib/pdf';
import { SIGNATURE_FONTS, type SignatureFontId } from '../lib/signatureFonts';
import { cx, TextField } from './ui';

export interface TypedSignatureHandle {
  /** PNG data URL of the typed signature, or null when no name is entered. */
  toDataUrl: () => Promise<string | null>;
}

/** Type a name and pick a handwriting style. */
export const TypedSignature = forwardRef<TypedSignatureHandle, { defaultName: string; onChange?: (hasText: boolean) => void }>(function TypedSignature({ defaultName, onChange }, ref) {
  const [text, setText] = useState(defaultName);
  const [fontId, setFontId] = useState<SignatureFontId>('dancing');
  const chosen = SIGNATURE_FONTS.find((f) => f.id === fontId)!;

  useImperativeHandle(ref, () => ({
    toDataUrl: async () => (text.trim() ? renderTypedSignature(text.trim(), chosen.font.style.fontFamily, chosen.size) : null),
  }));

  return (
    <div className="space-y-4">
      <TextField
        label="Type your name or initials"
        value={text}
        onChange={(v) => {
          setText(v.slice(0, 60));
          onChange?.(!!v.trim());
        }}
        placeholder="e.g. Emeka Obi"
      />
      <div>
        <p className="mb-1.5 text-sm font-medium text-slate-700">Style</p>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Signature style">
          {SIGNATURE_FONTS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="radio"
              aria-checked={fontId === f.id}
              aria-label={f.label}
              onClick={() => setFontId(f.id)}
              className={cx('flex h-20 items-center justify-center overflow-hidden rounded-xl border bg-white px-3 transition', fontId === f.id ? 'border-blue-500 ring-1 ring-blue-500' : 'border-slate-200 hover:border-slate-300')}
            >
              <span className={cx(f.font.className, 'truncate text-[32px] leading-none text-[#0f1f4d]')}>{text.trim() || 'Your signature'}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
});
