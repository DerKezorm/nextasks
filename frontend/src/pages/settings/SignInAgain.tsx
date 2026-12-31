/**
 * The way to a fresh sign-in, for an account without a password whose change the server refused
 * (`fresh_sign_in_required`): a small button per provider of the account, there and back to this page (`signInAgain`).
 * Nothing for every other refusal, and nothing without a provider to go to. The notice may stand above a long form, out
 * of sight on a phone where "Save" was pressed: it comes into view.
 */
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { signInAgain } from '../../lib/freshSignIn'
import { Button, Buttons } from '../../vendor/nexui'

export function SignInAgain({ refusal }: { refusal: unknown }) {
  const { t } = useTranslation()
  const ways = signInAgain(refusal, t)
  const place = useRef<HTMLDivElement>(null)
  const some = ways.length > 0
  useEffect(() => {
    // Not every environment has it (jsdom).
    if (some) place.current?.scrollIntoView?.({ block: 'center' })
  }, [some])
  if (!some) return null
  return (
    <div ref={place} className="mt-2" data-testid="sign-in-again">
      <Buttons>
        {ways.map((way) => (
          <Button key={way.key} kind="secondary" icon="LogIn" size="sm" onClick={way.go}>
            {way.label}
          </Button>
        ))}
      </Buttons>
    </div>
  )
}
