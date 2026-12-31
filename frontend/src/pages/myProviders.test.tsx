/**
 * My account with sign-in providers: the box of the shared sign-in module under Security (how an account proves itself
 * before it links another provider), the address a provider offers, and the way to a fresh sign-in for an account
 * without a password. The server is `FakeServer`; what it says about providers is put in here.
 */
import i18n from '../i18n'
import de from '../i18n/de.json'
import en from '../i18n/en.json'
import fr from '../i18n/fr.json'
import { smallWorld, type FakeServer } from '../test/fakeServer'
import { button, click, mount, settle, submit, type, unmount } from '../test/harness'

const scene = vi.hoisted(() => ({ assigned: [] as string[] }))
vi.mock('../lib/go', () => ({ go: (url: string) => void scene.assigned.push(url) }))

type Reply = { status: number; body?: unknown }
type Handler = (method: string, path: string, body: Record<string, unknown>) => Reply | null

/** A row of the server's answer (`linking.overview`), as an account with a password has it. */
const row = (change: Record<string, unknown>) => ({ managed: '', linked: false, only: false, confirm: 'password', confirm_label: '', ...change })
const refusal = (status: number, code: string, values: object = {}): Reply => ({ status, body: { detail: { code, message: '', ...values } } })

/** Answers of the server put in front of the stand-in's own (null: its own). */
function answers(server: FakeServer, handler: Handler): void {
  const shown = server.handle.bind(server)
  server.handle = async (method, url, body, ...rest) =>
    handler(method, new URL(url, 'http://localhost').pathname, (body ?? {}) as Record<string, unknown>) ?? shown(method, url, body, ...rest)
}

const list = (page: HTMLElement) => page.querySelector<HTMLElement>('[data-testid="my-providers"]')!
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const names = (page: HTMLElement) => [...list(page).querySelectorAll('button')].map((entry) => entry.getAttribute('aria-label'))
const press = (page: HTMLElement, name: string) => click(list(page).querySelector(`button[aria-label="${name}"]`))
const times = (page: HTMLElement, text: string) => page.textContent!.split(text).length - 1

beforeEach(() => {
  scene.assigned.length = 0
})
afterEach(unmount)

describe('the providers of the own account', () => {
  it('link with the password: a wrong one is said in the dialog, the right one leads to the provider', async () => {
    const { server } = smallWorld()
    const sent: unknown[] = []
    answers(server, (method, path, body) => {
      if (path === '/api/oidc/me') return { status: 200, body: [row({ slug: 'authentik', label: 'authentik', linked: true }), row({ slug: 'entra', label: 'Microsoft' })] }
      if (path !== '/api/oidc/entra/link' || method !== 'POST') return null
      sent.push(body)
      return body.password === 'secret words' ? { status: 200, body: { url: 'https://login.example.com/authorize' } } : refusal(401, 'wrong_password')
    })
    const page = await mount(server, '/settings/security')
    expect(names(page)).toEqual(['Unlink: authentik', 'Link: Microsoft'])
    await press(page, 'Link: Microsoft')
    await type(dialog()!.querySelector('input[type="password"]'), 'not mine')
    await submit(dialog()!.querySelector('form'))
    expect(dialog()!.textContent).toContain('The password is wrong.')
    expect(scene.assigned).toEqual([])
    await type(dialog()!.querySelector('input[type="password"]'), 'secret words')
    await submit(dialog()!.querySelector('form'))
    expect(sent).toEqual([{ password: 'not mine' }, { password: 'secret words' }])
    expect(scene.assigned).toEqual(['https://login.example.com/authorize'])
  })

  it('link without a password: none is asked, the dialog names the provider that confirms, the last way in stays', async () => {
    const { server, robin } = smallWorld()
    server.accounts.get(robin)!.viaProvider = true
    const sent: unknown[] = []
    answers(server, (_method, path, body) => {
      if (path === '/api/oidc/me')
        return {
          status: 200,
          body: [
            row({ slug: 'authentik', label: 'authentik', linked: true, only: true, confirm: 'provider', confirm_label: 'authentik' }),
            row({ slug: 'entra', label: 'Microsoft', confirm: 'provider', confirm_label: 'authentik' }),
          ],
        }
      if (path !== '/api/oidc/entra/link') return null
      sent.push(body)
      return { status: 200, body: { url: 'https://auth.example.com/authorize' } }
    })
    const page = await mount(server, '/settings/security')
    expect(list(page).textContent).toContain(i18n.t('oidc.account.textProvider', { name: 'authentik' }))
    expect(list(page).textContent).toContain(i18n.t('oidc.account.only', { name: 'authentik' }))
    expect(names(page)).toEqual(['Link: Microsoft'])
    await press(page, 'Link: Microsoft')
    expect(dialog()!.textContent).toContain(i18n.t('oidc.account.confirmFirst', { name: 'authentik' }))
    expect(dialog()!.querySelector('input')).toBeNull()
    await submit(dialog()!.querySelector('form'))
    expect(sent).toEqual([{ password: '' }])
    expect(scene.assigned).toEqual(['https://auth.example.com/authorize'])
  })

  it('say after the way back what came of it, once: linked by its name, or why not', async () => {
    const rows = [row({ slug: 'entra', label: 'Microsoft', linked: true })]
    const say = async (path: string) => {
      const { server } = smallWorld()
      answers(server, (_method, asked) => (asked === '/api/oidc/me' ? { status: 200, body: rows } : null))
      return mount(server, path)
    }
    let page = await say('/account?linked=entra')
    expect(times(page, i18n.t('oidc.account.linkedTo', { name: 'Microsoft' }))).toBe(1)
    await unmount()
    page = await say('/account?error=oidc_confirm_mismatch')
    expect(times(page, i18n.t('oidc.error.oidc_confirm_mismatch'))).toBe(1)
  })

  it('unlink at once and say so', async () => {
    const { server } = smallWorld()
    let linked = true
    answers(server, (method, path) => {
      if (path === '/api/oidc/me') return { status: 200, body: [row({ slug: 'authentik', label: 'authentik', linked })] }
      if (path !== '/api/oidc/authentik/link' || method !== 'DELETE') return null
      linked = false
      return { status: 204 }
    })
    const page = await mount(server, '/settings/security')
    await press(page, 'Unlink: authentik')
    expect(list(page).textContent).toContain(i18n.t('oidc.account.unlinkedFrom', { name: 'authentik' }))
    expect(names(page)).toEqual(['Link: authentik'])
  })
})

describe('the address a provider offers', () => {
  it.each([
    ['en', en.me.emailTaken, 'now your account’s'],
    ['de', de.me.emailTaken, 'gilt jetzt für dein Konto'],
    ['fr', fr.me.emailTaken, 'désormais celle de votre compte'],
  ])('counts at once, or with a mail server after its link, and says which (%s)', async (language, counts, said) => {
    expect(counts).toContain(said)
    for (const waiting of ['', 'robin@example.com']) {
      const { server, robin } = smallWorld()
      Object.assign(server.accounts.get(robin)!, { viaProvider: true, language })
      server.notifyOf(robin).suggestion = 'robin@example.com'
      answers(server, (method, path) =>
        path === '/api/oidc/me/address' && method === 'POST'
          ? { status: 200, body: { ...server.oldMe(server.accounts.get(robin)!), email: waiting ? '' : 'robin@example.com', pending_email: waiting, provider_email: '' } }
          : null,
      )
      const page = await mount(server, '/settings/profile')
      await i18n.changeLanguage(language)
      await settle()
      await click(button(page.querySelector('[data-testid="mail-offer"]')!, i18n.t('account.providerEmailTake')))
      const shown = [...page.querySelectorAll('[role="status"]')].map((notice) => notice.textContent)
      expect(shown).toContain(waiting ? i18n.t('account.emailConfirmSent', { email: waiting }) : counts)
      await unmount()
    }
  })
})

describe('an account without a password that has to sign in again first', () => {
  const again = (page: HTMLElement) => page.querySelector<HTMLElement>('[data-testid="sign-in-again"]')

  async function refused(): Promise<HTMLElement> {
    const { server, robin } = smallWorld()
    server.accounts.get(robin)!.viaProvider = true
    server.notifyOf(robin).suggestion = 'robin@example.com'
    answers(server, (method, path) =>
      (path === '/api/me/profile' && method === 'PUT') || (path === '/api/oidc/me/address' && method === 'POST')
        ? refusal(403, 'fresh_sign_in_required', { minutes: 5, providers: [{ slug: 'entra', label: 'Microsoft' }] })
        : null,
    )
    return mount(server, '/settings/profile')
  }

  it.each(['username', 'email'])('gets the button to its provider after a new %s, and comes back to this page', async (field) => {
    const page = await refused()
    expect(again(page)).toBeNull()
    const input = page.querySelector<HTMLInputElement>(`[data-testid="settings-area-profile"] input[autocomplete="${field}"]`)!
    await type(input, field === 'email' ? 'new@example.com' : 'robin.new')
    await submit(input.form)
    // The question first (konten 0.3.7), without a field: there is no password to type.
    expect(dialog()!.querySelector('input')).toBeNull()
    await submit(dialog()!.querySelector('form'))
    const here = encodeURIComponent(window.location.pathname + window.location.search)
    await click(button(again(page)!, 'Sign in with Microsoft'))
    expect(scene.assigned).toEqual([here === '%2F' ? '/api/oidc/entra/start?fresh=1' : `/api/oidc/entra/start?next=${here}&fresh=1`])
  })

  it('gets it after taking the offered address too', async () => {
    const page = await refused()
    await click(button(page.querySelector('[data-testid="mail-offer"]')!, i18n.t('account.providerEmailTake')))
    expect(again(page)!.textContent).toBe('Sign in with Microsoft')
  })

  afterEach(() => window.history.replaceState(null, '', '/'))

  /** The operator without a password, every change of the pages refused for want of a fresh sign-in. */
  async function operator(area: string): Promise<HTMLElement> {
    const { server, robin } = smallWorld()
    server.accounts.get(robin)!.viaProvider = true
    const backup = { name: 'one.zip', size: 10, created: '2026-12-01T03:00:00Z', kind: 'manual', note: '', version: '1', uploaded: false, locked: false, readable: true, facts: {} }
    const signIn = { password_login: true, factor_required: true, passkeys_allowed: true, passkeys: 0, public_url: 'https://tasks.example.com' }
    const shown = server.handle.bind(server)
    server.handle = async (method, url, body, ...rest) => {
      const path = new URL(url, 'http://localhost').pathname
      const about = ['/api/accounts/', '/api/server/'].some((start) => path.startsWith(start))
      if (method !== 'GET' && about) return refusal(403, 'fresh_sign_in_required', { minutes: 5, providers: [{ slug: 'entra', label: 'Microsoft' }] })
      if (path === '/api/server/sign-in') return { status: 200, body: signIn }
      const answer = await shown(method, url, body, ...rest)
      if (path === '/api/server/storage/backups') return { status: 200, body: { ...(answer as { body: object }).body, count: 1, backups: [backup] } }
      return answer
    }
    // The harness keeps the page's address to itself; what an earlier way back left in it does not come along.
    window.history.replaceState(null, '', `/settings/${area}?linked=entra`)
    const page = await mount(server, `/settings/${area}`)
    await settle()
    return page
  }

  /** The button to the provider is there and comes back to the page. */
  async function leads(place: HTMLElement, area: string): Promise<void> {
    await click(button(again(place)!, 'Sign in with Microsoft'))
    expect(scene.assigned).toEqual([`/api/oidc/entra/start?next=${encodeURIComponent(`/settings/${area}`)}&fresh=1`])
  }

  it('gets it as the operator in the dialogs of an account', async () => {
    const page = await operator('accounts')
    await click([...page.querySelectorAll('[data-testid="account-manage"]')].find((entry) => entry.getAttribute('aria-label')?.includes('Alex')) ?? null)
    await settle()
    expect(again(document.body)).toBeNull()
    await click(document.querySelector('[data-testid="manage-dialog"] [data-testid="manage-account.resetLink"]'))
    const asked = document.querySelector<HTMLElement>('[data-testid="reset-link-dialog"]')!
    await submit(asked.querySelector('form'))
    await leads(asked, 'accounts')
  })

  it('gets it where the second factor stops being required', async () => {
    const page = await operator('sign-in')
    expect(again(page)).toBeNull()
    await click(page.querySelector('[data-testid="sign-in-factor"]'))
    await click([...document.querySelectorAll('[data-testid="sign-in-factor-off"] button')].at(-1) ?? null)
    await settle()
    await leads(page, 'sign-in')
  })

  it('gets it where a backup is to be deleted', async () => {
    const page = await operator('storage')
    await click([...page.querySelectorAll('[data-testid="backup-one.zip"] button')].at(-1) ?? null)
    expect(again(page)).toBeNull()
    await click([...document.querySelectorAll('[data-testid="backup-confirm-delete"] button')].at(-1) ?? null)
    await settle()
    await leads(page, 'storage')
  })
})
