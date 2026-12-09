import { Allura, Caveat, Dancing_Script, Great_Vibes } from 'next/font/google';

/** Handwriting fonts offered for typed signatures. */
const dancing = Dancing_Script({ subsets: ['latin'], weight: '600', display: 'swap' });
const greatVibes = Great_Vibes({ subsets: ['latin'], weight: '400', display: 'swap' });
const allura = Allura({ subsets: ['latin'], weight: '400', display: 'swap' });
const caveat = Caveat({ subsets: ['latin'], weight: '600', display: 'swap' });

export const SIGNATURE_FONTS = [
  { id: 'dancing', label: 'Dancing Script', font: dancing, size: 64 },
  { id: 'great-vibes', label: 'Great Vibes', font: greatVibes, size: 72 },
  { id: 'allura', label: 'Allura', font: allura, size: 76 },
  { id: 'caveat', label: 'Caveat', font: caveat, size: 66 },
] as const;

export type SignatureFontId = (typeof SIGNATURE_FONTS)[number]['id'];
