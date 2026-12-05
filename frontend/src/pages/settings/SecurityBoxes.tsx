/**
 * "Sign-in and security": the boxes come from the shared account module (konten 1.4.0, `SecurityBoxes`, E70): the
 * second factor with its recovery codes, the passkeys, "Signed-in devices", and after a password set through a link
 * "These devices still have access". Here only what nextasks hands in: its calls (`securityCalls`), its account, its
 * error words, and loading the account again after a change. "Signed-in devices" stays nextasks' own for now (below).
 */
import { Monitor, Smartphone } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { authApi, securityCalls, type Me, type SessionEntry } from '../../api/client'
import { AccountButton } from '../../components/AccountButton'
import { problemText } from '../../lib/errors'
import { useWhen } from '../../lib/useWhen'
import { useAuth } from '../../state/auth'
import {
  PasskeysBox as ModulePasskeysBox,
  RemainingAccess as ModuleRemainingAccess,
  SecondFactorBoxes,
  SecondFactorOffNotice as ModuleSecondFactorOffNotice,
  type SecurityAccount,
} from '../../vendor/nexkonten/SecurityBoxes'
import { Badge, Box, Notice as Message, Row, Rows } from '../../vendor/nexui'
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

/** The app's ``t`` in the form the module's boxes take. */
function useWords() {
  const { t, i18n } = useTranslation()
  const translate = useMemo(() => (key: string, values?: Record<string, unknown>) => t(key, values), [t])
  return { t: translate, language: i18n.language }
}

/** The second factor (authenticator app) and the recovery codes. */
export function SecondFactor({ me }: { me: Me }) {
  const { t, language } = useWords()
  const { refresh } = useAuth()
  return <SecondFactorBoxes t={t} problem={problemText} language={language} account={securityAccount(me)} calls={securityCalls} onChanged={refresh} />
}

/** The own passkeys: list, add (one window: name and password, then the browser), remove; adding only where the
 * operator allows passkeys. */
export function PasskeysBox({ me }: { me: Me }) {
  const { t, language } = useWords()
  const { refresh } = useAuth()
  return <ModulePasskeysBox t={t} problem={problemText} language={language} account={securityAccount(me)} calls={securityCalls} onChanged={refresh} signInHref={areaPath('sign-in')} />
}

/**
 * "Signed-in devices" (``account.sessions``): browsers and paired devices, this browser marked, each signed out alone;
 * under them what "Sign out everywhere else" ends and what stays, and the button. Still nextasks' own, not the
 * module's ``SessionsBox``: it writes the moments in the account's own time zone (E14, E65, ``useWhen``), and the
 * module's box takes no ``when`` yet (it writes them in the browser's zone).
 */
export function SessionsBox({ onEverywhere, busy = false }: { onEverywhere: () => Promise<unknown>; busy?: boolean }) {
  const { t } = useTranslation()
  const when = useWhen()
  const [rows, setRows] = useState<SessionEntry[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const load = useCallback(() => {
    authApi.sessions().then(setRows, () => setRows([]))
  }, [])
  useEffect(load, [load])
  if (rows === null) return null
  return (
    <Box
      title={t('account.sessions')}
      hint={t('account.signOutEverywhereHint')}
      testId="sessions"
      actions={<AccountButton name="account.signOutEverywhere" disabled={busy} testId="sign-out-everywhere" onClick={() => void onEverywhere().then(load)} />}
    >
      <Rows label={t('account.sessions')}>
        {rows.map((row) => (
          <Row
            key={row.uid}
            icon={row.device ? Smartphone : Monitor}
            name={<span title={row.label}>{row.device ? `${t('account.sessionDevice')}: ${row.label}` : row.label || t('account.sessions')}</span>}
            badge={row.current ? <Badge tone="on">{t('account.sessionThis')}</Badge> : undefined}
            detail={row.current ? undefined : when(row.last_seen_at ?? row.created_at)}
            action={
              !row.current && (
                <AccountButton
                  name="account.sessionSignOut"
                  onClick={() => {
                    setProblem(null)
                    authApi.endSession(row.uid).then(load, (error) => setProblem(problemText(error)))
                  }}
                />
              )
            }
          />
        ))}
      </Rows>
      {problem && <Message tone="danger">{problem}</Message>}
    </Box>
  )
}

/** After a password set through a link: what still has access, "Disconnect all", or put the list away. */
export function RemainingAccess({ onDone }: { onDone: () => void }) {
  const { t } = useWords()
  return <ModuleRemainingAccess t={t} problem={problemText} calls={securityCalls} onDone={onDone} />
}

/** The emergency switch is down (``NEXTASKS_SECOND_FACTOR_OFF``): said plainly, as long as the server says so. */
export function SecondFactorOffNotice({ on }: { on?: boolean }) {
  const { t } = useWords()
  return <ModuleSecondFactorOffNotice t={t} on={on} />
}
