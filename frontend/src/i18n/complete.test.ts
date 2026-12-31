/** The two shipped languages have the same keys, the same placeholders, and no dashes as pauses. */

import de from './de.json'
import en from './en.json'
import es from './es.json'
import fr from './fr.json'
import oidcFr from './oidc.fr.json'
import oidcEn from '../vendor/nexoidc/oidc.en.json'
import oidcEs from '../vendor/nexoidc/oidc.es.json'

function flat(tree: Record<string, unknown>, prefix = ''): Map<string, string> {
  const out = new Map<string, string>()
  for (const [key, value] of Object.entries(tree)) {
    if (value && typeof value === 'object') for (const [k, v] of flat(value as Record<string, unknown>, `${prefix}${key}.`)) out.set(k, v)
    else out.set(prefix + key, String(value))
  }
  return out
}

const german = flat(de)
const english = flat(en)

describe('shipped languages', () => {
  it('have exactly the same keys', () => {
    expect([...german.keys()].filter((key) => !english.has(key))).toEqual([])
    expect([...english.keys()].filter((key) => !german.has(key))).toEqual([])
  })

  it('use the same placeholders for each key', () => {
    const holes = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort()
    const different = [...german].filter(([key, text]) => JSON.stringify(holes(text)) !== JSON.stringify(holes(english.get(key) ?? '')))
    expect(different.map(([key]) => key)).toEqual([])
  })

  it('name only settings nextasks reads (Prüfgang E17: two hints named nexcanvas variables)', () => {
    const foreign = [...german, ...english].filter(([, text]) => [...text.matchAll(/\bNEX[A-Z]*_[A-Z_]+/g)].some((m) => !m[0].startsWith('NEXTASKS_')))
    expect(foreign.map(([key]) => key)).toEqual([])
  })

  it('never pause with a dash', () => {
    const dashed = [...german, ...english].filter(([, text]) => /[–—]/.test(text))
    expect(dashed.map(([key]) => key)).toEqual([])
  })
})

/**
 * French (#5) and Spanish (#10) ship too, brought by people who use nextasks. Each holds every key of the English file, so nothing
 * falls back to English unseen; the French words of the sign-in module come in `oidc.fr.json` beside it, in the shape of the
 * module's own files.
 */
describe.each([
  ['French', fr, oidcFr],
  ['Spanish', es, oidcEs],
])('%s', (_language, own, signIn) => {
  const texts = flat(own)
  const holes = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort()
  const tags = (text: string) => [...text.matchAll(/<\/?(\w+)>/g)].map((m) => m[0]).sort()

  it('has exactly the keys of English', () => {
    expect([...english.keys()].filter((key) => !texts.has(key))).toEqual([])
    expect([...texts.keys()].filter((key) => !english.has(key))).toEqual([])
  })

  it('uses the placeholders and the markup of English for each key', () => {
    const differ = (pick: (text: string) => string[]) =>
      [...texts].filter(([key, text]) => JSON.stringify(pick(text)) !== JSON.stringify(pick(english.get(key) ?? ''))).map(([key]) => key)
    expect(differ(holes)).toEqual([])
    expect(differ(tags)).toEqual([])
  })

  it('never pauses with a dash', () => {
    expect([...texts].filter(([, text]) => /[–—]/.test(text)).map(([key]) => key)).toEqual([])
  })

  it('has every word of the sign-in module, with its placeholders', () => {
    const module = flat(oidcEn)
    const words = flat(signIn)
    expect([...module.keys()].filter((key) => !words.has(key))).toEqual([])
    expect([...words.keys()].filter((key) => !module.has(key))).toEqual([])
    expect([...words].filter(([key, text]) => JSON.stringify(holes(text)) !== JSON.stringify(holes(module.get(key) ?? ''))).map(([key]) => key)).toEqual([])
  })
})
