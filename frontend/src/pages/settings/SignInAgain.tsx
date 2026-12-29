/**
 * The way to a fresh sign-in, for an account without a password whose change the server refused
 * (`fresh_sign_in_required`): a small button per provider of the account, back to this page afterwards. The provider is
 * asked to ask for the sign-in again (`fresh=1`). Nothing without a provider to go to.
 */
import { useTranslation } from 'react-i18next'

import { startAddress } from '../../components/ProviderButtons'
import { go } from '../../lib/go'
import { Button, Buttons } from '../../vendor/nexui'

export function SignInAgain({ providers }: { providers: unknown }) {
  const { t } = useTranslation()
  const list = Array.isArray(providers) ? (providers as { slug: string; label: string }[]) : []
  if (list.length === 0) return null
  const here = window.location.pathname + window.location.search
  return (
    <div className="mt-2" data-testid="sign-in-again">
      <Buttons>
        {list.map((provider) => (
          <Button key={provider.slug} kind="secondary" icon="LogIn" size="sm" onClick={() => go(startAddress(provider.slug, { next: here, fresh: true }))}>
            {t('oidc.login.button', { name: provider.label })}
          </Button>
        ))}
      </Buttons>
    </div>
  )
}
