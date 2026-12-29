/**
 * Settings, "My account", as nexnotes' (`pages/settings/AccountTab.tsx` there): Profile and Security as the shared
 * account module lays them out (`PAGES`, konten 0.3.6: its parts top to bottom, one under the other, with its
 * headings, hints and buttons), then nextasks' own parts after them (`APP_PAGES`: in the profile the time zone,
 * installing as an app and "Sign out" of this browser; under security the sign-in providers). Each area of the settings
 * shows its `part`.
 *
 * Built from the shared kit (`vendor/nexui`, bauplaene/ui): every topic a `Box` in its card, the providers the box of
 * the shared sign-in module (`MyProviders`, oidc 1.4.0), every button of the account module through `AccountButton`
 * (kind and symbol from `BUTTONS`, konten 0.3.8).
 * The profile saves display name, username and address with one button; a new username or address asks for the own
 * password first, an account without one for a fresh sign-in at its provider (konten 0.3.7).
 */
import { ShieldCheck, UserRound } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useSearchParams } from 'react-router-dom'

import { api, ApiError, authApi, type MyProvider } from '../../api/client'
import { TimeZone } from '../../components/AccountParts'
import { AccountButton } from '../../components/AccountButton'
import { Avatar } from '../../components/Avatar'
import { browserLanguage, BUILT_IN, changeLanguage, own as ownLanguages } from '../../i18n'
import { useLanguageOptions } from '../../vendor/nexsprachen/languages'
import { confirmOf } from '../../lib/accountButton'
import { errorText, problemText } from '../../lib/errors'
import { go } from '../../lib/go'
import { usePasswordConfirm } from '../../lib/passwordConfirm'
import { dayOf } from '../../lib/time'
import { useAuth } from '../../state/auth'
import { confirmLine, DISPLAY_NAME_MAX, EMAIL_MAX, fieldLabel, FIELDS, languageField, PAGES, PASSWORD_MIN, passwordChanged, screenFields, USERNAME_MAX } from '../../vendor/nexkonten/konten'
import { Box, Card, CheckboxRow, ConfirmDialog, Field, Notice, SelectField } from '../../vendor/nexui'
import { SignOutCard, UnconfirmedEmailBox } from '../../vendor/nexkonten/AccountCards'
import { MyProviders, type MyProviderCalls } from '../../vendor/nexoidc/MyProviders'
import { pagePart } from './accountPages'
import { Notice as Done, PasskeysBox, RemainingAccess, SecondFactor, SecondFactorOffNotice, SessionsBox } from './SecurityBoxes'
import { SignInAgain } from './SignInAgain'

/** The calls of the box "Sign-in providers"; a constant, so that the box reads its list once. */
const PROVIDER_CALLS: MyProviderCalls<MyProvider> = { mine: authApi.myProviders, link: authApi.linkStart, unlink: authApi.unlink }

/** The part of "My account" an area of the settings shows. */
export type AccountPart = 'profile' | 'security'

export function AccountTab({ part }: { part: AccountPart }) {
  const { t, i18n } = useTranslation()
  const translate = useMemo(() => (key: string, values?: Record<string, unknown>) => t(key, values), [t])
  const { me, setMe, refresh } = useAuth()
  const [params] = useSearchParams()
  const [name, setName] = useState(me?.display_name ?? '')
  const [username, setUsername] = useState(me?.name ?? '')
  const [email, setEmail] = useState(me?.email ?? '')
  /** A new username or address asks for the own password (or a fresh sign-in) first (the shared account module). */
  const [confirming, setConfirming] = useState(false)
  const [own, setOwn] = useState('')
  /** Taking the offered address of a provider asks for the own password first. */
  const [taking, setTaking] = useState(false)
  /** Only for the name in an offered address the server kept without its provider's name. */
  const [providers, setProviders] = useState<MyProvider[]>([])
  const nameless = Boolean(me?.provider_email && !me.provider_email_from)
  useEffect(() => {
    if (nameless) authApi.myProviders().then(setProviders, () => setProviders([]))
  }, [nameless])
  const [changing, setChanging] = useState(false)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const again = usePasswordConfirm(next)
  const [done, setDone] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  /** The providers of a refused change that needs a fresh sign-in: an account without a password has nothing to type. */
  const [signInAt, setSignInAt] = useState<unknown>(null)
  const [dialogProblem, setDialogProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Built-in languages at once, the operator's own as soon as the server answered (the shared module sprachen).
  const languages = useLanguageOptions(ownLanguages, BUILT_IN)
  const languageChoice = languageField(me?.language, languages, t)

  if (!me) return null
  const withPassword = me.sign_in === 'password'

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true)
    setProblem(null)
    setSignInAt(null)
    setDone(null)
    try {
      await action()
      setDone(success || null)
      await refresh()
      return true
    } catch (error) {
      if (error instanceof Done) {
        setDone(error.message)
        await refresh()
        return true
      }
      setProblem(problemText(error))
      if (error instanceof ApiError && error.code === 'fresh_sign_in_required') setSignInAt(error.values.providers)
      return false
    } finally {
      setBusy(false)
    }
  }

  // The provider's name the server kept with the offer (konten 0.3.4); without one the linked provider's.
  const offerFrom = me.provider_email_from || (providers.find((entry) => entry.linked)?.label ?? '')
  const takeOffer = (password: string) =>
    run(async () => {
      const saved = await authApi.takeProviderEmail(password)
      setEmail(saved.email)
      setMe(saved)
      if (saved.pending_email) throw new Done(t('account.emailConfirmSent', { email: saved.pending_email }))
    }, t('me.emailTaken'))

  /** The hints under a field of the profile, each joined to it by aria-describedby (konten 0.3.7, `screenFields`). */
  const hintsOf = (field: 'displayName' | 'username' | 'email') => (screenFields('profile').find((entry) => entry.field === field)?.hints ?? []).map((key) => t(key))

  const saveProfile = (password: string) =>
    run(async () => {
      const before = me.pending_email ?? ''
      const typed = email.trim()
      const saved = await authApi.profile({
        display_name: name.trim(),
        ...(username.trim().toLowerCase() !== me.name ? { name: username.trim() } : {}),
        ...(typed.toLowerCase() !== (me.email ?? '').toLowerCase() && typed ? { email: typed } : {}),
        ...(password ? { password } : {}),
      })
      // An address emptied is taken away, with the own password like a new one (konten 0.3.10).
      const cleared = !typed && me.email ? await api<unknown>('/api/me/email', { method: 'DELETE', body: { password } }).then(() => authApi.me()) : saved
      setName(cleared.display_name)
      setUsername(cleared.name)
      setEmail(cleared.email)
      setMe(cleared)
      if (cleared.pending_email && cleared.pending_email !== before) {
        // With a mail server the new address waits for its link; until then the old one counts.
        throw new Done(t('account.emailConfirmSent', { email: cleared.pending_email }))
      }
    }, t('me.profile.done'))

  const closePassword = () => {
    setChanging(false)
    setCurrent('')
    setNext('')
    again.clear()
    setDialogProblem(null)
  }

  // "Last changed on …" under the password (konten 0.3.10, `PAGES.security` part `password`, `line`).
  const changed = passwordChanged(me.password_changed_at)
  const changedLine = t(changed.text, changed.date ? { day: dayOf(changed.date, i18n.language) } : {})
  const picture = pagePart('profile', 'picture')
  const unchanged = name.trim() === (me.display_name ?? '') && email.trim().toLowerCase() === (me.email ?? '').toLowerCase() && username.trim().toLowerCase() === me.name

  return (
    <div className="space-y-6">
      <SecondFactorOffNotice on={me.second_factor_off} />
      {me.new_password_origin && <RemainingAccess origin={me.new_password_origin} onDone={() => void refresh()} />}
      <div aria-live="polite" className="space-y-2 empty:hidden">
        {problem && (
          <Notice tone="danger">
            {problem}
            <SignInAgain providers={signInAt} />
          </Notice>
        )}
        {done && <Notice tone="ok">{done}</Notice>}
      </div>

      {part === 'profile' && (
        <Card id="profile" icon={UserRound} title={t(PAGES.profile.title)}>
          <Box
            title={t(picture.title)}
            hint={t(picture.hint)}
            testId="profile-picture"
            actions={
              <>
                <AccountButton
                  name="account.pictureUpload"
                  accept="image/jpeg,image/png,image/webp,image/gif,image/bmp,image/heic,image/heif,image/avif,.heic,.heif"
                  testId="picture"
                  disabled={busy}
                  onFile={(file) => void run(async () => setMe(await authApi.avatar(file)), t('me.profile.saved'))}
                />
                {me.avatar && <AccountButton name="account.pictureRemove" disabled={busy} onClick={() => void run(async () => setMe(await authApi.removeAvatar()), t('me.profile.removed'))} />}
              </>
            }
          >
            <Avatar person={me} className="h-14 w-14 text-2xl" />
          </Box>
          {/* One under the other, also on a wide screen (`layout: 'stacked'`). One button saves display name,
              username and email together, never leaving a field (konten 0.3.7, `PAGES.profile.save`); a new username
              or address asks for the password first (`confirmOnSave`). */}
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault()
              const changed = { username: username.trim().toLowerCase() !== me.name, email: email.trim().toLowerCase() !== (me.email ?? '').toLowerCase() }
              const weighty = PAGES.profile.confirmOnSave.some((field) => changed[field as keyof typeof changed])
              if (weighty) {
                setOwn('')
                return setConfirming(true)
              }
              void saveProfile('')
            }}
          >
            <Field label={t(pagePart('profile', 'displayName').title)} value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" maxLength={DISPLAY_NAME_MAX} hints={hintsOf('displayName')} />
            <Field
              label={t(pagePart('profile', 'username').title)}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
              maxLength={USERNAME_MAX}
              hints={me.former_name ? [...hintsOf('username'), t('account.formerUsername')] : hintsOf('username')}
            />
            <Field label={t(pagePart('profile', 'email').title)} value={email} onChange={(event) => setEmail(event.target.value)} type="email" autoComplete="email" maxLength={EMAIL_MAX} hints={hintsOf('email')} />
            {me.pending_email && (
              <Box
                title={t('account.emailPending', { email: me.pending_email })}
                testId="email-pending"
                actions={
                  <>
                    <AccountButton name="account.emailResend" disabled={busy} onClick={() => void run(() => authApi.resendEmail(), t('account.emailConfirmSent', { email: me.pending_email }))} />
                    <AccountButton name="account.emailWithdraw" disabled={busy} onClick={() => void run(() => authApi.withdrawEmail(), '')} />
                  </>
                }
              />
            )}
            {me.email_needs_proof && !me.pending_email && (
              <UnconfirmedEmailBox
                t={translate}
                email={me.email}
                errorText={problemText}
                onSend={async () => {
                  await authApi.proveEmail()
                  await refresh()
                }}
              />
            )}
            <div>
              <AccountButton name="account.save" type="submit" testId="profile-save" disabled={busy || unchanged}>
                {t(PAGES.profile.saveButton)}
              </AccountButton>
            </div>
          </form>
          {confirming && (
            <ConfirmDialog
              title={t('account.save')}
              text={t(confirmLine(withPassword))}
              confirm={confirmOf('account.save', t('account.save'))}
              cancel={t('common.cancel')}
              closeLabel={t('common.close')}
              confirmDisabled={withPassword && !own}
              onCancel={() => setConfirming(false)}
              onConfirm={() => {
                setConfirming(false)
                void saveProfile(own)
                setOwn('')
              }}
            >
              {withPassword && <Field label={t('account.password')} value={own} onChange={(event) => setOwn(event.target.value)} type="password" autoComplete="current-password" />}
            </ConfirmDialog>
          )}
          {me.provider_email && (
            // The shared account module (0.3.3; the provider's name since 0.3.4): an account with a password is only
            // offered the address and takes it like a change of address, with its password; "No, thanks" holds for
            // this address for good.
            <Box
              title={t(pagePart('profile', 'providerEmailOffer').title, { provider: offerFrom })}
              hint={me.provider_email}
              testId="mail-offer"
              actions={
                <>
                  <AccountButton name="account.providerEmailTake" disabled={busy} onClick={() => (withPassword ? setTaking(true) : void takeOffer(''))} />
                  <AccountButton name="account.providerEmailDismiss" disabled={busy} onClick={() => void run(() => authApi.declineProviderEmail(), t('me.emailDeclined'))} />
                </>
              }
            />
          )}
          {taking && (
            <ConfirmDialog
              title={t('account.providerEmailTake')}
              text={t(confirmLine(true))}
              confirm={confirmOf('account.providerEmailTake', t('account.providerEmailTake'))}
              cancel={t('common.cancel')}
              closeLabel={t('common.close')}
              confirmDisabled={!own}
              onCancel={() => setTaking(false)}
              onConfirm={() => {
                setTaking(false)
                void takeOffer(own)
                setOwn('')
              }}
            >
              <Field label={t('account.password')} value={own} onChange={(event) => setOwn(event.target.value)} type="password" autoComplete="current-password" />
            </ConfirmDialog>
          )}
          {/* The language the account keeps, "" as "As the browser", never the page's (konten 1.2.0, languageField). */}
          <SelectField
            label={t(pagePart('profile', 'language').title)}
            value={languageChoice.value}
            hints={[t(FIELDS.language.hint)]}
            data-testid="language-select"
            options={languageChoice.choices}
            onChange={(event) => {
              const code = event.target.value
              void run(async () => {
                const saved = await authApi.language(code)
                setMe(saved)
                await changeLanguage(code || browserLanguage(), !!code)
              }, '')
            }}
          />
          {/* The time zone of the account under the language (plan "Einstellungen", E14): due times are meant in it. */}
          <TimeZone />
          <p className="m-0 text-xs leading-4 text-[var(--nexui-text-muted)]" data-testid="profile-role">
            {t(pagePart('profile', 'role').title)}: {t(me.role === 'operator' ? 'account.roleOperator' : 'account.roleMember')}
          </p>
        </Card>
      )}

      {/* "Abmelden" of the module after the profile (plan "Einstellungen", Profil): its sentence with nextasks' word. */}
      {part === 'profile' && <SignOut viaProvider={me.sign_in === 'oidc'} />}

      {part === 'security' && (
        <Card id="security" icon={ShieldCheck} title={t(PAGES.security.title)}>
          {me.second_factor_setup_required && <Notice tone="warn">{t('me.setupFirst')}</Notice>}

          {withPassword && (
            <Box
              title={t(pagePart('security', 'password').title)}
              hint={changedLine}
              testId="password-row"
              actions={
                <AccountButton
                  name="account.passwordChange"
                  testId="password-change"
                  onClick={() => {
                    setDone(null)
                    setChanging(true)
                  }}
                />
              }
            />
          )}
          {changing && (
            <ConfirmDialog
              title={t('account.passwordChange')}
              confirm={confirmOf('account.passwordChange', t('account.passwordChange'))}
              cancel={t('common.cancel')}
              closeLabel={t('common.close')}
              busy={busy}
              error={dialogProblem}
              onCancel={closePassword}
              onConfirm={() => {
                if (!current) return setDialogProblem(errorText('current_password_missing'))
                if (next.length < (me.min_password ?? PASSWORD_MIN)) return setDialogProblem(errorText('password_too_short', { minimum: me.min_password ?? PASSWORD_MIN }))
                setDialogProblem(null)
                if (!again.matches()) return
                void run(async () => {
                  await authApi.password(current, next, again.confirm)
                }, t('me.password.done')).then((ok) => {
                  if (ok) closePassword()
                })
              }}
            >
              <Field label={t(FIELDS.currentPassword.label)} value={current} onChange={(event) => setCurrent(event.target.value)} type="password" autoComplete="current-password" />
              <Field label={t(fieldLabel('change', 'newPassword'))} value={next} onChange={(event) => setNext(event.target.value)} type="password" autoComplete="new-password" hints={[t('account.passwordRules', { minimum: me.min_password ?? PASSWORD_MIN })]} />
              <Field
                label={t(FIELDS.passwordRepeat.label)}
                name="password_confirm"
                value={again.confirm}
                onChange={(event) => again.setConfirm(event.target.value)}
                type="password"
                autoComplete="new-password"
                error={again.mismatch ? t('account.passwordMismatch') : undefined}
              />
            </ConfirmDialog>
          )}

          <SecondFactor me={me} />

          <PasskeysBox me={me} />

          <SessionsBox busy={busy} onEverywhere={() => run(() => authApi.logoutEverywhere(), t('me.sessions.done'))} />

          <CheckboxRow
            label={t(pagePart('security', 'newSignInMail').title)}
            hint={t(pagePart('security', 'newSignInMail').hint)}
            checked={me.new_sign_in_mail !== false}
            disabled={busy}
            testId="new-sign-in-mail"
            onChange={(on) => void run(async () => setMe(await authApi.newSignInMail(on)), '')}
          />

          {/* nextasks' own part comes after the module's (`pageOrder`): the providers, the box of the module oidc. How the
              account proves itself before it links says the server per row; the way back from a provider lands here with
              `?linked=<short name>` or `?error=<code>`, and the box says what came of it. */}
          <MyProviders<MyProvider> t={translate} calls={PROVIDER_CALLS} problem={problemText} linked={params.get('linked')} error={params.get('error')} onChanged={refresh} go={go} />
        </Card>
      )}

      {/* While the second factor is still to be set up, Security is the only page open: the way out has to be here too. */}
      {part === 'security' && me.second_factor_setup_required && <SignOut viaProvider={me.sign_in === 'oidc'} />}
    </div>
  )
}

/**
 * "Sign out", the one button for it, here at the end of the profile as in nexnotes; on a phone the settings are the
 * same page. A provider's own session stays: only nextasks ends.
 */
/** "Abmelden" of the shared account module (konten 1.1.0 `SignOutCard`): its sentence with nextasks' word for what it
 * keeps; with a provider the line that the provider keeps its own session. */
function SignOut({ viaProvider }: { viaProvider: boolean }) {
  const { t } = useTranslation()
  const { signOut } = useAuth()
  const navigate = useNavigate()
  const translate = useMemo(() => (key: string, values?: Record<string, unknown>) => t(key, values), [t])
  return <SignOutCard t={translate} things={t('settings.things')} provider={viaProvider} onSignOut={() => signOut().then(() => navigate('/login', { replace: true }))} />
}
