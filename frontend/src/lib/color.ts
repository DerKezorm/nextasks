/**
 * The colours of spaces, lists and own filters. A fixed colour is stored by its name (`docs/datenmodell.md`), an own
 * one as `#rrggbb` (contract 0.8). The field to choose them is the kit's `ColorField` (ui 1.6.0); what stays here is
 * nextasks' own: its eleven fixed colours, the grounds of its pages, and drawing an own colour so that it reads on both
 * looks (as nexnotes' `lib/color.ts`).
 */
import { type ColorChoice, hexOf, readableColor as readableOn } from '../vendor/nexui'

import { COLORS } from '../sync/types'

export { contrast, hexOf, inkOn, luminance } from '../vendor/nexui'

/**
 * nextasks' own list colours (docs "Aussehen", principle 2): a little calmer than system colours, each dark enough to
 * carry the white symbol of a plaque. The names are the data model's.
 */
export const FIXED: Record<string, string> = {
  red: '#d9534f',
  orange: '#dd7a2e',
  yellow: '#d39b12',
  green: '#4f9e3f',
  teal: '#22a08a',
  blue: '#3a84d0',
  indigo: '#5b68cc',
  purple: '#8a59c0',
  pink: '#d65a7c',
  brown: '#9a7550',
  gray: '#7a8890',
}

export const COLOR_NAMES = COLORS

/** The grounds a mark stands on: page, sidebar and dialogs, light and dark (`styles/index.css`). */
export const BACKGROUNDS = ['#ffffff', '#f4f6f7', '#eef2f3', '#0f1417', '#131a1f', '#172026']

/**
 * The own colour as a symbol shows it: itself when it stands out from every ground by at least 3:1 (WCAG for
 * graphics), else lightened or darkened just as far as needed. The hue stays.
 */
export function readableColor(hex: string): string {
  return readableOn(hex, BACKGROUNDS)
}

/** A fixed colour by its name, or an own one (`#rrggbb`) made to read on both looks; anything else is blue. */
export function colorOf(name: string | null | undefined): string {
  const own = name?.startsWith('#') ? hexOf(name) : null
  if (own) return readableColor(own)
  return FIXED[name ?? ''] ?? FIXED.blue
}

/** The fixed colours for the kit's `ColorField`, in the data model's order, named in the page's language. */
export function colorChoices(label: (name: string) => string): ColorChoice[] {
  return COLOR_NAMES.map((name) => ({ value: name, fill: FIXED[name], label: label(name) }))
}

/** Where this browser keeps the own colours used last, per account (`nextasks.colors.own.<account>`, as before). */
export function recentColorsKey(account: number): string {
  return `nextasks.colors.own.${account}`
}
