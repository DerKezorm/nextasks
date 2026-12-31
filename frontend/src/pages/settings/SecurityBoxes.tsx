/**
 * "Sign-in and security": the boxes come from the shared account module (konten 1.5.1, `SecurityBoxes`, E70): the
 * second factor with its recovery codes, the passkeys, "Signed-in devices", and after a password set through a link
 * "These devices still have access". Here only what nextasks hands in: its calls (`securityCalls`), its account, its
 * error words, its dates in the account's own time zone (`when`/`day`, E14/E65), and loading the account again after a
 * change.
 */
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { securityCalls, type Me } from '../../api/client'
import { problemText } from '../../lib/errors'
import { signInAgain } from '../../lib/freshSignIn'
import { useDay, useWhen } from '../../lib/useWhen'
import { useAuth } from '../../state/auth'
import {
  PasskeysBox as ModulePasskeysBox,
  RemainingAccess as ModuleRemainingAccess,
  SecondFactorBoxes,
  SecondFactorOffNotice as ModuleSecondFactorOffNotice,
  SessionsBox as ModuleSessionsBox,
  type SecurityAccount,
} from '../../vendor/nexkonten/SecurityBoxes'
import { areaPath } from './areas'

/** A success worth a sentence that is not the usual "saved" (thrown to end an action early). */
// eslint-disable-next-line react-refresh/only-export-components
export class Notice extends Error {}

/** What the module's boxes need to know of the own account. */
// eslint-disable-next-line react-refresh/only-export-components
export function securityAccount(me: Me): SecurityAccount {
  return {
    app: 'nextasks',
    name: me.name,
    withPassword: me.sign_in === 'password',
    totp: me.two_factor,
    factorState: me.factor_state,
    recoveryLeft: me.two_factor_recovery_left,
    passkeys: me.passkeys,
    passkeysAllowed: me.passkeys_allowed !== false,
    passkeysCanAdd: me.passkeys_can_add !== false,
    operator: me.role === 'operator',
  }
}

/** The app's ``t`` in the form the module's boxes take, and its dates in the account's own time zone (E14, E65). */
function useWords() {
  const { t, i18n } = useTranslation()
  const translate = useMemo(() => (key: string, values?: Record<string, unknown>) => t(key, values), [t])
  const moment = useWhen()
  const day = useDay()
  return { t: translate, language: i18n.language, when: (iso: string) => moment(iso), day: (iso: string) => day(iso) }
}

/** The second factor (authenticator app) and the recovery codes. */
export function SecondFactor({ me }: { me: Me }) {
  const { t, language } = useWords()
  const { refresh } = useAuth()
  return <SecondFactorBoxes t={t} problem={problemText} signInAgain={(error) => signInAgain(error, t)} language={language} account={securityAccount(me)} calls={securityCalls} onChanged={refresh} />
}

/** The own passkeys: list, add (one window: name and password, then the browser), remove; adding only where the
 * operator allows passkeys. */
export function PasskeysBox({ me }: { me: Me }) {
  const { t, language, when, day } = useWords()
  const { refresh } = useAuth()
  return <ModulePasskeysBox t={t} problem={problemText} signInAgain={(error) => signInAgain(error, t)} language={language} when={when} day={day} account={securityAccount(me)} calls={securityCalls} onChanged={refresh} signInHref={areaPath('sign-in')} />
}

/**
 * "Signed-in devices" (``account.sessions``): the module's box, with the moments and days in the account's own time
 * zone (E14, E65, ``useWhen``/``useDay``) and the network address the server keeps. "Sign out everywhere else" asks
 * once more in the box itself and stays grey while this browser is the only one.
 */
export function SessionsBox({ onEverywhere, busy = false }: { onEverywhere: () => Promise<unknown>; busy?: boolean }) {
  const { t, language, when, day } = useWords()
  return <ModuleSessionsBox t={t} problem={problemText} language={language} when={when} day={day} calls={securityCalls} onEverywhere={onEverywhere} busy={busy} />
}

/** After a password set through a link: what still has access, "Disconnect all", or put the list away. With nothing
 * left, the line that the operator made the link, where it was the operator's or the server's (``new_password_origin``);
 * after the own link, nothing. */
export function RemainingAccess({ origin, onDone }: { origin: string; onDone: () => void }) {
  const { t } = useWords()
  return <ModuleRemainingAccess t={t} problem={problemText} calls={securityCalls} onDone={onDone} byOperator={origin === 'operator' || origin === 'server'} />
}

/** The emergency switch is down (``NEXTASKS_SECOND_FACTOR_OFF``): said plainly, as long as the server says so. */
export function SecondFactorOffNotice({ on }: { on?: boolean }) {
  const { t } = useWords()
  return <ModuleSecondFactorOffNotice t={t} on={on} />
}
