// @vitest-environment jsdom
/**
 * After a provider that is not trusted with the second factor the server parks the sign-in and sends the page to
 * `/login?step=code` (konten 1.4.0): with `&passkey=1` the code step offers "Sign in with a passkey", with `&code=0`
 * the passkey is the only way on, as the answer of the password step says it.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import i18n from '../i18n'

vi.mock('../state/auth', () => ({ useAuth: () => ({ status: 'signedOut', setMe: () => undefined }), safeNext: (next: string | null) => next || '/' }))
vi.mock('../api/client', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown> & { authApi: Record<string, unknown> }>()
  return {
    ...real,
    authApi: { ...real.authApi, methods: async () => ({ password: true, passkeys: true, providers: [] }) },
  }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let box: HTMLDivElement

beforeEach(async () => {
  await i18n.changeLanguage('de')
  // A browser that can use passkeys (a secure context with WebAuthn).
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  Object.defineProperty(window, 'PublicKeyCredential', { value: function PublicKeyCredential() {}, configurable: true })
  Object.defineProperty(navigator, 'credentials', { value: {}, configurable: true })
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})

afterEach(() => {
  act(() => root.unmount())
  box.remove()
})

async function shown(address: string): Promise<{ passkey: boolean; code: boolean }> {
  const { LoginPage } = await import('./AuthPages')
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[address]}>
        <LoginPage />
      </MemoryRouter>,
    ),
  )
  for (let round = 0; round < 10; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2))
    })
  }
  return {
    passkey: [...box.querySelectorAll('button')].some((button) => button.textContent?.includes('Mit Passkey anmelden')),
    code: box.querySelector('input[autocomplete="one-time-code"]') !== null,
  }
}

describe('the code step after a provider', () => {
  it('asks the code alone where the account has no passkey', async () => {
    expect(await shown('/login?step=code')).toEqual({ passkey: false, code: true })
  })

  it('offers the passkey beside the code', async () => {
    expect(await shown('/login?step=code&passkey=1')).toEqual({ passkey: true, code: true })
  })

  it('asks the passkey alone where no code is left', async () => {
    expect(await shown('/login?step=code&passkey=1&code=0')).toEqual({ passkey: true, code: false })
  })
})
