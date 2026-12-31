/**
 * Languages, as in nexlore. English, German, French and Spanish ship with the app; the operator can add more as JSON files, which the
 * server offers under `/api/locales` (the shared module sprachen: `ownLanguages`, the card "Languages").
 *
 * English is always loaded and is the fallback: an added language may be incomplete, and whatever it leaves out
 * appears in English instead of as a raw key. An added file for `en` or `de` is laid over the shipped texts, so a
 * wording can be changed without a release.
 *
 * Texts are rendered as text by React. No translation is ever put into the page as HTML, because an added file
 * comes from outside the code.
 *
 * The texts of sign-in through providers (`oidc.…`) come with the shared module `vendor/nexoidc`, the same words in
 * every nex app; they are merged in here, `{{app}}` says "nextasks". So are those of accounts (`account.…`, the shared
 * module `vendor/nexkonten`) and of system mail (`mail.…`, `vendor/nexpost`).
 */

import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

import { kontenVariables } from '../vendor/nexkonten/konten'
import { ownLanguages } from '../vendor/nexsprachen/languages'
import { languageForModules, withModules } from '../vendor/nexsprachen/sprachen'
import kontenDe from '../vendor/nexkonten/konten.de.json'
import kontenEn from '../vendor/nexkonten/konten.en.json'
import kontenFr from '../vendor/nexkonten/konten.fr.json'
import kontenEs from '../vendor/nexkonten/konten.es.json'
import { postVariables } from '../vendor/nexpost/post'
import postDe from '../vendor/nexpost/post.de.json'
import postEn from '../vendor/nexpost/post.en.json'
import postFr from '../vendor/nexpost/post.fr.json'
import postEs from '../vendor/nexpost/post.es.json'
import { oidcVariables, oidcWording } from '../vendor/nexoidc/oidc'
import oidcDe from '../vendor/nexoidc/oidc.de.json'
import oidcEn from '../vendor/nexoidc/oidc.en.json'
import oidcEs from '../vendor/nexoidc/oidc.es.json'
import ownDe from './de.json'
import ownEn from './en.json'
import ownFr from './fr.json'
import ownEs from './es.json'
import oidcFr from './oidc.fr.json'
import uiEs from '../vendor/nexui/ui.es.json'
import geraeteEs from '../vendor/nexgeraete/geraete.es.json'
import immichEs from '../vendor/neximmich/immich.es.json'
import logEs from '../vendor/nexlog/log.es.json'
import mcpEs from '../vendor/nexmcp/mcp.es.json'
import schluesselEs from '../vendor/nexschluessel/schluessel.es.json'
import sicherungEs from '../vendor/nexsicherung/sicherung.es.json'
import sprachenEs from '../vendor/nexsprachen/sprachen.es.json'
import teilenEs from '../vendor/nexteilen/teilen.es.json'
import updatesEs from '../vendor/nexupdates/updates.es.json'
import verbindenEs from '../vendor/nexverbinden/verbinden.es.json'

type Texts = Record<string, unknown>

/** nextasks's own texts with the shared texts of sign-in, accounts and system mail. */
const en: Texts = { ...ownEn, ...oidcWording(oidcEn, { singleAccount: false, invitations: true }), ...kontenEn, ...postEn }
const de: Texts = { ...ownDe, ...oidcWording(oidcDe, { singleAccount: false, invitations: true }), ...kontenDe, ...postDe }
/**
 * The shared module has no French yet, so nextasks keeps the French words of the module next to its own, in the same
 * shape as `oidc.en.json` (as nexdiary does). When the module brings `oidc.fr.json` itself, this file goes to the module.
 */
const fr: Texts = { ...ownFr, ...oidcWording(oidcFr, { singleAccount: false, invitations: true }), ...kontenFr, ...postFr }
/** Spanish: the modules carry no table of it in their code, so their words come from here, laid over theirs the way an
 * operator's own language is (`_module`, sprachen 1.2.0). */
const es: Texts = {
  ...ownEs,
  ...oidcWording(oidcEs, { singleAccount: false, invitations: true }),
  ...kontenEs,
  ...postEs,
  _module: {
    ui: uiEs,
    geraete: geraeteEs,
    immich: immichEs,
    log: logEs,
    mcp: mcpEs,
    post: postEs.mail,
    schluessel: schluesselEs,
    sicherung: sicherungEs.sicherung,
    sprachen: sprachenEs,
    teilen: teilenEs,
    updates: updatesEs,
    verbinden: verbindenEs,
  },
}
/** What `{{app}}` stands for in the shared texts. */
export const APP_NAME = 'nextasks'

export const SHIPPED: Record<string, { name: string; texts: Texts }> = {
  en: { name: 'English', texts: en },
  de: { name: 'Deutsch', texts: de },
  fr: { name: 'Français', texts: fr },
  es: { name: 'Español', texts: es },
}

export type { LanguageOption } from '../vendor/nexsprachen/languages'

/** The built-in languages, code and name in itself, for the language menus (as the server's `AppConfig.built_in`). */
export const BUILT_IN = Object.entries(SHIPPED).map(([code, entry]) => ({ code, name: entry.name }))

/** The operator's own languages (the shared module sprachen, under `/api/locales`), asked for once per page load; the
 * card "Languages" makes the list be asked again after a change (`own.forget`). */
export const own = ownLanguages({ base: '/api/locales' })

const FALLBACK = 'en'
const STORAGE_KEY = 'nextasks.language'
const CODE = /^[a-z]{2,3}(?:-(?:[A-Z]{2}|[A-Z][a-z]{3}))?$/

/** Shipped texts first, the operator's file on top. False when there is nothing for this code at all. */
async function loadTexts(code: string): Promise<boolean> {
  const texts = await own.texts(code)
  if (texts) i18n.addResourceBundle(code, 'translation', texts, true, true)
  return code in SHIPPED || texts !== null
}

function storedLanguage(): string | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    return stored && CODE.test(stored) ? stored : null
  } catch {
    return null
  }
}

/** The first browser language nextasks ships (only the language part counts: `de-AT` is `de`). */
export function browserLanguage(): string {
  for (const wanted of navigator.languages ?? [navigator.language]) {
    const primary = wanted.toLowerCase().split(/[-_]/)[0]
    if (primary in SHIPPED) return primary
  }
  return FALLBACK
}

/** French counts none as one (`Intl.PluralRules`), and many texts for one say "une tâche" without the number: at none
 * they would claim there is one. There the text for several stands in, with its number ("0 tâches ouvertes"). */
export function withNone(code: string, texts: Texts): Texts {
  if (new Intl.PluralRules(code).select(0) !== 'one') return texts
  const filled: Texts = {}
  for (const [key, text] of Object.entries(texts)) {
    filled[key] = text && typeof text === 'object' ? withNone(code, text as Texts) : text
    const stem = key.endsWith('_one') ? key.slice(0, -'_one'.length) : null
    if (stem !== null && !String(text).includes('{{count}}') && !(`${stem}_zero` in texts)) filled[`${stem}_zero`] = texts[`${stem}_other`]
  }
  return filled
}

// The shipped languages at once, so the first picture is never raw keys; an added one follows from the server.
const first = storedLanguage() ?? browserLanguage()
i18n.use(initReactI18next).init({
  // Every shipped language, from the one list the menus read too: one offered there without its texts would show English.
  resources: Object.fromEntries(Object.entries(SHIPPED).map(([code, { texts }]) => [code, { translation: withNone(code, texts) }])),
  lng: first in SHIPPED ? first : FALLBACK,
  fallbackLng: FALLBACK,
  interpolation: { escapeValue: false, defaultVariables: { ...oidcVariables(APP_NAME), ...postVariables(APP_NAME), ...kontenVariables(APP_NAME) } },
  returnNull: false,
})
document.documentElement.lang = i18n.language
if (!(first in SHIPPED)) void changeLanguage(first, false)
else {
  // Before the first picture, for a language whose module words come from here (Spanish).
  languageForModules(first, SHIPPED[first].texts)
  void loadTexts(first).then(() => speakNow(first))
}

/** The page speaks `code`: first the modules get the operator's words of it (sprachen 1.1.0, ui 1.4.0: the file's
 * `_module` over their own tables, else their tables), then i18next; so whatever draws anew reads the new words. */
async function speakNow(code: string): Promise<void> {
  languageForModules(code, i18n.getResourceBundle(code, 'translation'))
  document.documentElement.lang = code
  await i18n.changeLanguage(code)
}

/** Switches the page to a language; false when nextasks has none by that code. */
export async function changeLanguage(code: string, remember = true): Promise<boolean> {
  if (!(await loadTexts(code))) return false
  if (remember) {
    try {
      localStorage.setItem(STORAGE_KEY, code)
    } catch {
      // Then the choice only holds until the next reload.
    }
  }
  await speakNow(code)
  return true
}

/** "As the browser" (the account's language left empty): this browser forgets its own choice and speaks its language. */
export async function followBrowser(): Promise<void> {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Nothing kept, nothing to forget.
  }
  await changeLanguage(browserLanguage(), false)
}

/** The English texts of nextasks, as i18next has them. */
export const ENGLISH: Texts = en

/** The English tables of every module that takes its words through `ownTexts` (ui 1.4.0, sprachen 1.1.0), by the
 * name the module gives there. Every such module belongs here: `nexsprachen.module.test.ts` looks through `vendor/`
 * and finds one that is missing. Loaded when needed (the card "Languages", tests), not with every start. */
export async function moduleTables(): Promise<Record<string, unknown>> {
  const [ui, geraete, immich, log, mcp, post, schluessel, sicherung, sprachen, teilen, updates, verbinden] = await Promise.all([
    import('../vendor/nexui/texts'),
    import('../vendor/nexgeraete/geraete'),
    import('../vendor/neximmich/immich'),
    import('../vendor/nexlog/log'),
    import('../vendor/nexmcp/mcp'),
    import('../vendor/nexpost/mailserver'),
    import('../vendor/nexschluessel/schluessel'),
    import('../vendor/nexsicherung/sicherung'),
    import('../vendor/nexsprachen/sprachen'),
    import('../vendor/nexteilen/teilen'),
    import('../vendor/nexupdates/updates'),
    import('../vendor/nexverbinden/verbinden'),
  ])
  return {
    ui: ui.NEXUI_TEXTS.en,
    geraete: geraete.DEVICE_TEXTS.en,
    immich: immich.IMMICH_TEXTS.en,
    log: log.LOG_TEXTS.en,
    mcp: mcp.MCP_TEXTS.en,
    post: post.POST_TEXTS.en,
    schluessel: schluessel.KEY_TEXTS.en,
    sicherung: sicherung.SICHERUNG_TEXTS.en,
    sprachen: sprachen.SPRACHEN_TEXTS.en,
    teilen: teilen.SHARE_TEXTS.en,
    updates: updates.UPDATES_TEXTS.en,
    verbinden: verbinden.VERBINDEN_TEXTS.en,
  }
}

/** The template the card "Languages" hands out: nextasks' English texts and, under `_module`, the words of every
 * module (sprachen 1.1.0). Before, an added language left the cards of the modules English. */
export async function englishTemplate(): Promise<Texts> {
  return withModules(en, await moduleTables())
}

export default i18n
