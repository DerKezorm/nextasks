/**
 * "Aus Immich" in a task's details (the shared module immich): the button beside "Datei anhängen" and the dialog.
 * `useImmichPicking(reminderId, say)` gives whether it may be offered (the account's Immich connected), whether the
 * dialog is open, the way to open it, and the dialog itself (put it anywhere in the details).
 *
 * The dialog stays open while the server copies the chosen files from Immich ("Übernehmen" busy), one after the other
 * (`takeFromImmich`); each that came is an attachment of the task at once (`engine.adopt`, the way an upload's answer
 * is), and every other device hears of it through `/changes`. A task the server does not have yet (made a moment ago,
 * still in the queue) goes first; one that still waits is said instead. What the server refused is said in the
 * details' line of problems in nextasks' words (too large, the task gone) or the module's (Immich's own refusals).
 */
import { useCallback, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { errorText } from '../lib/errors'
import { useEngine } from '../state/sync'
import { ImmichPicker, problemText, useImmichTexts, type ImmichAsset } from '../vendor/neximmich'
import { immichRequest, takeFromImmich, useImmich } from './api'

export type ImmichPicking = {
  /** "Aus Immich" may be offered: the account's Immich is connected. */
  connected: boolean
  /** The dialog is open (the details leave the keys to it). */
  picking: boolean
  open: () => void
  /** The dialog while it is open, else null. */
  element: ReactNode
}

/** A refusal in words: the module's for its own codes (`immich_…`), nextasks' for the way of an upload. */
function refusalText(error: unknown, texts: ReturnType<typeof useImmichTexts>): string {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string' && code.startsWith('immich_')) return problemText(texts.texts, error, texts.code)
  const values = { ...((error as { values?: Record<string, unknown> } | null)?.values ?? {}) }
  if (typeof values.max_bytes === 'number') values.max_mb = Math.round(values.max_bytes / 1024 / 1024)
  return errorText(typeof code === 'string' && code ? code : 'internal_error', values)
}

// eslint-disable-next-line react-refresh/only-export-components
export function useImmichPicking(reminderId: string, say: (problem: string | null) => void): ImmichPicking {
  const { t, i18n } = useTranslation()
  const engine = useEngine()
  const immich = useImmich()
  const texts = useImmichTexts(i18n.language)
  const [picking, setPicking] = useState(false)
  const connected = immich?.state === 'connected'

  const open = useCallback(async () => {
    say(null)
    if (engine.waiting('reminder', reminderId)) await engine.flush()
    if (engine.waiting('reminder', reminderId)) return say(t('detail.immichWaits'))
    setPicking(true)
  }, [engine, reminderId, say, t])

  const element =
    picking && immich && connected ? (
      <ImmichPicker
        request={immichRequest}
        info={immich.picker}
        app="nextasks"
        language={i18n.language}
        onPick={async (assets, form) => {
          const refused: { asset: ImmichAsset; error: unknown }[] = []
          const done = await takeFromImmich(assets, form, reminderId, (error, asset) => refused.push({ asset, error }))
          engine.adopt(done.flatMap((result) => (result?.current ? [result.current] : [])))
          if (refused.length) {
            const [first] = refused
            const reason = refusalText(first.error, texts)
            say(refused.length === 1 ? t('detail.immichRefused', { name: first.asset.name, reason }) : t('detail.immichRefusedMore', { count: refused.length, name: first.asset.name, reason }))
          }
        }}
        onClose={() => setPicking(false)}
      />
    ) : null

  return { connected, picking, open: () => void open(), element }
}

/** The button "Aus Immich" beside "Datei anhängen", in its look. */
export function ImmichFromButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation()
  return (
    <button type="button" className="text-xs font-medium text-accent-400 hover:underline" onClick={onClick} data-testid="immich-from">
      {t('detail.immichFrom')}
    </button>
  )
}
