/**
 * The fresh sign-in an account without a password needs before a change the server refused
 * (`fresh_sign_in_required`, `deps.fresh_from_provider`): the ways to its providers, there and back to this page.
 */
import { startAddress } from '../components/ProviderButtons'
import type { FreshSignIn } from '../vendor/nexkonten/SecurityBoxes'
import { go } from './go'

/** This page, to come back to; without what an earlier way back from a provider left in its address. */
function here(): string {
  const { pathname, search } = window.location
  const query = new URLSearchParams(search)
  query.delete('linked')
  query.delete('error')
  const rest = query.toString()
  return rest ? `${pathname}?${rest}` : pathname
}

/** The providers a refusal names for a fresh sign-in; nothing for every other refusal. The provider is asked to ask for
 * the sign-in again (`fresh=1`), it does not pass its running session through. */
export function signInAgain(refusal: unknown, t: (key: string, values?: Record<string, unknown>) => string): FreshSignIn[] {
  const { code, values } = (refusal ?? {}) as { code?: unknown; values?: { providers?: unknown } }
  if (code !== 'fresh_sign_in_required' || !Array.isArray(values?.providers)) return []
  return (values.providers as { slug: string; label: string }[]).map(({ slug, label }) => ({
    key: slug,
    label: t('oidc.login.button', { name: label }),
    go: () => go(startAddress(slug, { next: here(), fresh: true })),
  }))
}
