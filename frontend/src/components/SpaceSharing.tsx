/**
 * Sharing a space (since 0.10.0): the dialog "Share" of the shared module teilen (`vendor/nexteilen`), the same in every
 * nex app, on its routes under `/api/sharing` with nextasks' client. Every account of the server as a picture with its
 * name, the levels "Edit" and "Manage", "Has access" with everybody in the space; new people come from the operator
 * (plan "Teilen – Modul", decision 6: no invitation links, no invitations by mail in the page). Only who manages the
 * space shares it; the last of them stays while others are in it (the server says `share_last_manager`).
 *
 * One's own row only reads and offers "Leave" (teilen 0.1.1; alone too, the space then waits 30 days); afterwards to
 * "Today". "Leave the space" stays in the menus for everybody in a shared space (`useLeaveSpace` in `Menus.tsx`).
 */
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'

import { api } from '../api/client'
import { useEngine, useView } from '../state/sync'
import { ShareDialog } from '../vendor/nexteilen/ShareDialog'
import type { ShareRequest } from '../vendor/nexteilen/teilen'
import { NexuiLanguage } from '../vendor/nexui'

/** nextasks' client in the form the module asks for (its `ApiError` carries the module's code). */
const shareRequest: ShareRequest = (path, init) => api(path, init ?? {})

export function SpaceShareDialog({ spaceId, onClose }: { spaceId: string; onClose: () => void }) {
  const { i18n } = useTranslation()
  const engine = useEngine()
  const view = useView()
  const navigate = useNavigate()
  const space = view.space(spaceId)
  if (!space) return null
  return (
    <NexuiLanguage language={i18n.language}>
      <ShareDialog kind="space" id={spaceId} name={space.name} request={shareRequest} accountsHref="/settings/accounts" onChange={() => void engine.pull()} onLeave={() => {
          void engine.pull()
          navigate('/today')
        }} onClose={onClose} />
    </NexuiLanguage>
  )
}
