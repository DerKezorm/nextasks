/**
 * nextasks' side of the shared module immich (`vendor/neximmich`) in the page: its client for the module's routes
 * (`/api/immich`, with the tab in every request), what the page knows of the account's connection (`useImmich`, asked
 * once per account and kept up to date by the card under Mein Konto › Verbindungen), and taking the chosen files into
 * a task (`takeFromImmich`). "Aus Immich" shows only while the connection says `connected`.
 */
import { useEffect, useSyncExternalStore } from 'react'

import { api, ApiError } from '../api/client'
import { useAuth } from '../state/auth'
import type { Result } from '../sync/types'
import { uuid4 } from '../sync/uuid'
import { IMMICH_BASE, type ImmichAsset, type ImmichForm, type ImmichRequest, type ImmichState } from '../vendor/neximmich'

export const immichRequest: ImmichRequest = <T,>(path: string, init: Parameters<ImmichRequest>[1] = {}) =>
  api<T>(path, { method: init.method, body: init.body, query: init.query })

let known: ImmichState | null = null
let owner: number | null = null
let asking: Promise<void> | null = null
const listeners = new Set<() => void>()

function publish(): void {
  for (const listener of listeners) listener()
}

/** The connection as the server says it now (and everybody who shows "Aus Immich" hears it). */
export function keepImmich(state: ImmichState | null): void {
  known = state
  publish()
}

/** Asks the server once per account (again with `fresh`); a refusal leaves "Aus Immich" away. */
export function loadImmich(fresh = false): Promise<void> {
  if (asking && !fresh) return asking
  const asked = owner
  asking = immichRequest<ImmichState>(IMMICH_BASE).then(
    (state) => void (owner === asked && keepImmich(state)),
    () => void (owner === asked && keepImmich(null)),
  )
  return asking
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The account's connection, or null while it is not known (or Immich is not there for it). */
export function useImmich(): ImmichState | null {
  const { me } = useAuth()
  const id = me?.id ?? null
  useEffect(() => {
    if (id === owner && (asking || id === null)) return
    owner = id
    asking = null
    keepImmich(null)
    if (id !== null) void loadImmich()
  }, [id])
  return useSyncExternalStore(subscribe, () => (owner === id ? known : null))
}

/** Forgets what the page knew (another account, the tests). */
export function forgetImmich(): void {
  known = null
  owner = null
  asking = null
  publish()
}

/**
 * The chosen files into the task, one after the other: the server fetches each from Immich and keeps it the way of
 * `POST /api/app/1/files` (the way of an upload). What came is the attachment as a change (`Result.current`), in the
 * order chosen, null where one was refused (`onRefused` says why).
 */
export async function takeFromImmich(
  assets: ImmichAsset[],
  form: ImmichForm,
  reminderId: string,
  onRefused: (error: unknown, asset: ImmichAsset) => void,
): Promise<(Result | null)[]> {
  const done: (Result | null)[] = []
  for (const asset of assets) {
    try {
      done.push(await api<Result>(`${IMMICH_BASE}/assets/${encodeURIComponent(asset.id)}/take`, { method: 'POST', body: { form, target: { reminder_id: reminderId, id: uuid4() } } }))
    } catch (error) {
      onRefused(error instanceof ApiError ? error : new ApiError(0, 'internal_error'), asset)
      done.push(null)
    }
  }
  return done
}
