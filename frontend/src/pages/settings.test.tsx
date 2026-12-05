// The sidebar and the settings as nexnotes', against the fake server: "+ New task" and the search under the logo, the
// account with the way to the settings at the foot (chosen while they are open), no account menu, no light/dark or
// keys button there; the settings in areas under `/settings/<area>` with the groups "My account" and, for the
// operator only, "Server"; the addresses of before lead to their area; the width of the sidebar is dragged and kept.
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { forgetPrefs } from '../lib/devicePref'
import { smallWorld } from '../test/fakeServer'
import { button, choose, click, mount, press, settle, submit, type, unmount, where } from '../test/harness'
import { areaText, NEXUI_TEXTS } from '../vendor/nexui'

afterEach(async () => {
  await unmount()
  forgetPrefs()
})

const sidebar = (page: HTMLElement) => page.querySelector('aside[data-testid="sidebar"]') as HTMLElement

describe('the sidebar', () => {
  it('has "+ New task" and the search under the logo, and the page head neither', async () => {
    const { server, home } = smallWorld()
    const page = await mount(server, `/lists/${home}`)
    const places = sidebar(page).querySelector('[data-testid="sidebar-places"]')!
    expect(places.firstElementChild?.querySelector('[data-testid="new-reminder"]')?.textContent).toBe('New task')
    const search = places.querySelector('[data-testid="sidebar-search"]')!
    expect(search.getAttribute('href')).toBe('/search')
    expect(search.querySelector('[data-testid="search-key"]')?.textContent).toBe('Ctrl K')
    const head = page.querySelector('main header')!
    expect(head.querySelector('a[href="/search"]')).toBeNull()
    expect(head.querySelector('[data-testid="new-reminder"]')).toBeNull()
    // The button makes the task where the page's old button did: in the list shown.
    await click(sidebar(page).querySelector('[data-testid="new-reminder"]'))
    expect(where.path).toContain('reminder=new')
    expect(page.querySelector('[data-testid="detail"]')?.getAttribute('data-draft')).toBe('true')
  })

  it('ends with the account and the way to the settings, chosen while they are open, without menu, theme or keys', async () => {
    const { server } = smallWorld()
    const page = await mount(server, '/today')
    const foot = sidebar(page).querySelector('[data-testid="sidebar-account"]')!
    expect(foot.getAttribute('href')).toBe('/settings')
    // Only the name shows; the gear says settings, the word stays for screen readers and the tooltip.
    expect(foot.querySelector('span.truncate')?.textContent).toBe('Robin')
    expect(foot.textContent).not.toContain('Settings')
    expect(foot.getAttribute('aria-label')).toBe('Robin · Settings')
    expect(foot.getAttribute('title')).toBe('Robin · Settings')
    expect(foot.className).not.toContain('nt-chosen')
    expect(button(page, 'Account of Robin')).toBeUndefined()
    expect(sidebar(page).querySelector('[role="radiogroup"], [aria-label="Keyboard shortcuts"]')).toBeNull()
    await click(foot)
    expect(where.path).toBe('/settings')
    expect(sidebar(page).querySelector('[data-testid="sidebar-account"]')?.className).toContain('nt-chosen')
    await click(page.querySelector('[data-testid="settings-nav-appearance"]'))
    expect(where.path).toBe('/settings/appearance')
    expect(sidebar(page).querySelector('[data-testid="sidebar-account"]')?.className).toContain('nt-chosen')
  })

  it('is as wide as one sets it with the keys, kept for the account on this device, a double click back to 260', async () => {
    const { server, robin } = smallWorld()
    const page = await mount(server, '/today')
    const handle = page.querySelector('[data-testid="column-handle-sidebar"]')!
    expect(handle.getAttribute('aria-valuenow')).toBe('260')
    expect([handle.getAttribute('aria-valuemin'), handle.getAttribute('aria-valuemax')]).toEqual(['200', '440'])
    await press(handle, 'ArrowRight')
    expect(sidebar(page).style.width).toBe('276px')
    expect(localStorage.getItem(`nextasks.column.sidebar.${robin}`)).toBe('276')
    await press(handle, 'End')
    expect(handle.getAttribute('aria-valuenow')).toBe('440')
    await press(handle, 'Home')
    expect(handle.getAttribute('aria-valuenow')).toBe('200')
    await act(async () => void handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    await settle()
    expect(sidebar(page).style.width).toBe('260px')
    expect(localStorage.getItem(`nextasks.column.sidebar.${robin}`)).toBeNull()
  })
})

describe('the settings', () => {
  it('show the operator both groups and "About nextasks" apart at the end', async () => {
    const { server } = smallWorld()
    const page = await mount(server, '/settings')
    const nav = page.querySelector('[data-testid="settings-nav"]')!
    expect(nav.textContent).toContain('Robin')
    expect([...nav.querySelectorAll('p[id^="settings-group-"]')].map((head) => head.textContent)).toEqual(['My account', 'Server'])
    expect([...nav.querySelectorAll('ul a')].map((entry) => entry.textContent)).toEqual([
      'Profile',
      'Security',
      'Appearance',
      'Notifications',
      'Connections',
      'General',
      'Connections',
      'Sign-in',
      'Mail',
      'Storage and backups',
      'Accounts',
      'Log',
    ])
    expect(nav.querySelector('[data-testid="settings-nav-about"]')?.textContent).toBe('About nextasks')
    expect(nav.querySelector('[data-testid="settings-nav-profile"]')?.getAttribute('aria-current')).toBe('page')
  })

  it('show a member only "My account", and lead a server address to the profile', async () => {
    const { server, alex } = smallWorld()
    server.session = alex
    const page = await mount(server, '/settings/general')
    expect(where.path).toBe('/settings')
    const nav = page.querySelector('[data-testid="settings-nav"]')!
    expect([...nav.querySelectorAll('p[id^="settings-group-"]')].map((head) => head.textContent)).toEqual(['My account'])
    expect(nav.querySelector('[data-testid="settings-nav-general"]')).toBeNull()
    expect([...nav.querySelectorAll('[data-testid^="settings-nav-"]')].map((entry) => entry.getAttribute('data-testid')?.slice('settings-nav-'.length))).toEqual([
      'profile',
      'security',
      'appearance',
      'notifications',
      'connections',
      'about',
    ])
    for (const area of ['server-connections', 'sign-in', 'mail', 'storage', 'accounts', 'log']) {
      await unmount()
      await mount(server, `/settings/${area}`)
      expect(where.path).toBe('/settings')
    }
  })

  it('lead the addresses of before to their area', async () => {
    const { server } = smallWorld()
    const cases: [string, string][] = [
      ['/account', '/settings/profile'],
      ['/account?tab=notifications', '/settings/notifications'],
      ['/account?tab=connections', '/settings/connections'],
      ['/account?linked=pocket', '/settings/security?linked=pocket'],
      ['/about', '/settings/about'],
      ['/settings?tab=looks', '/settings/appearance'],
      ['/settings?tab=general', '/settings/appearance'],
      ['/settings?tab=server&sub=backups', '/settings/storage'],
      // The iPhone app and the API are switches of "Schnittstellen", under Server › Connections since E67.
      ['/settings?tab=server&sub=app', '/settings/server-connections'],
      ['/settings?tab=server&sub=api', '/settings/server-connections'],
    ]
    for (const [before, now] of cases) {
      await mount(server, before)
      expect(where.path).toBe(now)
      await unmount()
    }
  })

  it('have the profile with name, role, the language for every device, and "Sign out" at its end', async () => {
    const { server, robin } = smallWorld()
    const page = await mount(server, '/settings/profile')
    const area = page.querySelector('[data-testid="settings-area-profile"]')!
    expect(area.querySelector('h1')?.textContent).toBe('Profile')
    expect(area.querySelector('#profile')?.textContent).toContain('Role: Operator')
    expect(area.querySelector('#profile')?.textContent).toContain('Applies on all your devices and to mails to you.')
    const language = area.querySelector('[data-testid="language-select"]') as HTMLSelectElement
    expect(language.options[0].textContent).toBe('As the browser')
    await choose(language, 'de')
    expect(server.accounts.get(robin)?.language).toBe('de')
    const cards = [...area.querySelectorAll('section[id]')].map((card) => card.id)
    expect(cards.at(-1)).toBe('sign-out')
    await click(area.querySelector('[data-testid="sign-out"]'))
    expect(server.session).toBeNull()
    expect(where.path).toMatch(/^\/login/)
  })

  it('say that the profile is saved in the green notice of the shared kit, as nexnotes now', async () => {
    // Display name, username and address save with one button (konten 0.3.7); the profile is the module's page, built
    // from the kit, whose success is its notice in the tone "ok" (nexnotes' profile since the module).
    const { server } = smallWorld()
    const page = await mount(server, '/settings/profile')
    const area = page.querySelector('[data-testid="settings-area-profile"]')!
    const name = area.querySelector('input[autocomplete="name"]')
    await type(name, 'Robin R.')
    await submit(name!.closest('form'))
    const saved = area.querySelector('[role="status"]') as HTMLElement
    expect(saved.textContent).toBe('Profile saved.')
    expect(saved.className).toContain('var(--nexui-ok)')
  })

  it('put light, dark and system under Appearance, with the keys there too', async () => {
    const { server } = smallWorld()
    const page = await mount(server, '/settings/appearance')
    // "Aussehen" first (konten 1.1.0 `AppearanceCard`), kept at the account on every device.
    const looks = page.querySelector('[data-card="appearance"]')!
    expect(page.querySelector('[data-card]')).toBe(looks)
    expect([...looks.querySelectorAll('[role="radio"]')].map((choice) => choice.textContent)).toEqual(['Light', 'Dark', 'As the system'])
    await click(button(looks, 'Light'))
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    await settle()
    expect(server.requests.some((r) => r.method === 'PUT' && r.path === '/api/me/theme')).toBe(true)
    await click(button(looks, 'Dark'))
    expect(document.documentElement.getAttribute('data-theme')).toBeNull()
    await click(page.querySelector('[data-testid="keys-open"]'))
    expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Keyboard shortcuts')
  })

  it('draw every switch as a box in a row, never a sliding switch', async () => {
    const { server } = smallWorld()
    // Every switch a box to tick in a row with its label (`CheckboxRow`), none a sliding switch (ui 1.1.0, E11), under
    // General and under Server › Connections (E67).
    let page = await mount(server, '/settings/server-connections')
    let switches = [...page.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]
    expect(switches.length).toBeGreaterThan(3)
    expect(switches.every((entry) => !!entry.id && page.querySelector(`label[for="${entry.id}"]`) !== null)).toBe(true)
    expect(page.querySelector('[role="switch"], .nt-switch')).toBeNull()
    await unmount()
    page = await mount(server, '/settings/general')
    switches = [...page.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]
    expect(switches.length).toBeGreaterThan(1)
    expect(switches.every((entry) => !!entry.id && page.querySelector(`label[for="${entry.id}"]`) !== null)).toBe(true)
    expect(page.querySelector('[role="switch"], .nt-switch')).toBeNull()
    // The cards in the plan's order: limits, features for all accounts, languages; the interfaces and the other nex apps
    // stand under Server › Connections (E67).
    expect([...page.querySelectorAll('[data-card]')].map((card) => card.getAttribute('data-card'))).toEqual(['limits', 'features', 'languages'])
    // The line under the title names exactly these cards, in this order (ui 1.1.3, U-3): no Web Push in nextasks.
    expect(page.querySelector('[data-testid="settings-area-general"] p')?.textContent).toBe('Limits, features for every account and added languages.')
    // The words as the plan and nexnotes write them (E39, E48): the same sentence on every server's features card.
    expect(page.querySelector('[data-card="features"]')?.textContent).toContain('What every account may use on this server.')
    expect([...page.querySelectorAll('[data-card="limits"] label')].map((label) => label.textContent)).toContain('Largest file per attachment (MB)')
  })
})

describe('Server › General when the server stumbles', () => {
  const cards = (page: HTMLElement) => [...page.querySelectorAll('[data-card]')].map((card) => card.getAttribute('data-card'))

  it('says the settings could not be read, keeps the languages and loads them again with "Try again"', async () => {
    const { server } = smallWorld()
    server.fail('GET /api/settings', 500, 'internal_error')
    const page = await mount(server, '/settings/general')
    const problem = page.querySelector('[data-testid="server-load-problem"]')
    expect(problem?.textContent).toContain("The server's settings could not be loaded.")
    expect(cards(page)).toEqual(['languages'])
    await click(page.querySelector('[data-testid="server-load-retry"]'))
    expect(page.querySelector('[data-testid="server-load-problem"]')).toBeNull()
    expect(cards(page)).toEqual(['limits', 'features', 'languages'])
  })

  it('keeps a refused limit in its field and says so under its own card only', async () => {
    const { server } = smallWorld()
    const page = await mount(server, '/settings/general')
    const field = page.querySelector('[data-testid="limits-upload-max"] input, input[data-testid="limits-upload-max"]') as HTMLInputElement
    await type(field, '30')
    server.fail('PUT /api/settings', 500, 'internal_error')
    await submit(field)
    expect(field.value).toBe('30')
    expect(page.querySelector('[data-card="limits"] [role="alert"]')).not.toBeNull()
    expect(page.querySelector('[data-card="features"] [role="alert"]')).toBeNull()
    // Sent again it is saved, and the field shows the server's value.
    await submit(field)
    expect(field.value).toBe('30')
    expect(page.querySelector('[data-card="limits"] [role="alert"]')).toBeNull()
    expect(page.querySelector('[data-card="limits"] [role="status"]')?.textContent).toBeTruthy()
  })
})

describe('Server › Connections (E67)', () => {
  const cards = (page: HTMLElement) => [...page.querySelectorAll('[data-card]')].map((card) => card.getAttribute('data-card'))

  it('holds "Other nex apps", "Immich", then "Interfaces" with every switch of both, under the title and line of the kit', async () => {
    const { server } = smallWorld()
    const page = await mount(server, '/settings/server-connections')
    const area = page.querySelector('[data-testid="settings-area-server-connections"]') as HTMLElement
    expect(cards(page)).toEqual(['nex-apps', 'immich', 'interfaces'])
    const kit = areaText(NEXUI_TEXTS.en, 'server-connections', { app: 'nextasks' })!
    expect(area.querySelector('h1')?.textContent).toBe(kit.title)
    expect(kit.title).toBe('Connections')
    expect(area.textContent).toContain(kit.text)
    expect(page.querySelector('[data-testid="settings-nav-server-connections"]')?.getAttribute('aria-current')).toBe('page')
    // The switches of both cards, each a box to tick with its label: the other nex apps, the local network, the API,
    // MCP (with its settings after it), the iPhone app.
    const labelled = (name: string) => [...area.querySelectorAll('label')].find((label) => label.textContent?.startsWith(name))
    for (const name of ['Connections with other nex apps', 'Connections into the local network', 'Programming interface (API) for members', 'MCP access', 'Allow the iPhone app']) {
      const label = labelled(name)
      expect(label, name).toBeDefined()
      expect((document.getElementById(label!.htmlFor) as HTMLInputElement | null)?.type, name).toBe('checkbox')
    }
    expect(area.querySelectorAll('input[type="checkbox"]').length).toBeGreaterThanOrEqual(5)
  })

  it('is where the anchors of the cards under General lead, the anchor kept, for the operator only', async () => {
    const { server, alex } = smallWorld()
    for (const anchor of ['#nex-apps', '#interfaces']) {
      const page = await mount(server, `/settings/general${anchor}`)
      expect(where.path + where.hash).toBe(`/settings/server-connections${anchor}`)
      expect(cards(page)).toEqual(['nex-apps', 'immich', 'interfaces'])
      await unmount()
    }
    // A member lands on the profile, as for every server area.
    server.session = alex
    await mount(server, '/settings/general#nex-apps')
    expect(where.path).toBe('/settings')
  })

  it('took both cards out of General, which keeps the rest', async () => {
    const { server } = smallWorld()
    const page = await mount(server, '/settings/general#limits')
    expect(where.path + where.hash).toBe('/settings/general#limits')
    expect(cards(page)).toEqual(['limits', 'features', 'languages'])
    expect(page.querySelector('[data-testid="interfaces-card"]')).toBeNull()
    const area = page.querySelector('[data-testid="settings-area-general"]')!.textContent
    expect(area).not.toContain('Connections with other nex apps')
    expect(area).not.toContain('MCP access')
  })
})

describe('the ways that must stay', () => {
  it('let an account that still has to set up its second factor sign out on the one page open to it', async () => {
    const { server, robin } = smallWorld()
    server.accounts.get(robin)!.setupRequired = true
    const page = await mount(server, '/today')
    expect(where.path).toBe('/settings/security')
    expect(page.querySelector('[data-card="sign-out"]')).not.toBeNull()
  })

  it('keep "New space" when every space is hidden, and only then in the head of the hidden ones', async () => {
    const { server, robin } = smallWorld()
    const mine = [...server.rows.values()].filter((r) => r.kind === 'space' && server.member(r.id, robin)).map((r) => r.id)
    server.addPref('space_pref', mine[0], robin, { hidden: true })
    let page = await mount(server, '/today')
    expect(page.querySelector('[data-testid="new-space-hidden"]')).toBeNull()
    await unmount()
    for (const id of mine.slice(1)) server.addPref('space_pref', id, robin, { hidden: true })
    page = await mount(server, '/today')
    expect(page.querySelector('[data-testid="new-space-hidden"]')?.getAttribute('aria-label')).toBe('New space')
  })

  it('show "New space" under the spaces without pointer or menu, and open its dialog with a click (B22)', async () => {
    const { server } = smallWorld()
    const page = await mount(server, '/today')
    const sidebar = page.querySelector('[data-testid="sidebar"]')!
    const entry = [...sidebar.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'New space')
    expect(entry).toBeDefined()
    expect(entry!.closest('[role="menu"], [hidden]')).toBeNull()
    expect(entry!.className).not.toMatch(/opacity-0|(^|\s)hidden(\s|$)/)
    // It stands under the spaces, after the last of them.
    const spaces = sidebar.querySelector('[data-testid="spaces"]')!
    expect(spaces.compareDocumentPosition(entry!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(page.ownerDocument.querySelector('[role="dialog"]')).toBeNull()
    await click(entry)
    expect(page.ownerDocument.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('New space')
  })
})

describe('the box Passkeys', () => {
  function browserWithPasskeys(): void {
    vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {})
    Object.defineProperty(navigator, 'credentials', { value: { create: () => undefined, get: () => undefined }, configurable: true })
  }
  afterEach(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'credentials')
  })

  it('writes a moment in the one form of all apps, in the account\'s own time zone (E65, E14)', async () => {
    const { server, robin } = smallWorld()
    server.accounts.get(robin)!.timezone = 'Asia/Tokyo'
    server.otherSessions = [{ uid: 'phone', kind: 'browser', label: 'Safari on iPhone', address: '192.0.2.7', created_at: '2026-01-15T03:05:00.000Z', last_seen_at: '2026-01-15T03:05:00.000Z', current: false, device: false }]
    const page = await mount(server, '/settings/security')
    const box = page.querySelector('[data-testid="sessions"]')!.textContent
    expect(box).toContain('Safari on iPhone')
    // The module's box (konten 1.4.0) with nextasks' own moment, and where it signed in from after it.
    expect(box).toContain('15/01/2026, 12:05 · 192.0.2.7')
  })

  it('asks before "Sign out everywhere else", in the module\'s box (konten 1.4.0)', async () => {
    const { server } = smallWorld()
    server.otherSessions = [{ uid: 'phone', kind: 'browser', label: 'Safari on iPhone', address: '', created_at: '2026-01-15T03:05:00.000Z', last_seen_at: '2026-01-15T03:05:00.000Z', current: false, device: false }]
    const page = await mount(server, '/settings/security')
    await click(page.querySelector('[data-testid="sign-out-everywhere"]'))
    expect(server.otherSessions).toHaveLength(1)
    const dialog = document.querySelector('[data-testid="sign-out-everywhere-dialog"]') as HTMLElement
    await click(button(dialog, 'Sign out everywhere else'))
    await settle()
    expect(server.otherSessions).toHaveLength(0)
    expect(document.querySelector('[data-testid="sign-out-everywhere-dialog"]')).toBeNull()
    expect((page.querySelector('[data-testid="sign-out-everywhere"]') as HTMLButtonElement).disabled).toBe(true)
  })

  it('offers "Add a passkey" where the server can add one', async () => {
    browserWithPasskeys()
    const { server } = smallWorld()
    const page = await mount(server, '/settings/security')
    const box = page.querySelector('[data-testid="passkeys"]') as HTMLElement
    expect(box.querySelector('[data-testid="passkey-add"]')).not.toBeNull()
    expect(box.querySelector('[data-testid="passkey-needs-address"]')).toBeNull()
  })

  it('stand on the page that asks for the second factor, "Add a passkey" with it (konten 1.4.0)', async () => {
    browserWithPasskeys()
    const { server, robin } = smallWorld()
    server.accounts.get(robin)!.setupRequired = true
    let page = await mount(server, '/today')
    expect(where.path).toBe('/settings/security')
    let box = page.querySelector('[data-testid="passkeys"]') as HTMLElement
    expect(box.querySelector('[data-testid="passkey-add"]')).not.toBeNull()
    await unmount()

    // An account only at a provider that does not check the second factor: no app, the passkey is its way.
    Object.assign(server.accounts.get(robin)!, { setupRequired: false, viaProvider: true, factorState: 'required' })
    page = await mount(server, '/settings/security')
    expect(page.querySelector('[data-testid="factor-at-provider"]')?.textContent).toBe('The operator requires a second factor here: add a passkey.')
    expect(page.querySelector('[data-testid="totp-setup"]')).toBeNull()
    box = page.querySelector('[data-testid="passkeys"]') as HTMLElement
    expect(box.querySelector('[data-testid="passkey-add"]')).not.toBeNull()
  })

  it('gives an account with a passkey alone its recovery codes and new ones (konten 1.4.0)', async () => {
    const { server } = smallWorld()
    server.ownFactor = { passkeys: 1, recoveryLeft: 9 }
    const page = await mount(server, '/settings/security')
    const box = page.querySelector('[data-testid="recovery-part"]') as HTMLElement
    expect(box.textContent).toContain('9')
    expect(box.querySelector('[data-testid="recovery-codes-new"]')).not.toBeNull()
  })

  it('tells the operator where the public address goes, instead of a button it cannot keep (E49)', async () => {
    browserWithPasskeys()
    const { server } = smallWorld()
    server.passkeysCanAdd = false
    const page = await mount(server, '/settings/security')
    const box = page.querySelector('[data-testid="passkeys"]') as HTMLElement
    expect(box.querySelector('[data-testid="passkey-add"]')).toBeNull()
    const note = box.querySelector('[data-testid="passkey-needs-address"]') as HTMLElement
    expect(note.querySelector('a')?.getAttribute('href')).toBe('/settings/sign-in')
    expect(note.querySelector('a')?.textContent).toBe('Server › Sign-in')
  })
})

describe('Server › General › Languages', () => {
  async function chooseFile(page: HTMLElement, file: File): Promise<void> {
    const input = page.querySelector('[data-testid="language-upload-file"]') as HTMLInputElement
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
    await settle()
  }

  it('is the card of the shared module, and a language added shows in the profile', async () => {
    const { server } = smallWorld()
    let page = await mount(server, '/settings/general')
    const card = page.querySelector('[data-card="languages"]') as HTMLElement
    expect(card.querySelector('[data-testid="languages-card"], [data-testid="language-built-in-de"]')).not.toBeNull()
    expect(card.querySelector('[data-testid="language-built-in-en"]')).not.toBeNull()
    expect(card.querySelector('[data-testid="language-template"]')?.getAttribute('data-icon')).toBe('Download')
    await type(card.querySelector('[data-testid="language-code"]'), 'nl')
    await chooseFile(page, new File([JSON.stringify({ _meta: { name: 'Nederlands' }, common: { save: 'Opslaan' } })], 'nl.json', { type: 'application/json' }))
    // Sent as every change of nextasks, with the tab's name.
    expect(server.locales.get('nl')?.name).toBe('Nederlands')
    expect(server.localeClients).toHaveLength(1)
    expect(server.localeClients[0]).not.toBe('')
    expect(page.querySelector('[data-testid="language-nl"]')).not.toBeNull()
    await unmount()
    page = await mount(server, '/settings/profile')
    const menu = page.querySelector('[data-testid="language-select"]') as HTMLSelectElement
    expect([...menu.options].map((option) => option.value)).toContain('nl')
  })
})

describe('the words of a new password (konten 1.1.2)', () => {
  const labels = (container: ParentNode) => [...container.querySelectorAll('label')].map((label) => label.textContent?.trim())

  it('say "New password" in the window "Change password", beside the current one and the repeat', async () => {
    const { server } = smallWorld()
    const page = await mount(server, '/settings/security')
    await click(button(page, 'Change password'))
    const window = document.querySelector('[role="dialog"]') as HTMLElement
    expect(labels(window)).toEqual(expect.arrayContaining(['Current password', 'New password']))
    expect(labels(window)).not.toContain('Password')
  })

  it('say "New password" on the page of a reset link', async () => {
    const { server } = smallWorld()
    server.session = null
    const page = await mount(server, '/reset/abc')
    expect(labels(page)).toContain('New password')
  })
})

describe('My account › Connections › Other nex apps (verbinden 0.1.8)', () => {
  const open = async (page: HTMLElement) => {
    await click(page.querySelector('[data-testid="connection-nexmail"] [data-part="collapsible-head"]'))
    return page.querySelector('[data-testid="connection-nexmail"]')!
  }

  it('an app the operator has not set up: the operator gets the way to set it up, a member only the word (V42)', async () => {
    const { server, alex } = smallWorld()
    let card = await open(await mount(server, '/settings/connections'))
    expect(card.querySelector('[data-testid="connection-not-set-up"]')).not.toBeNull()
    expect(card.querySelector('[data-testid="connection-set-up"]')?.getAttribute('href')).toBe('/settings/server-connections#nex-apps')
    expect(card.querySelector('input[type="url"]')).toBeNull()
    await unmount()
    server.session = alex
    card = await open(await mount(server, '/settings/connections'))
    expect(card.querySelector('[data-testid="connection-not-set-up"]')).not.toBeNull()
    expect(card.querySelector('[data-testid="connection-set-up"]')).toBeNull()
  })
})
