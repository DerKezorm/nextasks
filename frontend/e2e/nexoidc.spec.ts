// Vorlage nexoidc 1.2.0
/**
 * Pflichttests 33 and 34 of the shared sign-in blueprint (copied once from bauplaene/oidc, then nextasks's file).
 *
 * The provider is the stand-in of e2e/fake-provider.mjs (an OpenID Connect provider over http on 8519 with a key made
 * at its start, whose page sends the browser straight back with a code for whoever POST /oidc/next named). Never a real
 * provider, never the network. The page is the operator `tester` of global-setup.ts.
 */
import { expect, request, test, type Page, type Request } from '@playwright/test'

const TAB = { 'X-Nextasks-Client': 'tab-e2e-oidc00' }
const PROVIDER = process.env.NEXTASKS_E2E_PROVIDER ?? 'http://127.0.0.1:8519'
const ISSUER = `${PROVIDER}/oidc`
/** The second provider, to which an account moves. */
const OTHER_ISSUER = `${process.env.NEXTASKS_E2E_OTHER_PROVIDER ?? 'http://127.0.0.1:8520'}/oidc`
/** nextasks over plain http under a name that is not localhost. */
const HOME = process.env.NEXTASKS_E2E_HOME_NETWORK ?? 'http://nextasks.test:8511'
/** A folder for pictures of the box, light and dark, wide and on a phone; without it none are taken. */
const SHOTS = process.env.NEXTASKS_E2E_SHOTS
const PASSWORD = 'e2e provider test password'
/** The card's button: "Use it and set up" while the app has no public address of its own, else "Set up". */
const SET_UP = /^(Set up|Use it and set up)$/

type Entry = { id: number; slug: string; label: string }

async function entries(page: Page): Promise<Entry[]> {
  return (await (await page.request.get('/api/oidc/admin/providers')).json()) as Entry[]
}

async function removeEntry(page: Page, slug: string): Promise<void> {
  for (const entry of await entries(page)) {
    if (entry.slug === slug) await page.request.delete(`/api/oidc/admin/providers/${entry.id}`, { headers: TAB })
  }
}

function collectProblems(page: Page): string[] {
  const problems: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error' && !/status of 4(01|04|09|22)/.test(message.text())) problems.push(message.text())
  })
  page.on('pageerror', (error) => problems.push(error.message))
  return problems
}

test('33: sign-in through the provider button ends in a session', async ({ page, browser, baseURL }) => {
  await removeEntry(page, 'standin33')
  const made = await page.request.post('/api/oidc/admin/providers', {
    data: { label: 'Stand-in 33', slug: 'standin33', issuer: ISSUER, client_id: 'e2e-client', client_secret: `e2e-${Date.now()}` },
    headers: TAB,
  })
  expect(made.ok(), await made.text()).toBe(true)
  // An account of its own, linked to the stand-in's person through its profile.
  const invite = await page.request.post('/api/invites', { data: { days: 1 }, headers: TAB })
  expect(invite.ok(), await invite.text()).toBe(true)
  const token = new URL((await invite.json()).link).pathname.split('/').pop()!
  const outside = await request.newContext({ baseURL })
  const joined = await outside.post(`/api/invite/${token}`, {
    data: { display_name: 'Ossie', name: 'ossie', password: PASSWORD, password_confirm: PASSWORD },
    headers: TAB,
  })
  expect(joined.ok(), await joined.text()).toBe(true)
  await outside.dispose()
  await fetch(`${ISSUER}/next`, { method: 'POST', body: JSON.stringify({ sub: 'ossie-33', preferred_username: 'someone-else' }) })
  const own = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  const ossie = await own.newPage()
  await ossie.goto('/login')
  await ossie.getByLabel('Username or email').fill('ossie')
  await ossie.getByLabel('Password').fill(PASSWORD)
  await ossie.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(ossie).not.toHaveURL(/\/login/)
  await ossie.goto('/account?tab=security')
  const row = ossie.getByTestId('my-providers').locator('li').filter({ hasText: 'Stand-in 33' })
  await expect(row).toContainText('Not linked')
  await row.getByRole('button', { name: 'Link' }).click()
  // Linking asks for the own password in a dialog of the shared kit ("Password", plan "Einstellungen").
  const asked = ossie.getByRole('dialog')
  await asked.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await asked.getByRole('button', { name: 'Link' }).click()
  // The provider answers at /account; the page goes on to Security, where the providers are.
  await expect(ossie).toHaveURL(/\/settings\/security\?linked=standin33/)
  // The provider by the name on its button, not by the short name in the address.
  await expect(ossie.getByText('Your account is linked to Stand-in 33 now.')).toBeVisible()
  await expect(ossie.getByTestId('my-providers').locator('li').filter({ hasText: 'Stand-in 33' })).toContainText('Linked')
  await own.close()

  // A browser without a session: the button on the sign-in page, and in.
  const fresh = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  const visitor = await fresh.newPage()
  const problems = collectProblems(visitor)
  await visitor.goto('/login')
  await visitor.getByRole('button', { name: /Sign in with|Mit .* anmelden/ }).filter({ hasText: 'Stand-in 33' }).click()
  await visitor.waitForURL((url) => !url.pathname.startsWith('/login') && !url.pathname.startsWith('/api/'))
  await expect(visitor).not.toHaveURL(/error=/)
  expect((await (await visitor.request.get('/api/auth/me')).json()).name).toBe('ossie')
  expect(problems).toEqual([])
  await fresh.close()
  // A stranger at the provider comes in with nothing: the sign-in page says why, in words.
  await fetch(`${ISSUER}/next`, { method: 'POST', body: JSON.stringify({ sub: 'stranger-33', email: 'ossie@example.com' }) })
  const strange = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  const stranger = await strange.newPage()
  await stranger.goto('/login')
  await stranger.getByRole('button', { name: 'Sign in with Stand-in 33' }).click()
  await expect(stranger).toHaveURL(/\/login\?error=oidc_no_account/)
  await expect(stranger.getByText('There is no account for you here. Ask for an invitation')).toBeVisible()
  await strange.close()
  await removeEntry(page, 'standin33')
})

test('34: add, edit and remove a provider; the authentik card lists its steps', async ({ page }) => {
  const problems = collectProblems(page)
  await removeEntry(page, 'stand-in')
  await page.goto('/settings?tab=server&sub=signin')
  // The area's title and the card "Sign-in" both say it (plan "Einstellungen"): the area by its h1, the card by
  // data-card, each found once.
  await expect(page.getByRole('heading', { level: 1, name: 'Sign-in', exact: true })).toBeVisible()
  await expect(page.locator('[data-card="sign-in"]').getByRole('heading', { name: 'Sign-in', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Sign-in providers' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'authentik in one step' })).toBeVisible()
  await page.getByRole('button', { name: 'Add a provider' }).click()
  const form = page.getByTestId('provider-form')
  await form.getByLabel('Name on the button').fill('Stand-in')
  // The short name follows the name until it is typed itself; the redirect address follows the short name.
  await expect(form.getByLabel('Short name')).toHaveValue('stand-in')
  await expect(form.getByRole('textbox', { name: 'Redirect address for the provider' })).toHaveValue(/\/api\/oidc\/stand-in\/callback$/)
  // An issuer that does not answer as one is refused at its field, and nothing is stored.
  await form.getByLabel('Issuer').fill(`${PROVIDER}/nothing-here`)
  await form.getByLabel('Client ID').fill('e2e-client')
  await form.getByLabel('Client secret').fill(`e2e-${Date.now()}`)
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form.getByRole('alert')).toBeVisible()
  await form.getByLabel('Issuer').fill(ISSUER)
  await form.getByRole('button', { name: 'Save' }).click()
  const list = page.getByTestId('provider-list')
  const row = list.locator('li').filter({ hasText: 'Stand-in' })
  await expect(row).toContainText(ISSUER)
  await expect(row).toContainText('on')
  await row.getByRole('button', { name: 'Edit' }).click()
  await expect(form.getByText('Short name: stand-in')).toBeVisible()
  await form.getByLabel('Name on the button').fill('Stand-in 2')
  await form.getByLabel('The provider checks the second factor itself').uncheck()
  await form.getByRole('button', { name: 'Save' }).click()
  const renamed = list.locator('li').filter({ hasText: 'Stand-in 2' })
  await expect(renamed).toBeVisible()
  // The sign-in page has its button now.
  const signIn = await (await page.request.get('/api/auth/methods')).json()
  expect(signIn.providers).toContainEqual({ slug: 'stand-in', label: 'Stand-in 2' })
  await renamed.getByRole('button', { name: 'Remove' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(/accounts lose the link|Konten verlieren die Verknüpfung/)
  await dialog.getByRole('button', { name: 'Remove' }).click()
  await expect(list.locator('li').filter({ hasText: 'Stand-in 2' })).toHaveCount(0)
  // The authentik card: an address nobody answers at gives the step list with the first step failed, in words.
  const card = page.locator('#sign-in-authentik')
  await card.getByLabel('Address of authentik').fill('http://127.0.0.1:9')
  await card.getByLabel('API token').fill(`e2e-${Date.now()}`)
  // Without a public address (a fresh app) the card suggests the browser's own and the button reads "Use it and set up"
  // (module 1.0.10); it stores the suggestion first, so test 35 finds "Set up".
  await card.getByRole('button', { name: SET_UP }).click()
  const steps = page.getByTestId('authentik-steps')
  await expect(steps).toContainText('Connection to authentik')
  await expect(steps).toContainText('authentik cannot be reached at this address')
  expect(problems).toEqual([])
})

test('35: another issuer asks first in the authentik card, Yes runs the button again with the confirmation, No changes nothing', async ({ page }) => {
  const problems = collectProblems(page)
  // There is no authentik stand-in here: the server's answer is played, and what the page sends is read.
  const sent: Array<{ url: string; token: string; confirm_issuer_change: boolean }> = []
  const steps = ['reached', 'signingKey', 'mapping', 'provider', 'application', 'filled']
  await page.route('**/api/oidc/authentik/setup', async (route) => {
    const body = route.request().postDataJSON() as (typeof sent)[number]
    sent.push(body)
    const answer = body.confirm_issuer_change
      ? { ok: true, steps: steps.map((key) => ({ key, ok: true, detail: key })), client_id: 'c', issuer: 'https://auth.example.com/o/x/', provider_id: 1, links_dropped: 2 }
      : { ok: false, steps: [{ key: 'reached', ok: false, detail: 'would change', reason: 'issuer_change', status: 0 }], client_id: '', issuer: '', provider_id: null, links_dropped: 0, count: 2 }
    await route.fulfill({ json: answer })
  })
  await page.goto('/settings?tab=server&sub=signin')
  const card = page.locator('#sign-in-authentik')
  await card.getByLabel('Address of authentik').fill('http://127.0.0.1:9')
  await card.getByLabel('API token').fill(`e2e-${Date.now()}`)
  const run = card.getByRole('button', { name: SET_UP })
  await run.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Another issuer is another provider. 2 accounts will have to link again afterwards.')
  // No failure on the page behind the question: the button waits for the answer.
  await expect(page.getByTestId('authentik-steps')).toHaveCount(0)
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  expect(sent.map((body) => body.confirm_issuer_change)).toEqual([false])
  await run.click()
  await dialog.getByRole('button', { name: SET_UP }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId('authentik-steps').locator('li')).toHaveCount(steps.length)
  expect(sent.map((body) => body.confirm_issuer_change)).toEqual([false, false, true])
  expect(problems).toEqual([])
})

async function next(person: Record<string, unknown>, issuer = ISSUER): Promise<void> {
  await fetch(`${issuer}/next`, { method: 'POST', body: JSON.stringify(person) })
}

async function addEntry(page: Page, label: string, slug: string, issuer = ISSUER, more: object = {}): Promise<void> {
  await removeEntry(page, slug)
  const made = await page.request.post('/api/oidc/admin/providers', {
    data: { label, slug, issuer, client_id: 'e2e-client', client_secret: `e2e-${Date.now()}`, ...more },
    headers: TAB,
  })
  expect(made.ok(), await made.text()).toBe(true)
}

/** The public address decides where a provider leads back to. Gone again afterwards: other files read links with it. */
async function livesAt(page: Page, address: string): Promise<void> {
  const saved = await page.request.put('/api/settings', { data: { public_url: address, confirm_address: true }, headers: TAB })
  expect(saved.ok(), await saved.text()).toBe(true)
}

/** Every page the browser goes to from here on, the steps of a redirect too. */
function visits(page: Page): Request[] {
  const seen: Request[] = []
  page.on('request', (sent) => {
    if (sent.isNavigationRequest()) seen.push(sent)
  })
  return seen
}

async function pictures(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  for (const [size, width] of [['wide', 1440], ['420', 420]] as const) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/settings/security')
      const box = page.getByTestId('my-providers')
      await box.scrollIntoViewIfNeeded()
      await page.screenshot({ path: `${SHOTS}/${name}-${size}-${colorScheme}.png` })
    }
  }
  await page.emulateMedia({ colorScheme: null })
  await page.setViewportSize({ width: 1280, height: 720 })
}

const where = (sent: Request) => new URL(sent.url()).origin + new URL(sent.url()).pathname
const inside = (url: URL) => url.origin === HOME && !url.pathname.startsWith('/login') && !url.pathname.startsWith('/api/')
/** The button of the offered address (`account.providerEmailTake`). */
const TAKE_IT = 'Use it'
const NOBODY = { baseURL: HOME, storageState: { cookies: [], origins: [] } }

test('an account without a password moves from one provider to another', async ({ page, browser }) => {
  // The whole way under a name of the home network over plain http: the provider is another site there, so the session
  // comes along only because its cookie is `SameSite=lax`.
  await livesAt(page, HOME)
  await addEntry(page, 'Old', 'old', ISSUER, { auto_create: true })
  await addEntry(page, 'New', 'new', OTHER_ISSUER)
  await next({ sub: 'anna-old', preferred_username: 'anna' })
  await next({ sub: 'anna-new', preferred_username: 'anna' }, OTHER_ISSUER)
  const own = await browser.newContext(NOBODY)
  const anna = await own.newPage()
  const problems = collectProblems(anna)
  await anna.goto('/login')
  await anna.getByRole('button', { name: 'Sign in with Old' }).click()
  await anna.waitForURL(inside)

  await anna.goto('/settings/security')
  const box = anna.getByTestId('my-providers')
  const old = box.getByRole('listitem').filter({ has: anna.getByText('Old', { exact: true }) })
  const fresh = box.getByRole('listitem').filter({ has: anna.getByText('New', { exact: true }) })
  await expect(box).toContainText('This account has no password')
  await expect(old).toContainText('This account signs in through Old only.')
  await expect(old.getByRole('button')).toHaveCount(0)
  await pictures(anna, 'no-password')
  await fresh.getByRole('button', { name: 'Link: New' }).click()
  const asking = anna.getByRole('dialog')
  await expect(asking).toContainText('Old')
  await expect(asking.locator('input')).toHaveCount(0)
  const seen = visits(anna)
  await asking.getByRole('button', { name: 'Link', exact: true }).click()
  await expect(anna.getByText('Your account is linked to New now.')).toBeVisible()
  // One click: confirmed at the old one, linked at the new one, back in the settings.
  expect(seen.map(where)).toEqual([
    `${ISSUER}/auth`,
    `${HOME}/api/oidc/old/callback`,
    `${OTHER_ISSUER}/auth`,
    `${HOME}/api/oidc/new/callback`,
    `${HOME}/account`,
  ])

  // Out of the old one; the new one is the last way in now and stays.
  await old.getByRole('button', { name: 'Unlink: Old' }).click()
  await expect(old).toContainText('Not linked')
  await expect(fresh).toContainText('This account signs in through New only.')
  await expect(fresh.getByRole('button')).toHaveCount(0)
  expect(problems).toEqual([])
  await own.close()

  const again = await browser.newContext(NOBODY)
  const visitor = await again.newPage()
  await visitor.goto('/login')
  await visitor.getByRole('button', { name: 'Sign in with New' }).click()
  await visitor.waitForURL(inside)
  expect(await visitor.evaluate(async () => (await (await fetch('/api/auth/me')).json()).name)).toBe('anna')
  await again.close()
  await removeEntry(page, 'old')
  await removeEntry(page, 'new')
  await livesAt(page, '')
})

test('linking with the password works over plain http under a name of the home network, and so does taking the address', async ({ page, browser, baseURL }) => {
  // There a browser sends no `Sec-Fetch-Site`, so nothing may hang on it.
  await livesAt(page, HOME)
  await addEntry(page, 'Home', 'home')
  const invite = await page.request.post('/api/invites', { data: { days: 1 }, headers: TAB })
  const token = new URL((await invite.json()).link).pathname.split('/').pop()!
  // Playwright's own requests do not know the name of the home network, only the browser does.
  const outside = await request.newContext({ baseURL })
  const joined = await outside.post(`/api/invite/${token}`, { data: { display_name: 'Homer', name: 'homer', password: PASSWORD, password_confirm: PASSWORD }, headers: TAB })
  expect(joined.ok(), await joined.text()).toBe(true)
  await outside.dispose()
  const own = await browser.newContext(NOBODY)
  await next({ sub: 'homer-home', preferred_username: 'someone', email: 'homer@work.example.com' })
  const homer = await own.newPage()
  await homer.goto('/login')
  await homer.getByLabel('Username or email').fill('homer')
  await homer.getByLabel('Password').fill(PASSWORD)
  await homer.getByRole('button', { name: 'Sign in', exact: true }).click()
  await homer.waitForURL(inside)
  await homer.goto('/settings/security')
  await homer.getByRole('button', { name: 'Link: Home' }).click()
  const asking = homer.getByRole('dialog')
  await asking.getByLabel('Password').fill('not the password')
  await asking.getByRole('button', { name: 'Link', exact: true }).click()
  await expect(asking).toContainText('The password is wrong.')
  await asking.getByLabel('Password').fill(PASSWORD)
  const seen = visits(homer)
  await asking.getByRole('button', { name: 'Link', exact: true }).click()
  await expect(homer.getByText('Your account is linked to Home now.')).toBeVisible()
  const back = seen.filter((sent) => where(sent) === `${HOME}/api/oidc/home/callback`)
  const heads = await Promise.all(back.map((sent) => sent.allHeaders()))
  // Once, without that header and with the session: else this case would not check what it is for.
  expect(heads.map((head) => [head.host, head['sec-fetch-site'], /nextasks_session/.test(head.cookie ?? '')])).toEqual([
    [new URL(HOME).host, undefined, true],
  ])

  // The address the provider knows is offered in the profile and counts once taken with the password.
  await homer.goto('/settings/profile')
  const offer = homer.getByTestId('mail-offer')
  await expect(offer).toContainText('homer@work.example.com')
  await offer.getByRole('button', { name: TAKE_IT }).click()
  await asking.getByLabel('Password').fill(PASSWORD)
  await asking.getByRole('button', { name: TAKE_IT }).click()
  await expect(homer.getByText('The address from your provider is now your account’s.')).toBeVisible()
  await expect(offer).toHaveCount(0)
  expect(await homer.evaluate(async () => (await (await fetch('/api/auth/me')).json()).email)).toBe('homer@work.example.com')
  await own.close()
  await removeEntry(page, 'home')
  await livesAt(page, '')
})

test('an account without a password changes its address: the refusal has the button to a fresh sign-in, and back it works', async ({ page, browser }) => {
  await livesAt(page, HOME)
  await addEntry(page, 'Pocket ID', 'pocket', ISSUER, { auto_create: true })
  await next({ sub: 'berta-pocket', preferred_username: 'berta' })
  const own = await browser.newContext(NOBODY)
  const berta = await own.newPage()
  await berta.goto('/login')
  await berta.getByRole('button', { name: 'Sign in with Pocket ID' }).click()
  await berta.waitForURL(inside)
  // A sign-in counts as fresh for five minutes. The first refusal is put in by hand, in the server's words; the
  // refusal itself is tested in the backend. Everything after it is the server's own.
  await berta.route('**/api/me/profile', (route) =>
    route.fulfill({ status: 403, json: { detail: { code: 'fresh_sign_in_required', message: '', minutes: 5, providers: [{ slug: 'pocket', label: 'Pocket ID' }] } } }), { times: 1 })
  await berta.setViewportSize({ width: 420, height: 900 })
  await berta.goto('/settings/profile')
  const field = berta.getByLabel('Email', { exact: true })
  // A new address asks first (konten 0.3.7), here without a field: there is no password to type.
  const save = async () => {
    await berta.getByTestId('profile-save').click()
    const asking = berta.getByRole('dialog')
    await expect(asking.locator('input')).toHaveCount(0)
    await asking.getByRole('button', { name: 'Save', exact: true }).click()
  }
  await field.fill('berta@example.com')
  await save()
  const again = berta.getByTestId('sign-in-again').getByRole('button', { name: 'Sign in with Pocket ID' })
  await expect(again).toBeVisible()
  expect(await berta.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
  const seen = visits(berta)
  await again.click()
  await berta.waitForURL(`${HOME}/settings/profile`)
  await expect(field).toBeVisible()
  expect(seen.map(where)).toEqual([`${HOME}/api/oidc/pocket/start`, `${ISSUER}/auth`, `${HOME}/api/oidc/pocket/callback`, `${HOME}/settings/profile`])
  // Asked to sign in again, not passed through.
  expect(new URL(seen[1].url()).searchParams.get('prompt')).toBe('login')
  await expect(again).toHaveCount(0)
  await field.fill('berta@example.com')
  await save()
  await expect(berta.getByText('Profile saved.')).toBeVisible()
  expect(await berta.evaluate(async () => (await (await fetch('/api/auth/me')).json()).email)).toBe('berta@example.com')
  await own.close()
  await removeEntry(page, 'pocket')
  await livesAt(page, '')
})

test('on a phone the name of a provider stands whole next to its badge and button', async ({ page }) => {
  // Up to kit 1.8.0 the name had what badge and button left: "Pocket ID" became "P… ID".
  const names = ['Pocket ID', 'The sign-in of the Example family at home']
  for (const [index, label] of names.entries()) await addEntry(page, label, `narrow${index}`)
  const box = page.getByTestId('my-providers')
  for (const width of [1440, 420, 360]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/settings/security')
    for (const label of names) {
      const row = box.getByRole('listitem').filter({ hasText: label })
      await expect(row.getByRole('button')).toBeVisible()
      const name = await row.getByText(label, { exact: true }).evaluate((element) => {
        const text = document.createRange()
        text.selectNodeContents(element)
        return { lines: text.getClientRects().length, tooWide: element.scrollWidth - element.clientWidth }
      })
      expect(name.tooWide, `${label} at ${width}`).toBe(0)
      if (label === 'Pocket ID') expect(name.lines, `${label} at ${width}`).toBe(1)
      const edge = await row.boundingBox()
      const button = await row.getByRole('button').boundingBox()
      expect(Math.abs(edge!.x + edge!.width - (button!.x + button!.width)), `${label} at ${width}`).toBeLessThan(1)
    }
  }
  await pictures(page, 'names')
  for (const index of names.keys()) await removeEntry(page, `narrow${index}`)
})
