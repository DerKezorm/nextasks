// Vorlage nexkonten 1.4.0
/**
 * Every text of the konten module is in the app, in German and English, through the app's own i18n, and the screens
 * show the module's fields in the module's order. Copied once by the module's `tools/sync.py` to
 * `frontend/src/nexkonten.test.ts`; then the app's file. Fill in the places marked APP.
 *
 * The module's own tests check the wording files word for word against the blueprint; this test checks that the
 * app really loads them (merged into its resources, `{{app}}`, `{{setupTokenEnv}}` and `{{minimum}}` filled in
 * through kontenVariables) and that nothing in the app overrides them. Since 0.3.7 it shows the app's screens
 * (APP_RENDER) and checks that every field is found by exactly its label and that the profile saves with one button;
 * this needs `@testing-library/dom` among the app's devDependencies and vitest's `environment: 'jsdom'`. Since 1.0.0
 * all helpers stand in one section before the first block: a block taken over later needs only that section.
 *
 * nextasks shows its screens against its fake server (`test/fakeServer.ts`), the whole app at the screen's address.
 */
import { fireEvent, getAllByRole, getByLabelText, queryByRole } from '@testing-library/dom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

import App from './App'
import { APP_PAGES as SHOWN_PAGES } from './pages/settings/accountPages'
import { APP_CAPS as SHOWN_CAPS, APP_OWN_ACTIONS } from './pages/settings/accountList'
import { AuthProvider } from './state/auth'
import { FakeServer } from './test/fakeServer'
import {
  ACCOUNT_NAMESPACE,
  accountActions,
  BUTTONS,
  FIELDS,
  kontenVariables,
  MANAGE_DIALOG,
  MANAGE_GROUPS,
  NOT_ON_SELF,
  PAGES,
  pageOrder,
  passwordChanged,
  SCREENS,
  screenFields,
  suggestUsername,
} from './vendor/nexkonten/konten'
import type { AccountCaps, AccountField, ListedAccount, OwnAction } from './vendor/nexkonten/konten'
import de from './vendor/nexkonten/konten.de.json'
import en from './vendor/nexkonten/konten.en.json'
// APP: the app's i18n instance after its set-up (with the module's files merged into the resources and
// interpolation.defaultVariables: kontenVariables(APP_NAME)).
import i18n from './i18n'

// APP: the app's name as its container is called.
const APP_NAME = 'nextasks'
// APP: the fields each screen of the app shows, top to bottom, by the module's field names (screenFields).
const APP_SCREENS: Partial<Record<keyof typeof SCREENS, readonly string[]>> = {
  setup: SCREENS.setup,
  invite: SCREENS.invite,
  login: SCREENS.login,
  forgot: SCREENS.forgot,
  reset: SCREENS.reset,
  profile: SCREENS.profile,
}

// APP (since 0.3.6): the parts of the app's pages "Profile" and "Security", top to bottom, by the module's part names
// (PAGES), then the app's own parts (e.g. nexmail 'googleMicrosoft', nexnotes 'readingLinks', 'vault'), which always
// come after the module's.
const APP_PAGES: Record<keyof typeof PAGES, readonly string[]> = SHOWN_PAGES

/** A screen of the app shown in the document: the element that holds it, and how to take it away again. */
type Shown = { root: HTMLElement; unmount: () => void }

/** An account of the fake server that speaks German (its language wins over the page's once it is signed in). */
function world(): { server: FakeServer; robin: number; kim: number } {
  const server = new FakeServer()
  const robin = server.addAccount('Robin', { operator: true, language: 'de', password: 'A-long-enough-password' })
  const kim = server.addAccount('Kim', { language: 'de' })
  server.session = robin
  return { server, robin, kim }
}

/** Shows the whole app at an address against the fake server, waits until it has loaded, and gives the element the
 * test looks into (`pick`; the whole page without). */
async function show(server: FakeServer, at: string, pick?: (host: HTMLElement) => Element | null): Promise<Shown> {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('fetch', server.fetcher())
  localStorage.clear()
  const host = document.createElement('div')
  document.body.append(host)
  const react = createRoot(host)
  await act(async () =>
    react.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(AuthProvider, null, createElement(App)))),
  )
  // Until no answer is on its way (three quiet rounds), as the harness waits.
  let quiet = 0
  for (let round = 0; round < 1500 && quiet < 3; round++) {
    await act(async () => await new Promise((done) => setTimeout(done, 2)))
    quiet = server.pending === 0 ? quiet + 1 : 0
  }
  const root = (pick ? pick(host) : host) as HTMLElement | null
  if (!root) throw new Error(`nothing to show at ${at}`)
  return {
    root,
    unmount: () => {
      act(() => react.unmount())
      host.remove()
      vi.unstubAllGlobals()
    },
  }
}

const area = (name: string) => (host: HTMLElement) => host.querySelector(`[data-testid="settings-area-${name}"]`)

/** Signed out, with a mail server and the public address (so "Forgot your password?" sends a link). */
function signedOut(): FakeServer {
  const { server } = world()
  server.session = null
  server.settings.smtp_host = 'mail.example.com'
  server.settings.public_url = 'https://tasks.example.com'
  return server
}

/** An invitation into a space of Robin's, opened by somebody without an account. */
async function invitation(): Promise<Shown> {
  const { server, robin } = world()
  const family = server.addSpace('Familie', robin)
  const made = await server.handle('POST', `/api/app/1/spaces/${family}/invites`, {}, robin)
  const secret = String((made.body as { link: string }).link.split('/invite/')[1])
  server.session = null
  return show(server, `/invite/${secret}`)
}

// APP (since 0.3.7): for every screen of APP_SCREENS, show it in the document as the app does (its own components,
// the server answered by the app's test helpers, e.g. a stubbed fetch), wait until it has loaded, and give its root.
// `profile` is the page "Profile" of an account with a password. In German: the tests below switch to 'de' first.
const APP_RENDER: Partial<Record<keyof typeof SCREENS, () => Promise<Shown>>> = {
  setup: () => {
    const server = new FakeServer()
    server.needsSetup = true
    return show(server, '/setup')
  },
  invite: invitation,
  login: () => show(signedOut(), '/login'),
  forgot: () => show(signedOut(), '/forgot'),
  reset: () => show(signedOut(), '/reset/abcdefghijklmnopqrstuvwxyz'),
  profile: () => show(world().server, '/settings/profile', area('profile')),
}

// APP (since 0.3.8): the page "Security" of an account with a password, shown as the app does, like APP_RENDER.
const APP_PAGE_RENDER: { security?: () => Promise<Shown> } = {
  security: () => show(world().server, '/settings/security', area('security')),
}

// APP (since 0.3.8): the text keys of the buttons the app words itself, by their role in BUTTONS (e.g. signIn: the key
// of the button on the sign-in page), so that the test finds them too.
const APP_BUTTON_WORDS: Partial<Record<keyof typeof BUTTONS, string>> = {
  signIn: 'auth.login.submit',
  setupSubmit: 'auth.setup.submit',
  inviteSubmit: 'auth.invite.submit',
  resetSubmit: 'auth.reset.submit',
  signOut: 'me.signOut.button',
}

// APP (since 0.3.9): what the app's server can do for the operator in the account list (AccountCaps: rename, roles,
// emailRemove, resetLink, factorReset, signOut, unlink, blocking, remove, restore; e.g. nexmail without roles and
// blocking), and the app's own buttons and boxes in the dialog "Manage" at their places (OwnAction: storageLimit,
// handOver, "AI allowed"), exactly as the app passes them to accountActions.
const APP_CAPS: AccountCaps = SHOWN_CAPS
const APP_OWN: readonly OwnAction[] = APP_OWN_ACTIONS

// APP (since 0.3.9): the operator's account list, shown as the app does, like APP_RENDER: signed in as the operator,
// with at least two accounts, the operator's own first and another one last (with an address, an authenticator and a
// provider labelled 'Pocket ID'); the test opens "Manage" of the last row.
const APP_ACCOUNTS_RENDER: { list?: () => Promise<Shown> } = {
  list: () => {
    const { server, kim } = world()
    server.listed.set(kim, {
      email: 'kim@example.com',
      email_confirmed: true,
      two_factor: true,
      authenticator: true,
      spaces: 2,
      providers: [{ id: 7, slug: 'pocket-id', label: 'Pocket ID', managed: '' }],
    })
    return show(server, '/settings/accounts', (host) => host.querySelector('[data-testid="account-list"]'))
  },
}

describe('nextasks keeps the module\'s rules in its own answers', () => {
  it('takes nothing away from the list of 0.8.0: role, block, the second factor, signing out, providers, deleting', () => {
    expect(APP_CAPS).toMatchObject({ roles: true, blocking: true, factorReset: true, signOut: true, unlink: true, remove: true, resetLink: true })
    // Deleting keeps the account 30 days to bring back (konten 1.1.0, `capsOf`); after them it goes, its tasks stay.
    expect(APP_CAPS.restore).toBe(true)
  })
})

// --- Helpers (since 1.0.0 all here, before the first block) ---------------------------------------------------------
// Every block below uses only what stands above it: the APP_ places, the imports and these helpers. An app that takes
// over a block of a newer version later copies this whole section with it (and the imports the block names), never a
// part of another block (nexmail missed `said`, which stood in the block of 0.3.8 until 0.3.10).

type Tree = { [key: string]: string | Tree }

function leaves(tree: Tree, prefix = ''): [string, string][] {
  return Object.entries(tree).flatMap(([name, value]) => {
    const key = prefix ? `${prefix}.${name}` : name
    return typeof value === 'string' ? [[key, value] as [string, string]] : leaves(value, key)
  })
}

// Every value a text of the module asks for (since 0.3.10 also name, day and providers, the words of 0.3.9; since 1.1.0
// address, used, limit, things, variable, networks, proxy, proxies; since E34 thingsDative beside things; since E36 trusts). The
// module's own test tests/test_template_values.py turns red when a text asks for one this line does not give.
const values = { since: '01.12.2026', username: 'kim', email: 'kim@example.com', provider: 'Pocket ID', name: 'Kim', day: '25.11.2026', providers: 'Pocket ID, Entra', address: 'https://notes.example.com', used: '1 GB', limit: '5 GB', things: 'Notizen', thingsDative: 'Notizen', variable: 'NEXAPP_TRUSTED_PROXIES', networks: '0.0.0.0/0', proxy: '172.18.0.2', proxies: '172.18.0.0/16', trusts: 'Der Anbieter prüft den zweiten Faktor selbst' }
const fill: Record<string, string | number> = { ...kontenVariables(APP_NAME), ...values }
/** Plural keys (``days_one``, ``recoveryLeft_other``) are asked by their base with a count that picks them. */
const PLURAL = /_(one|other)$/
const COUNTS: Record<string, number> = { one: 1, other: 5 }

/** The texts of the elements ``aria-describedby`` names, one after the other. */
function description(field: HTMLElement): string {
  const ids = (field.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
  return ids.map((id) => field.ownerDocument.getElementById(id)?.textContent ?? '').join(' ')
}

/** The field of a screen, found by exactly its label (getByLabelText fails on none and on more than one). */
function labelled(root: HTMLElement, field: AccountField): HTMLElement {
  return getByLabelText(root, i18n.t(FIELDS[field].label))
}

async function shown(screen: keyof typeof SCREENS): Promise<Shown> {
  await i18n.changeLanguage('de')
  const render = APP_RENDER[screen]
  if (!render) throw new Error(`APP_RENDER.${screen} is missing`)
  return render()
}

/** What a button says: its text without the symbol (an `svg` has no text). */
function said(element: Element): string {
  return (element.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** Every account the tests ask accountActions about: the operator's own, another with everything, blocked, deleted. */
function sample(change: Partial<ListedAccount> = {}): ListedAccount {
  return {
    id: 2,
    username: 'kim',
    displayName: 'Kim',
    email: 'kim@example.com',
    emailConfirmed: true,
    operator: false,
    self: false,
    hasPassword: true,
    authenticator: true,
    passkeys: 1,
    providers: [{ id: 7, label: 'Pocket ID' }],
    blocked: false,
    lastSeenAt: null,
    ...change,
  }
}

/** The words of every button of BUTTONS as the app says them (the provider named 'Pocket ID'), the app's own too. */
function buttonWords(): Map<string, keyof typeof BUTTONS> {
  const words = new Map<string, keyof typeof BUTTONS>()
  for (const name of Object.keys(BUTTONS) as (keyof typeof BUTTONS)[]) {
    const own = APP_BUTTON_WORDS[name]
    const text = name.includes('.') ? i18n.t(name, { name: 'Pocket ID', provider: 'Pocket ID' }) : own && i18n.t(own)
    if (text && !words.has(text)) words.set(text, name)
  }
  for (const entry of APP_OWN) {
    if (entry.group !== 'rights' && !words.has(i18n.t(entry.label))) words.set(i18n.t(entry.label), entry.button)
  }
  return words
}

/** Checks kind and symbol of every button in an element whose words are a button of BUTTONS; gives how many. */
function checkButtons(root: HTMLElement, where: string): number {
  const words = buttonWords()
  let found = 0
  for (const element of Array.from(root.querySelectorAll<HTMLElement>('button, [role="button"], [data-kind]'))) {
    const name = words.get(said(element))
    if (!name) continue
    found += 1
    expect(element.getAttribute('data-kind'), `${where}: ${said(element)}`).toBe(BUTTONS[name].kind)
    expect(element.getAttribute('data-icon'), `${where}: ${said(element)}`).toBe(BUTTONS[name].icon)
  }
  return found
}

describe('the konten texts', () => {
  for (const [language, tree] of [['de', de], ['en', en]] as const) {
    it(`are all in the app in ${language}, word for word`, async () => {
      await i18n.changeLanguage(language)
      for (const [key, text] of leaves(tree as Tree)) {
        const plural = PLURAL.exec(key)
        const count = plural ? COUNTS[plural[1] ?? 'other'] : undefined
        const given: Record<string, string | number> = count === undefined ? { ...fill } : { ...fill, count }
        const expected = text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(given[name] ?? ''))
        const asked = plural ? key.replace(PLURAL, '') : key
        expect(i18n.t(asked, count === undefined ? values : { ...values, count }), key).toBe(expected)
      }
    })

    it(`keep the namespace account to the module in ${language}, no text of the app's own there (since 0.3.10)`, () => {
      const module = new Set(leaves(tree as Tree).map(([key]) => key))
      const data = (i18n.getDataByLanguage(language) ?? {}) as Record<string, Tree>
      for (const [namespace, resources] of Object.entries(data)) {
        const own = namespace === ACCOUNT_NAMESPACE ? resources : resources[ACCOUNT_NAMESPACE]
        if (own === undefined || typeof own === 'string') continue
        const extra = leaves(own, ACCOUNT_NAMESPACE).map(([key]) => key).filter((key) => !module.has(key))
        expect(extra, `${namespace}: the app's own keys under ${ACCOUNT_NAMESPACE}`).toEqual([])
      }
    })
  }
})

describe('the konten screens', () => {
  it('show the fields of the module in its order', () => {
    for (const [screen, fields] of Object.entries(APP_SCREENS)) {
      expect(fields, screen).toEqual(screenFields(screen as keyof typeof SCREENS).map((entry) => entry.field))
    }
  })

  it('suggest the username the server would', () => {
    expect(suggestUsername('Max Müller')).toBe('max-mueller')
  })
})

describe('the konten pages (since 0.3.6)', () => {
  it("show the module's parts first, in its order, and the app's own after them", () => {
    for (const page of Object.keys(PAGES) as (keyof typeof PAGES)[]) {
      const module = pageOrder(page)
      const shown = APP_PAGES[page]
      expect(shown.slice(0, module.length), page).toEqual(module)
      for (const own of shown.slice(module.length)) expect(module, `${page}: ${own}`).not.toContain(own)
    }
  })

  it("title every part with the module's texts", async () => {
    await i18n.changeLanguage('de')
    expect(i18n.t('account.sessions')).toBe('Angemeldete Geräte')
    expect(i18n.t('account.signOutEverywhere')).toBe('Überall sonst abmelden')
    expect(i18n.t('account.stateOff')).toBe('Aus')
    expect(i18n.t('account.pictureUpload')).toBe('Profilbild hochladen')
    for (const page of Object.values(PAGES)) {
      for (const part of page.parts) {
        const rules = 'rules' in part ? [part.rules] : []
        for (const key of [part.title, ...part.buttons, ...rules]) expect(i18n.exists(key), key).toBe(true)
      }
    }
    expect(i18n.t(PAGES.profile.saveButton)).toBe('Speichern')
  })
})

describe('the konten fields (since 0.3.7)', () => {
  for (const screen of Object.keys(APP_SCREENS) as (keyof typeof SCREENS)[]) {
    it(`${screen}: every field is found by exactly its label, its hints by aria-describedby`, async () => {
      const { root, unmount } = await shown(screen)
      try {
        for (const spec of screenFields(screen)) {
          const label = i18n.t(spec.label)
          const field = getByLabelText(root, label)
          const own = field.getAttribute('aria-label')
          expect(own === null || own === label, `${screen}.${spec.field}: aria-label`).toBe(true)
          const said = description(field)
          for (const hint of spec.hints) expect(said, `${screen}.${spec.field}: ${hint}`).toContain(i18n.t(hint))
        }
      } finally {
        unmount()
      }
    })
  }
})

describe('the profile saves with one button (since 0.3.7)', () => {
  it('has exactly one "Save" for display name, username and email', async () => {
    const { root, unmount } = await shown('profile')
    try {
      const fields = PAGES.profile.saveFields.map((field) => labelled(root, field))
      // The card: the closest element holding all three fields.
      let card: HTMLElement = fields[0] ?? root
      while (!fields.every((field) => card.contains(field)) && card.parentElement) card = card.parentElement
      expect(getAllByRole(card, 'button', { name: i18n.t(PAGES.profile.saveButton) })).toHaveLength(1)
    } finally {
      unmount()
    }
  })

  it('saves nothing when a field is changed and left', async () => {
    const { root, unmount } = await shown('profile')
    const sent = vi.spyOn(globalThis, 'fetch')
    try {
      for (const field of PAGES.profile.saveFields) {
        const input = labelled(root, field)
        fireEvent.focus(input)
        fireEvent.change(input, { target: { value: field === 'email' ? 'neu@example.com' : 'neu' } })
        fireEvent.focusOut(input)
        fireEvent.blur(input)
      }
      await new Promise((done) => setTimeout(done, 50))
      const writes = sent.mock.calls.filter(([input, init]) => {
        const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
        return method.toUpperCase() !== 'GET'
      })
      expect(writes).toEqual([])
    } finally {
      sent.mockRestore()
      unmount()
    }
  })
})

describe('every button of the account pages has its kind and symbol (since 0.3.8)', () => {
  const screens: [string, (() => Promise<Shown>) | undefined][] = [
    ...(Object.keys(APP_SCREENS) as (keyof typeof SCREENS)[]).map((screen) => [screen, APP_RENDER[screen]] as [string, (() => Promise<Shown>) | undefined]),
    ['security', APP_PAGE_RENDER.security],
  ]
  for (const [screen, render] of screens) {
    it(`${screen}: kind and symbol as BUTTONS says, no button without them`, async () => {
      if (!render) throw new Error(`no render for ${screen}`)
      await i18n.changeLanguage('de')
      const { root, unmount } = await render()
      try {
        const words = new Map<string, keyof typeof BUTTONS>()
        for (const name of Object.keys(BUTTONS) as (keyof typeof BUTTONS)[]) {
          const own = APP_BUTTON_WORDS[name]
          const text = name.includes('.') ? i18n.t(name, { name: 'Pocket ID', provider: 'Pocket ID' }) : own && i18n.t(own)
          if (text && !words.has(text)) words.set(text, name)
        }
        let found = 0
        for (const element of Array.from(root.querySelectorAll<HTMLElement>('button, [role="button"], [data-kind]'))) {
          const name = words.get(said(element))
          if (!name) continue
          found += 1
          const spec = BUTTONS[name]
          expect(element.getAttribute('data-kind'), `${screen}: ${said(element)}`).toBe(spec.kind)
          expect(element.getAttribute('data-icon'), `${screen}: ${said(element)}`).toBe(spec.icon)
        }
        expect(found, `${screen}: no button of BUTTONS found`).toBeGreaterThan(0)
      } finally {
        unmount()
      }
    })
  }
})

describe('the box Password says when it was changed last (since 0.3.10)', () => {
  it('shows "Last changed on …" or that it is not known, on the page "Security"', async () => {
    const render = APP_PAGE_RENDER.security
    if (!render) throw new Error('APP_PAGE_RENDER.security is missing')
    await i18n.changeLanguage('de')
    const { root, unmount } = await render()
    try {
      const text = (root.textContent ?? '').replace(/\s+/g, ' ')
      const known = i18n.t(passwordChanged('x').text, { day: '' }).trim()
      const unknown = i18n.t(passwordChanged(null).text)
      expect(text.includes(known) || text.includes(unknown), `"${known}" or "${unknown}"`).toBe(true)
    } finally {
      unmount()
    }
  })
})

describe('the account list and its dialog "Manage" (since 0.3.9)', () => {
  it('never offers on the own account what belongs in the profile', () => {
    for (const row of [sample({ self: true, operator: true }), sample({ self: true, operator: true, blocked: true })]) {
      const names = accountActions(row, APP_CAPS, APP_OWN).map((action) => action.name.split(':')[0])
      for (const forbidden of NOT_ON_SELF) expect(names, forbidden).not.toContain(forbidden)
      for (const entry of APP_OWN) if (entry.notSelf) expect(names, entry.name).not.toContain(entry.name)
    }
  })

  it("takes every button of the dialog, the app's own too, with its kind and symbol from BUTTONS", () => {
    const rows = [sample(), sample({ blocked: true, operator: true }), sample({ deletedAt: '2026-11-25T10:00:00Z', purgeAt: '2026-12-25T10:00:00Z' })]
    for (const row of rows) {
      for (const action of accountActions(row, APP_CAPS, APP_OWN)) {
        if (action.type !== 'button') continue
        expect(action.button in BUTTONS, action.name).toBe(true)
        expect([action.kind, action.icon], action.name).toEqual([BUTTONS[action.button].kind, BUTTONS[action.button].icon])
      }
    }
  })

  it('shows one row per account with "Manage", and the dialog with its groups in order, every button as BUTTONS says', async () => {
    const render = APP_ACCOUNTS_RENDER.list
    if (!render) throw new Error('APP_ACCOUNTS_RENDER.list is missing')
    await i18n.changeLanguage('de')
    const { root, unmount } = await render()
    try {
      expect(checkButtons(root, 'list'), 'list: no button of BUTTONS found').toBeGreaterThan(0)
      const manage = Array.from(root.querySelectorAll<HTMLElement>('button')).filter((button) => said(button) === i18n.t('account.manage'))
      expect(manage.length, 'one "Verwalten" per account').toBeGreaterThan(1)
      fireEvent.click(manage[manage.length - 1] as HTMLElement)
      await new Promise((done) => setTimeout(done, 50))
      const title = i18n.t('account.manageTitle', { name: '' }).trim()
      const dialog = getAllByRole(document.body, 'dialog').find((element) => (element.textContent ?? '').includes(title))
      if (!dialog) throw new Error('the dialog "Manage" did not open')
      expect(checkButtons(dialog, 'manage'), 'manage: no button of BUTTONS found').toBeGreaterThan(0)
      const titles = MANAGE_GROUPS.map((group) => i18n.t(MANAGE_DIALOG.groups[group].title))
      const shown = Array.from(dialog.querySelectorAll('h3'))
        .map((heading) => heading.textContent ?? '')
        .filter((text) => titles.includes(text))
      expect(shown.length, 'the dialog shows its groups').toBeGreaterThan(0)
      expect(shown, 'groups in their order').toEqual(titles.filter((text) => shown.includes(text)))
      expect(queryByRole(dialog, 'menu'), 'no menu in the dialog').toBeNull()
    } finally {
      unmount()
    }
  })
})
