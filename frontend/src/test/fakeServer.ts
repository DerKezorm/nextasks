/**
 * A stand-in for the nextasks server: `/api/app/1` after the contract (`vertrag-block1.md`), with cursors, clocks
 * per field, tombstones, rights, `complete` with repetition, files, invitations and pairing, plus the few older paths
 * the frame needs (who is signed in, settings). Tests talk to it through `fetch`; `npm run dev` with `VITE_FAKE=1`
 * puts it in front of the page instead of a real server.
 *
 * It follows the same rules as the web (`sync/merge.ts`, `sync/complete.ts`), so it proves the web keeps the
 * contract, not that a second implementation agrees; the server's own tests do that against the shared test sets.
 */
import { applyComplete, type CompleteWorld, type Stored } from '../sync/complete'
import { cleanTags, cleanText, fresh, REQUIRED, SERVER_ONLY, textLength } from '../sync/fields'
import { mergeInto } from '../sync/merge'
import { isValidKey, keyAtEnd } from '../sync/position'
import { parseRule } from '../sync/repeat'
import { TILE_IDS } from '../sync/tiles'
import type { Clock, CompleteOp, Data, DeleteOp, Item, Kind, Op, PositionOp, PutOp, Result } from '../sync/types'
import { uuid4 } from '../sync/uuid'

export interface Account {
  id: number
  name: string | null
  username: string
  operator: boolean
  timezone: string
  language: string
  avatar_hash: string | null
  password: string
  /** The operator asks for a second factor and this account has none yet. */
  setupRequired?: boolean
  /** Signs in only at a provider, without a password of its own. */
  viaProvider?: boolean
  /** What the server says of its second factor (``factor_state``), "none" when not set. */
  factorState?: string
}

interface Row {
  kind: Kind
  id: string
  data: Data
  clock: Clock
  cursor: number
  /** list_pref, space_pref, filter, tile_pref: whose it is. */
  owner?: number
  trashed_at?: number
}

interface Answer {
  status: number
  body?: unknown
  blob?: Blob
  headers?: Record<string, string>
}

interface Failure {
  /** `METHOD /path` (path without the query) or just `/path`. */
  match: string
  status: number
  code: string
  retryAfter?: number
  times: number
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const BASE = '/api/app/1'
/** Kinds that belong to one account; the others never see them. */
const OWN: Kind[] = ['list_pref', 'space_pref', 'filter', 'tile_pref']
/** Own kinds outside any space (contract 0.5, only with the feature `filters`). */
const ACCOUNT_KINDS: Kind[] = ['filter', 'tile_pref']

function error(status: number, code: string, extra: Record<string, unknown> = {}): Answer {
  return { status, body: { detail: { code, message: code.replace(/_/g, ' '), ...extra } } }
}

function hashOf(bytes: Uint8Array): string {
  // Not sha256: a fake only needs the same file to give the same answer.
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (const b of bytes) {
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ b, 0x5bd1e995) >>> 0
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).repeat(4)
}

export class FakeServer {
  cursor = 0
  /** A `since` below this answers 410 (tombstones cleared). */
  oldest = 0
  /** The server's clock. */
  clock: () => number = () => Date.now()
  accounts = new Map<number, Account>()
  /** The account of the browser's session; null: signed out. */
  session: number | null = null
  rows = new Map<string, Row>()
  tombs = new Map<string, { kind: Kind; id: string; cursor: number; space_id: string | null; owner?: number }>()
  /** Entries `deleted: true` for one account (it left a space, or a record moved out of its sight). */
  hidden: { account: number; kind: Kind; id: string; cursor: number }[] = []
  results = new Map<string, Result>()
  invites = new Map<string, { id: string; space_id: string; expires_at: string; created_by: number; used: boolean }>()
  files = new Map<string, Blob>()
  devices: { id: string; account: number; name: string; created_at: string; last_seen: string | null }[] = []
  pairings = new Map<string, { id: string; account: number; code: string; state: 'waiting' | 'connected' | 'expired'; device: string | null; expires_at: string }>()
  webpush: { id: number; account: number; endpoint: string; agent: string; since: string }[] = []
  /** Notifications per account (`/api/notify`): the mail address and its confirmation, the choices, the times. */
  notify = new Map<number, { address: string; confirmed: boolean; pending: string; suggestion: string; routes: Record<string, string[]>; schedules: Record<string, { time: string; weekday: number }>; lastOk: string | null }>()
  /** The focus of the day per account (`/api/focus`): ids, kept for today only. */
  focus = new Map<number, string[]>()
  /** What `/api/stats` answers (the right column of "Today"); null: 404, as an older server. */
  stats: unknown = null
  /** What `/api/lists/{id}/suggestions` answers per list; a list without an entry: 404. */
  suggestions = new Map<string, unknown>()
  /** The tasks `/api/sweep` offers; null: 404, as an older server. Kept ones (`POST /api/sweep/keep`) drop out. */
  sweep: { id: string; [key: string]: unknown }[] | null = null
  kept = new Set<string>()
  /** Further sessions `/api/auth/sessions` lists after the current one. */
  otherSessions: Record<string, unknown>[] = []
  /** What `/api/reminders/{id}/history` answers per task (events of the history); none: an empty one. */
  history = new Map<string, unknown[]>()
  /** What it answers as `comments_via` per task (comment id → `mcp:<key name>`); none: none. */
  commentsVia = new Map<string, Record<string, string>>()
  /** Mails the fake server "sent": to, what. */
  mails: { to: string; kind: string; token?: string }[] = []
  settings: Record<string, unknown> = {
    app_enabled: true,
    app_pairing_allowed: true,
    invites_enabled: true,
    public_url: '',
    password_login: true,
    two_factor_required: false,
    backup_schedule: 'off',
    backup_keep: 7,
    smtp_host: '',
    smtp_port: 587,
    smtp_security: 'starttls',
    smtp_user: '',
    smtp_password_set: false,
    smtp_from: '',
    api_tokens_allowed: true,
    upload_max_mb: 50,
    upload_ceiling_mb: 50,
    strip_location: true,
    update_check: false,
  }
  features = ['changes', 'batch', 'files', 'wait', 'invites', 'webpush', 'space_prefs', 'filters', 'comments', 'list_sort']
  limits = { attachment_bytes: 50 * 1024 * 1024 }
  /** The account's Immich (the shared module immich, `/api/immich`): its state and what the timeline holds; a code in
   * `refuse` answers "take" of that asset with nextasks' refusal. null: the server has no Immich (404, as an older one). */
  immich: { state: string; assets: { id: string; kind: 'image' | 'video'; name: string; size: number | null; taken_at: string; duration_ms: number | null }[]; refuse: Record<string, [number, string]> } | null = null
  failures: Failure[] = []
  requests: { method: string; path: string; body: unknown }[] = []
  /** The operator's own languages (`/api/locales`, the shared module sprachen): code -> name, texts, and the
   * `X-Nextasks-Client` each change came with. */
  locales = new Map<string, { name: string; texts: Record<string, unknown> }>()
  localeClients: string[] = []
  /** What `/api/auth/me` says of adding a passkey here (E49: a public https address, or the page on localhost). */
  passkeysCanAdd = true
  /** The own passkeys and recovery codes left, as `/api/auth/me` counts them (konten 1.4.0). */
  ownFactor = { passkeys: 0, recoveryLeft: 0 }
  /** What the password step answers instead of signing in (`{ second_factor: true, passkey?, code? }`); null signs in. */
  secondStep: Record<string, unknown> | null = null
  /** How long `/wait` waits without news, ms. */
  waitMs = 25_000
  /** Answers on their way. */
  pending = 0
  /** No account yet: the page sets nextasks up (`GET /api/setup` says so). */
  needsSetup = false
  /** What the operator's list (`GET /api/accounts`) adds to an account's row: address, second factor, providers. */
  listed = new Map<number, Record<string, unknown>>()
  private waiters = new Set<() => void>()
  private nextAccount = 1

  // ---- Building a world ---------------------------------------------------------------------------------------------

  iso(ms = this.clock()): string {
    return new Date(ms).toISOString()
  }

  private bump(): number {
    this.cursor += 1
    for (const wake of this.waiters) wake()
    return this.cursor
  }

  /** An account with its space "Privat" and the first list in it. */
  addAccount(name: string, options: Partial<Pick<Account, 'operator' | 'language' | 'timezone' | 'password' | 'username'>> & { privateId?: string; firstListId?: string } = {}): number {
    const id = this.nextAccount++
    const language = options.language ?? 'en'
    this.accounts.set(id, { id, name, username: options.username ?? name.toLowerCase(), operator: options.operator ?? id === 1, timezone: options.timezone ?? 'Europe/Berlin', language, avatar_hash: null, password: options.password ?? 'password-123' })
    const space = this.addSpace(language === 'de' ? 'Privat' : 'Private', id, { private: true, id: options.privateId })
    this.addList(space, language === 'de' ? 'Aufgaben' : 'Tasks', { id: options.firstListId })
    return id
  }

  private set(kind: Kind, id: string, data: Data, owner?: number): Row {
    const made = fresh(kind, id)
    const row: Row = { kind, id, data: { ...made.data, ...data, id }, clock: made.clock, cursor: this.bump(), owner }
    for (const key of Object.keys(row.clock)) row.clock[key] = 1
    this.rows.set(owner !== undefined ? `${kind}:${owner}:${id}` : `${kind}:${id}`, row)
    return row
  }

  /** A person's own setting (`list_pref`, `space_pref`, `tile_pref`) as if made on another device. */
  addPref(kind: 'list_pref' | 'space_pref' | 'tile_pref', id: string, owner: number, data: Data): void {
    this.set(kind, id, data, owner)
  }

  /** An own filter as if made on another device: at the end of the owner's filters. */
  addFilter(owner: number, name: string, rules: Data = {}, data: Data = {}, id = uuid4()): string {
    const siblings = [...this.rows.values()].filter((r) => r.kind === 'filter' && r.owner === owner).map((r) => ({ position: r.data.position as string }))
    this.set('filter', id, { name, rules, position: keyAtEnd(siblings), ...data }, owner)
    return id
  }

  addSpace(name: string, manager: number, options: { private?: boolean; color?: string; icon?: string; id?: string } = {}): string {
    const id = options.id ?? uuid4()
    this.set('space', id, { name, private: !!options.private, color: options.color ?? 'blue', icon: options.icon ?? 'list' })
    this.join(id, manager, 'manager')
    return id
  }

  join(spaceId: string, account: number, role: 'manager' | 'member' = 'member'): void {
    const id = `${spaceId}:${account}`
    const row = this.set('member', id, { space_id: spaceId, account_id: account, role, position: null, joined_at: this.iso(), granted_cursor: 0 })
    row.data.granted_cursor = row.cursor
  }

  addList(spaceId: string, name: string, options: { id?: string; color?: string; icon?: string; view?: 'list' | 'columns' } = {}): string {
    const id = options.id ?? uuid4()
    const siblings = [...this.rows.values()].filter((r) => r.kind === 'list' && r.data.space_id === spaceId).map((r) => ({ position: r.data.position as string }))
    this.set('list', id, { space_id: spaceId, name, color: options.color ?? 'blue', icon: options.icon ?? 'list', view: options.view ?? 'list', position: keyAtEnd(siblings) })
    return id
  }

  /** A file attached to a task, as if uploaded on another device. */
  addAttachment(reminderId: string, name: string, by: number, id = uuid4()): string {
    this.set('attachment', id, { reminder_id: reminderId, name, mime: 'text/plain', size: 12, hash: '0'.repeat(64), created_by: by, created_at: this.iso() })
    return id
  }

  /** A comment under a task, as if written on another device. */
  addComment(reminderId: string, by: number, text: string, data: Data = {}, id = uuid4()): string {
    this.set('comment', id, { reminder_id: reminderId, author_id: by, text, mentions: [], attachment_id: null, created_at: this.iso(), edited_at: null, removed_at: null, ...data })
    return id
  }

  addSection(listId: string, name: string, position: string, id = uuid4()): string {
    this.set('section', id, { list_id: listId, name, position })
    return id
  }

  addReminder(listId: string, title: string, data: Data = {}, id = uuid4()): string {
    const siblings = [...this.rows.values()].filter((r) => r.kind === 'reminder' && r.data.list_id === listId).map((r) => ({ position: r.data.position as string }))
    this.set('reminder', id, { list_id: listId, title, position: keyAtEnd(siblings), created_at: this.iso(), created_by: 1, ...data })
    return id
  }

  row(kind: Kind, id: string): Row | undefined {
    return this.rows.get(`${kind}:${id}`)
  }

  data(kind: Kind, id: string): Data | undefined {
    return this.row(kind, id)?.data
  }

  /** Changes a record as the server itself would (a change by another device). */
  change(kind: Kind, id: string, fields: Data, clock?: number): void {
    const row = this.row(kind, id)!
    const time = clock ?? this.clock()
    Object.assign(row.data, fields)
    for (const field of Object.keys(fields)) {
      const key = kind === 'reminder' ? reminderKey(field) : field
      if (key) row.clock[key] = time
    }
    row.cursor = this.bump()
  }

  /** A record gone for good. */
  bury(kind: Kind, id: string): void {
    const row = this.row(kind, id)
    const space = row ? this.spaceOf(row) : null
    this.rows.delete(`${kind}:${id}`)
    this.tombs.set(`${kind}:${id}`, { kind, id, cursor: this.bump(), space_id: space })
  }

  fail(match: string, status: number, code: string, times = 1, retryAfter?: number): void {
    this.failures.push({ match, status, code, times, retryAfter })
  }

  // ---- Seeing ---------------------------------------------------------------------------------------------------------

  private spaceOf(row: Row): string | null {
    switch (row.kind) {
      case 'space':
        return row.id
      case 'member':
      case 'list':
        return row.data.space_id as string
      case 'section':
      case 'reminder': {
        const list = this.row('list', row.data.list_id as string)
        return list ? (list.data.space_id as string) : null
      }
      case 'attachment':
      case 'comment': {
        const reminder = this.row('reminder', row.data.reminder_id as string)
        return reminder ? this.spaceOf(reminder) : null
      }
      case 'list_pref': {
        const list = this.row('list', row.id)
        return list ? (list.data.space_id as string) : null
      }
      case 'space_pref':
        return row.id
      case 'filter':
      case 'tile_pref':
        return null
    }
  }

  member(space: string | null, account: number): Row | undefined {
    return space ? this.row('member', `${space}:${account}`) : undefined
  }

  private sees(account: number, row: Row): boolean {
    if (OWN.includes(row.kind) && row.owner !== account) return false
    if (ACCOUNT_KINDS.includes(row.kind)) return true
    return !!this.member(this.spaceOf(row), account)
  }

  item(row: Row, account: number): Item {
    const data: Data = { ...row.data }
    if (row.kind === 'space') data.role = this.member(row.id, account)?.data.role ?? 'member'
    if (row.kind === 'member') {
      delete data.joined_at
      delete data.granted_cursor
      if (data.account_id !== account) data.position = null
    }
    const clock = row.kind === 'member' || row.kind === 'attachment' ? {} : { ...row.clock }
    return { kind: row.kind, id: row.id, cursor: row.cursor, deleted: false, data, clock }
  }

  private people(account: number): { id: number; name: string | null; avatar_hash: string | null }[] {
    const ids = new Set<number>([account])
    for (const row of this.rows.values()) {
      if (!this.sees(account, row)) continue
      if (row.kind === 'member') ids.add(row.data.account_id as number)
      if (row.kind === 'reminder') {
        for (const field of ['created_by', 'completed_by']) if (typeof row.data[field] === 'number') ids.add(row.data[field] as number)
        for (const id of (row.data.assignees as number[]) ?? []) ids.add(id)
      }
    }
    return [...ids].map((id) => {
      const a = this.accounts.get(id)
      return { id, name: a?.name ?? null, avatar_hash: a?.avatar_hash ?? null }
    })
  }

  changes(account: number, since: number, limit: number): Answer {
    if (since > this.cursor || (since !== 0 && since < this.oldest)) return error(410, 'cursor_expired')
    const best = new Map<string, { at: number; item: Item }>()
    const offer = (key: string, at: number, item: Item) => {
      const was = best.get(key)
      if (!was || was.at < at) best.set(key, { at, item })
    }
    for (const row of this.rows.values()) {
      if (!this.sees(account, row)) continue
      const granted = (this.member(this.spaceOf(row), account)?.data.granted_cursor as number) ?? 0
      const at = Math.max(row.cursor, granted)
      if (at > since) offer(`${row.kind}:${row.id}`, at, { ...this.item(row, account), cursor: at })
    }
    for (const tomb of this.tombs.values()) {
      if (tomb.owner !== undefined && tomb.owner !== account) continue
      if (tomb.cursor > since && (tomb.space_id === null || this.member(tomb.space_id, account)))
        offer(`${tomb.kind}:${tomb.id}`, tomb.cursor, { kind: tomb.kind, id: tomb.id, cursor: tomb.cursor, deleted: true, data: null, clock: null })
    }
    for (const gone of this.hidden) {
      if (gone.account === account && gone.cursor > since) offer(`${gone.kind}:${gone.id}`, gone.cursor, { kind: gone.kind, id: gone.id, cursor: gone.cursor, deleted: true, data: null, clock: null })
    }
    const all = [...best.values()].sort((a, b) => a.at - b.at || (a.item.kind + a.item.id < b.item.kind + b.item.id ? -1 : 1))
    const page = all.slice(0, limit)
    const more = all.length > limit
    const spaces = [...this.rows.values()].filter((r) => r.kind === 'space' && this.member(r.id, account)).map((r) => r.id)
    return {
      status: 200,
      body: { cursor: more ? page.at(-1)!.at : this.cursor, more, space_ids: spaces, people: this.people(account), items: page.map((p) => p.item) },
    }
  }

  // ---- Writing --------------------------------------------------------------------------------------------------------

  private result(op_id: string, ok: boolean, code: string | null, row: Row | undefined, account: number, extra: Partial<Result> = {}): Result {
    return { op_id, ok, ...(code ? { code } : {}), current: row && this.sees(account, row) ? this.item(row, account) : null, ...extra }
  }

  private ref(kind: Kind, id: unknown): 'missing' | 'gone' | Row {
    if (typeof id !== 'string') return 'missing'
    const row = this.row(kind, id)
    if (row) return row
    return this.tombs.has(`${kind}:${id}`) ? 'gone' : 'missing'
  }

  private invalidFields(kind: Kind, fields: Data): string[] {
    const bad: string[] = []
    const text = (name: string, min: number, max: number) => {
      if (!(name in fields)) return
      const value = fields[name]
      if (typeof value !== 'string' || textLength(value) < min || textLength(value) > max) bad.push(name)
    }
    const position = (name: string) => {
      if (name in fields && !isValidKey(fields[name])) bad.push(name)
    }
    if (kind === 'space' || kind === 'list' || kind === 'section' || kind === 'filter') text('name', 1, 80)
    if (kind === 'list' || kind === 'section' || kind === 'reminder' || kind === 'filter') position('position')
    if (kind === 'filter' && 'rules' in fields) {
      const rules = fields.rules
      if (!rules || typeof rules !== 'object' || Array.isArray(rules) || JSON.stringify(rules).length > 4000) bad.push('rules')
    }
    if ((kind === 'filter' || kind === 'tile_pref' || kind === 'space_pref' || kind === 'list_pref') && 'hidden' in fields && typeof fields.hidden !== 'boolean') bad.push('hidden')
    if (kind === 'list' && 'view' in fields && !['list', 'columns'].includes(fields.view as string)) bad.push('view')
    if (kind === 'list_pref' && 'sort' in fields && !['manual', 'due', 'priority', 'title'].includes(fields.sort as string)) bad.push('sort')
    if (kind === 'reminder') {
      text('title', 1, 500)
      text('notes', 0, 20_000)
      if ('url' in fields && fields.url !== null && !(typeof fields.url === 'string' && /^(https?:|mailto:)/i.test(fields.url) && textLength(fields.url) <= 2000)) bad.push('url')
      if ('priority' in fields && ![0, 1, 2, 3].includes(fields.priority as number)) bad.push('priority')
      if ('due_date' in fields && fields.due_date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(fields.due_date))) bad.push('due_date')
      if ('due_time' in fields && fields.due_time !== null && !/^\d{2}:\d{2}$/.test(String(fields.due_time))) bad.push('due_time')
      if ('repeat' in fields && fields.repeat !== null && !parseRule(fields.repeat as string, (fields.repeat_from as 'due' | 'completion') ?? 'due')) bad.push('repeat')
      if ('tags' in fields && (!Array.isArray(fields.tags) || fields.tags.length > 20)) bad.push('tags')
      if ('assignees' in fields && (!Array.isArray(fields.assignees) || fields.assignees.length > 10)) bad.push('assignees')
    }
    return bad
  }

  private put(account: number, op: PutOp): Result {
    const fail = (code: string, row?: Row, extra: Partial<Result> = {}) => this.result(op.op_id, false, code, row, account, extra)
    const kinds: Kind[] = ['space', 'list', 'section', 'reminder', 'list_pref', 'space_pref', ...(this.features.includes('filters') ? ACCOUNT_KINDS : []), ...(this.features.includes('comments') ? (['comment'] as Kind[]) : [])]
    if (!kinds.includes(op.kind) || !UUID.test(op.id)) return fail('invalid')
    if (op.kind === 'tile_pref' && !Object.values(TILE_IDS).includes(op.id)) return fail('invalid')
    if (this.tombs.has(`${op.kind}:${op.id}`)) return fail('gone')
    const own = OWN.includes(op.kind)
    const key = own ? `${op.kind}:${account}:${op.id}` : `${op.kind}:${op.id}`
    const existing = this.rows.get(key)
    if (existing && !this.sees(account, existing)) return fail('not_found')
    // Someone else's filter: its id is not for this account.
    if (op.kind === 'filter' && !existing && [...this.rows.values()].some((r) => r.kind === 'filter' && r.id === op.id)) return fail('not_found')
    const fields: Data = {}
    const ignored: string[] = []
    for (const [field, value] of Object.entries(op.fields)) {
      if (SERVER_ONLY.includes(field)) ignored.push(field)
      else if (op.kind === 'comment' && ['reminder_id', 'attachment_id', 'created_at'].includes(field)) continue
      else fields[field] = typeof value === 'string' && ['title', 'name', 'notes', 'text'].includes(field) ? cleanText(value) : value
    }
    if ('tags' in fields && Array.isArray(fields.tags)) fields.tags = cleanTags(fields.tags as string[])
    const bad = this.invalidFields(op.kind, fields)
    if (bad.length) return fail('invalid', existing, { fields: bad } as Partial<Result>)
    const creating = !existing
    if (creating && (REQUIRED[op.kind] ?? []).some((f) => !(f in fields))) return fail('invalid', undefined, { fields: (REQUIRED[op.kind] ?? []).filter((f) => !(f in fields)) } as Partial<Result>)
    if (!creating && 'completed_at' in fields && fields.completed_at !== null) return fail('invalid', existing, { fields: ['completed_at'] } as Partial<Result>)

    // Where it goes: the space it ends up in.
    let space: string | null = existing ? this.spaceOf(existing) : null
    if (op.kind === 'space') {
      if (existing) {
        if (this.member(op.id, account)?.data.role !== 'manager') return fail('forbidden', existing)
        if (existing.data.private && 'deleted_at' in fields && fields.deleted_at) return fail('forbidden', existing)
      }
    }
    if (op.kind === 'list' && 'space_id' in fields) {
      const target = this.ref('space', fields.space_id)
      if (target === 'missing') return fail('parent_missing', existing)
      if (target === 'gone') return fail('gone', existing)
      if (!this.member(target.id, account) || (target.data.private && !this.member(target.id, account))) return fail('not_found', existing)
      space = target.id
    }
    if ((op.kind === 'section' || op.kind === 'reminder') && 'list_id' in fields) {
      const list = this.ref('list', fields.list_id)
      if (list === 'missing') return fail('parent_missing', existing)
      if (list === 'gone') return fail('gone', existing)
      if (!this.sees(account, list)) return fail('not_found', existing)
      space = list.data.space_id as string
    }
    if (op.kind === 'reminder' && typeof fields.parent_id === 'string') {
      const parent = this.ref('reminder', fields.parent_id)
      if (parent === 'missing') return fail('parent_missing', existing)
      if (parent === 'gone') return fail('gone', existing)
    }
    if (op.kind === 'list_pref') {
      const list = this.row('list', op.id)
      if (!list || !this.sees(account, list)) return fail('not_found')
    }
    if (op.kind === 'space_pref') {
      const target = this.ref('space', op.id)
      if (target === 'missing') return fail('parent_missing')
      if (target === 'gone') return fail('gone')
      if (!this.member(op.id, account)) return fail('not_found')
    }
    if (op.kind === 'comment') {
      if (existing && (existing.data.author_id !== account || existing.data.removed_at)) return fail('forbidden', existing)
      if (!existing) {
        const task = this.ref('reminder', op.fields.reminder_id)
        if (task === 'missing') return fail('parent_missing')
        if (task === 'gone') return fail('gone')
        if (!this.sees(account, task)) return fail('not_found')
        space = this.spaceOf(task)
        if (space && this.row('space', space)?.data.private) return fail('forbidden')
      }
    }
    const before = existing ? this.spaceOf(existing) : null

    // Assignees: only members of the space; none in "Privat".
    let dropped: number[] = []
    if (op.kind === 'reminder' && Array.isArray(fields.assignees) && space) {
      const isPrivate = !!this.row('space', space)?.data.private
      const wanted = fields.assignees as number[]
      const kept = isPrivate ? [] : wanted.filter((id) => this.member(space, id))
      dropped = wanted.filter((id) => !kept.includes(id))
      fields.assignees = kept
    }

    const now = this.clock()
    const clock: Clock = {}
    for (const [k, time] of Object.entries(op.clock)) clock[k] = time > now + 2000 ? now : time
    let row = existing
    if (!row) {
      const made = fresh(op.kind, op.id)
      row = { kind: op.kind, id: op.id, data: made.data, clock: made.clock, cursor: 0, owner: own ? account : undefined }
      if (op.kind === 'reminder') {
        row.data.created_by = account
        const created = typeof op.fields.created_at === 'string' ? Date.parse(op.fields.created_at) : NaN
        row.data.created_at = Number.isFinite(created) && created <= now ? new Date(created).toISOString() : this.iso(now)
      }
      if (op.kind === 'reminder' && typeof fields.completed_at === 'string') row.data.completed_by = account
      if (op.kind === 'comment') {
        row.data.author_id = account
        row.data.reminder_id = op.fields.reminder_id
        row.data.attachment_id = op.fields.attachment_id ?? null
        row.data.created_at = this.iso(now)
      }
    }
    const applied = mergeInto(op.kind, row.data, row.clock, fields, clock)
    for (const k of Object.keys(clock)) if (!applied.includes(k)) ignored.push(k)
    if (op.kind === 'reminder' && applied.includes('completion') && row.data.completed_at === null) row.data.completed_by = null
    if (op.kind === 'reminder' && 'created_at' in fields) delete fields.created_at
    row.cursor = this.bump()
    this.rows.set(key, row)
    if (creating && op.kind === 'space') this.join(op.id, account, 'manager')
    if (op.kind === 'list' && before && space && before !== space) this.moved(op.id, before, space)
    return this.result(op.op_id, true, null, row, account, { applied, ignored, dropped_assignees: dropped })
  }

  /** A list changed its space: it and its children get new cursors; who no longer sees it gets `deleted`. */
  private moved(listId: string, from: string, to: string): void {
    const family = [...this.rows.values()].filter((r) => (r.kind === 'list' && r.id === listId) || ((r.kind === 'section' || r.kind === 'reminder') && r.data.list_id === listId) || (r.kind === 'list_pref' && r.id === listId))
    const reminders = new Set(family.filter((r) => r.kind === 'reminder').map((r) => r.id))
    for (const row of this.rows.values()) if (row.kind === 'attachment' && reminders.has(row.data.reminder_id as string)) family.push(row)
    const toMembers = new Set([...this.rows.values()].filter((r) => r.kind === 'member' && r.data.space_id === to).map((r) => r.data.account_id as number))
    const now = this.clock()
    for (const row of family) {
      row.cursor = this.bump()
      if (row.kind === 'reminder') {
        const kept = ((row.data.assignees as number[]) ?? []).filter((id) => toMembers.has(id) && !this.row('space', to)?.data.private)
        if (kept.length !== ((row.data.assignees as number[]) ?? []).length) {
          row.data.assignees = kept
          row.clock.assignees = now
        }
      }
    }
    for (const m of this.rows.values()) {
      if (m.kind !== 'member' || m.data.space_id !== from || toMembers.has(m.data.account_id as number)) continue
      for (const row of family) this.hidden.push({ account: m.data.account_id as number, kind: row.kind, id: row.id, cursor: this.bump() })
    }
  }

  private remove(account: number, op: DeleteOp): Result {
    if (op.kind === 'filter' && this.features.includes('filters')) {
      const row = this.rows.get(`filter:${account}:${op.id}`)
      if (!row) {
        const tomb = this.tombs.get(`filter:${op.id}`)
        return tomb?.owner === account ? this.result(op.op_id, true, null, undefined, account) : this.result(op.op_id, false, 'not_found', undefined, account)
      }
      this.rows.delete(`filter:${account}:${op.id}`)
      this.tombs.set(`filter:${op.id}`, { kind: 'filter', id: op.id, cursor: this.bump(), space_id: null, owner: account })
      return this.result(op.op_id, true, null, undefined, account)
    }
    if (op.kind === 'comment') {
      const row = this.row('comment', op.id)
      if (!row || !this.sees(account, row)) return this.result(op.op_id, false, 'not_found', undefined, account)
      const manager = this.member(this.spaceOf(row), account)?.data.role === 'manager'
      if (row.data.author_id !== account && !manager) return this.result(op.op_id, false, 'forbidden', row, account)
      row.data = { ...row.data, text: '', mentions: [], attachment_id: null, removed_at: row.data.removed_at ?? this.iso(this.clock()) }
      row.cursor = this.bump()
      return this.result(op.op_id, true, null, row, account)
    }
    if (!['section', 'attachment'].includes(op.kind)) return this.result(op.op_id, false, 'invalid', undefined, account)
    const row = this.row(op.kind, op.id)
    if (!row) return this.tombs.has(`${op.kind}:${op.id}`) ? this.result(op.op_id, true, null, undefined, account) : this.result(op.op_id, false, 'not_found', undefined, account)
    if (!this.sees(account, row)) return this.result(op.op_id, false, 'not_found', undefined, account)
    this.bury(op.kind, op.id)
    return this.result(op.op_id, true, null, undefined, account)
  }

  private complete(account: number, op: CompleteOp): Result {
    if (this.tombs.has(`reminder:${op.id}`)) return this.result(op.op_id, false, 'gone', undefined, account)
    const row = this.row('reminder', op.id)
    if (!row || !this.sees(account, row)) return this.result(op.op_id, false, 'not_found', undefined, account)
    const world: CompleteWorld = {
      reminder: (id) => this.row('reminder', id),
      children: (id) => [...this.rows.values()].filter((r) => r.kind === 'reminder' && r.data.parent_id === id),
      save: (id, record: Stored) => {
        const existing = this.row('reminder', id)
        if (existing) {
          existing.data = record.data
          existing.clock = record.clock
          existing.cursor = this.bump()
        } else this.rows.set(`reminder:${id}`, { kind: 'reminder', id, data: record.data, clock: record.clock, cursor: this.bump() })
      },
    }
    const outcome = applyComplete(world, op.id, op.occurrence, op.at, op.on, account, op)
    const copyRow = outcome.copy_id ? this.row('reminder', outcome.copy_id) : op.occurrence ? undefined : undefined
    const copy = copyRow ? this.item(copyRow, account) : null
    if (outcome.code !== 'ok') return this.result(op.op_id, false, outcome.code, row, account)
    return this.result(op.op_id, true, null, this.row('reminder', op.id), account, { copy_id: outcome.copy_id, next_due: outcome.next_due, copy })
  }

  private position(account: number, op: PositionOp): Result {
    const row = this.member(op.space_id, account)
    if (!row) return this.result(op.op_id, false, 'not_found', undefined, account)
    if (op.position !== null && !isValidKey(op.position)) return this.result(op.op_id, false, 'invalid', row, account)
    row.data.position = op.position
    row.cursor = this.bump()
    return this.result(op.op_id, true, null, row, account)
  }

  apply(account: number, op: Op): Result {
    const seen = this.results.get(`${account}:${op.op_id}`)
    if (seen) return seen
    let result: Result
    switch (op.type) {
      case 'put':
        result = this.put(account, op)
        break
      case 'delete':
        result = this.remove(account, op)
        break
      case 'complete':
        result = this.complete(account, op)
        break
      case 'position':
        result = this.position(account, op)
        break
      default:
        result = { op_id: (op as Op).op_id, ok: false, code: 'invalid', current: null }
    }
    this.results.set(`${account}:${op.op_id}`, result)
    return result
  }

  private async file(account: number, form: FormData): Promise<Answer> {
    const id = String(form.get('id') ?? '')
    const reminderId = String(form.get('reminder_id') ?? '')
    const opId = String(form.get('op_id') ?? '')
    const file = form.get('file')
    if (!(file instanceof Blob) || !UUID.test(id) || !opId) return error(422, 'invalid_input', { fields: ['file'] })
    const seen = this.results.get(`${account}:${opId}`)
    if (seen) return { status: 200, body: seen }
    if (file.size > this.limits.attachment_bytes) return error(413, 'too_large')
    const done = (result: Result) => {
      this.results.set(`${account}:${opId}`, result)
      return { status: 200, body: result }
    }
    if (this.tombs.has(`attachment:${id}`) || this.tombs.has(`reminder:${reminderId}`)) return done({ op_id: opId, ok: false, code: 'gone', current: null })
    const reminder = this.row('reminder', reminderId)
    if (!reminder || !this.sees(account, reminder)) return done({ op_id: opId, ok: false, code: 'not_found', current: null })
    if (file.size === 0) return done({ op_id: opId, ok: false, code: 'invalid', current: null })
    const bytes = new Uint8Array(await file.arrayBuffer())
    const hash = hashOf(bytes)
    const existing = this.row('attachment', id)
    if (existing) return done(this.result(opId, existing.data.hash === hash, existing.data.hash === hash ? null : 'invalid', existing, account))
    this.files.set(hash, new Blob([bytes], { type: file.type }))
    const name = (file as File).name || 'file'
    const row: Row = { kind: 'attachment', id, data: { id, reminder_id: reminderId, name, mime: file.type || 'application/octet-stream', size: file.size, hash, created_by: account, created_at: this.iso() }, clock: {}, cursor: this.bump() }
    this.rows.set(`attachment:${id}`, row)
    return done(this.result(opId, true, null, row, account))
  }

  /** The routes of the shared module immich as nextasks mounts them: the state with what the dialog offers, the
   * timeline, and "take", which keeps the file the way of `/files` (an attachment of a task the account sees). */
  private immichCall(method: string, path: string, body: Data, account: number | null): Answer {
    if (account === null) return error(401, 'sign_in_required')
    const own = this.immich
    if (!own) return error(404, 'not_found')
    if (path === '/api/immich' && method === 'GET') {
      return { status: 200, body: { state: own.state, reason: null, problem: null, missing: [], address: 'https://photos.example.com', keys_page: 'https://photos.example.com/user-settings?isOpen=api-keys', needed: [], optional: [], account: { name: 'Robin', email: 'robin@example.com' }, version: '1.140.1', since: this.iso(), ok_at: this.iso(), stale_since: null, picker: { accepts: ['image', 'video'], limit: this.limits.attachment_bytes, forms: ['original'], albums: true, people: false } } }
    }
    if (path === '/api/immich/timeline') return { status: 200, body: { assets: own.assets, next: null } }
    if (path === '/api/immich/albums') return { status: 200, body: { albums: [] } }
    if (path === '/api/immich/recent') return { status: 200, body: { assets: [], next: null, more: false } }
    const take = path.match(/^\/api\/immich\/assets\/([^/]+)\/take$/)
    if (take && method === 'POST') {
      const asset = own.assets.find((a) => a.id === take[1])
      if (!asset) return error(404, 'immich_not_found')
      const refused = own.refuse[asset.id]
      if (refused) return error(refused[0], refused[1])
      const target = (body.target ?? {}) as { reminder_id?: string; id?: string }
      const reminder = this.row('reminder', String(target.reminder_id ?? ''))
      if (!reminder || !this.sees(account, reminder)) return error(404, 'not_found')
      const id = String(target.id ?? '')
      if (!UUID.test(id)) return error(422, 'invalid_input')
      const row: Row = { kind: 'attachment', id, data: { id, reminder_id: reminder.id, name: asset.name, mime: asset.kind === 'video' ? 'video/quicktime' : 'image/jpeg', size: asset.size ?? 1, hash: hashOf(new TextEncoder().encode(asset.id)), created_by: account, created_at: this.iso() }, clock: {}, cursor: this.bump() }
      this.rows.set(`attachment:${id}`, row)
      return { status: 201, body: this.result('', true, null, row, account) }
    }
    return error(404, 'not_found')
  }

  // ---- Members and invitations ------------------------------------------------------------------------------------------

  private managers(space: string): number[] {
    return [...this.rows.values()].filter((r) => r.kind === 'member' && r.data.space_id === space && r.data.role === 'manager').map((r) => r.data.account_id as number)
  }

  private membersOf(space: string): number[] {
    return [...this.rows.values()].filter((r) => r.kind === 'member' && r.data.space_id === space).map((r) => r.data.account_id as number)
  }

  /** Someone leaves a space: out of every `assignees` there, the space out of their sight. */
  leave(space: string, account: number): void {
    const now = this.clock()
    const spaceRows = [...this.rows.values()].filter((r) => this.spaceOf(r) === space)
    for (const row of spaceRows) {
      if (row.kind !== 'reminder') continue
      const list = (row.data.assignees as number[]) ?? []
      if (!list.includes(account)) continue
      row.data.assignees = list.filter((id) => id !== account)
      row.clock.assignees = now
      row.cursor = this.bump()
    }
    this.rows.delete(`member:${space}:${account}`)
    this.tombs.set(`member:${space}:${account}`, { kind: 'member', id: `${space}:${account}`, cursor: this.bump(), space_id: space })
    for (const row of spaceRows) {
      if ((row.kind === 'list_pref' || row.kind === 'space_pref') && row.owner !== account) continue
      this.hidden.push({ account, kind: row.kind, id: row.id, cursor: this.bump() })
    }
  }

  private spaceCall(account: number, method: string, parts: string[], body: Data): Answer {
    const [spaceId, what, sub] = parts
    const space = this.row('space', spaceId)
    const mine = this.member(spaceId, account)
    if (!space || !mine) return error(404, 'not_found')
    const manager = mine.data.role === 'manager'
    if (what === 'invites') {
      if (!manager) return error(403, 'forbidden')
      if (method === 'GET')
        return { status: 200, body: [...this.invites.values()].filter((i) => i.space_id === spaceId && !i.used).map((i) => ({ id: i.id, expires_at: i.expires_at, created_by: i.created_by })) }
      if (method === 'POST') {
        if (!this.settings.invites_enabled) return error(403, 'invites_disabled')
        if (space.data.private) return error(403, 'private_space')
        const secret = uuid4().replace(/-/g, '')
        const invite = { id: uuid4(), space_id: spaceId, expires_at: this.iso(this.clock() + 7 * 86_400_000), created_by: account, used: false }
        this.invites.set(secret, invite)
        const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost'
        return { status: 200, body: { id: invite.id, link: `${origin}/invite/${secret}`, expires_at: invite.expires_at } }
      }
      if (method === 'DELETE' && sub) {
        for (const [secret, invite] of this.invites) if (invite.id === sub && invite.space_id === spaceId) this.invites.delete(secret)
        return { status: 204 }
      }
    }
    if (what === 'members' && sub) {
      const target = Number(sub)
      const row = this.member(spaceId, target)
      if (!row) return error(404, 'not_found')
      const others = this.membersOf(spaceId).filter((id) => id !== target).length > 0
      const lastManager = row.data.role === 'manager' && this.managers(spaceId).length === 1 && others
      if (method === 'PUT') {
        if (!manager) return error(403, 'forbidden')
        if (body.role !== 'manager' && body.role !== 'member') return error(422, 'invalid_input', { fields: ['role'] })
        if (body.role === 'member' && lastManager) return error(409, 'last_manager')
        row.data.role = body.role
        row.cursor = this.bump()
        this.row('space', spaceId)!.cursor = this.bump()
        return { status: 200, body: this.item(row, account).data }
      }
      if (method === 'DELETE') {
        if (!manager && target !== account) return error(403, 'forbidden')
        if (space.data.private) return error(403, 'private_space')
        if (lastManager) return error(409, 'last_manager')
        this.leave(spaceId, target)
        return { status: 204 }
      }
    }
    return error(404, 'not_found')
  }

  /** The routes of the shared module teilen as nextasks mounts them (`/api/sharing`, and `/api/app/1/sharing` for the
   * page's "Leave space …"): every other account with its name, a space without an owner, the levels `edit`/`manage`
   * (stored here in the contract's words `member`/`manager`), only who manages it sees the dialog, anybody in it leaves,
   * the last manager stays while others are in it, alone one leaves, never "Private" (teilen 0.1.1). */
  private sharingCall(method: string, path: string, body: Data, account: number | null): Answer {
    if (account === null) return error(401, 'sign_in_required')
    path = path.replace(`${BASE}/sharing/`, '/api/sharing/')
    const person = (id: number) => {
      const found = this.accounts.get(id)!
      const name = found.name ?? found.username
      return { id, name, picture: null, letter: name.slice(0, 1).toUpperCase(), hue: (id * 47) % 360, color: null }
    }
    if (path === '/api/sharing/people' && method === 'GET') return { status: 200, body: { people: [...this.accounts.keys()].filter((id) => id !== account).map(person) } }
    const found = path.match(/^\/api\/sharing\/space\/([^/]+)(?:\/people\/(\d+))?$/)
    const space = found ? this.row('space', found[1]) : undefined
    const mine = found ? this.member(found[1], account) : undefined
    if (!found || !space || !mine) return error(404, 'share_not_found')
    const spaceId = found[1]
    const others = (id: number) => this.membersOf(spaceId).some((other) => other !== id)
    const refusal = (id: number): string | null =>
      this.member(spaceId, id)?.data.role !== 'manager' || this.managers(spaceId).some((other) => other !== id)
        ? null
        : others(id)
          ? 'share_last_manager'
          : space.data.private
            ? 'share_alone'
            : null
    if (method === 'DELETE' && Number(found[2]) === account) {
      const refused = refusal(account)
      if (refused) return error(409, refused)
      this.leave(spaceId, account)
      return { status: 204 }
    }
    if (mine.data.role !== 'manager') return error(403, 'share_not_allowed')
    if (space.data.private) return error(409, 'share_not_shareable')
    const levelOf = (id: number) => (this.member(spaceId, id)?.data.role === 'manager' ? 'manage' : 'edit')
    const answer = (): Answer => ({
      status: 200,
      body: {
        thing: { kind: 'space', id: spaceId, name: space.data.name },
        levels: ['edit', 'manage'],
        default_level: 'edit',
        owner: null,
        people: this.membersOf(spaceId).map((id) => ({ person: person(id), level: levelOf(id), since: null })),
        me: { id: account, level: 'manage', operator: this.accounts.get(account)!.operator, may_leave: refusal(account) === null, leave_refused: refusal(account) },
        guest: { offered: false, allowed: false, link: null },
      },
    })
    if (method === 'GET' && !found[2]) return answer()
    const target = Number(found[2])
    if (!this.accounts.has(target)) return error(404, 'share_person_not_found')
    if (target === account && method === 'PUT') return error(422, 'share_self')
    const lastManager = levelOf(target) === 'manage' && this.managers(spaceId).length === 1
    if (method === 'PUT') {
      if (body.level !== 'edit' && body.level !== 'manage') return error(422, 'share_level_invalid')
      const role = body.level === 'manage' ? 'manager' : 'member'
      const row = this.member(spaceId, target)
      if (!row) this.join(spaceId, target, role)
      else if (row.data.role !== role) {
        row.data.role = role
        row.cursor = this.bump()
      }
      return answer()
    }
    if (method === 'DELETE') {
      if (lastManager) return error(409, 'share_last_manager')
      if (this.member(spaceId, target)) this.leave(spaceId, target)
      return target === account ? { status: 204 } : answer()
    }
    return error(404, 'share_not_found')
  }

  private inviteCall(method: string, secret: string, action: string | undefined): Answer {
    const invite = this.invites.get(secret)
    if (!invite || invite.used || Date.parse(invite.expires_at) < this.clock()) return error(404, 'invite_unknown')
    const space = this.row('space', invite.space_id)
    if (!space) return error(404, 'invite_unknown')
    if (method === 'GET' && !action) {
      const by = this.accounts.get(invite.created_by)
      return {
        status: 200,
        body: { space_name: space.data.name, invited_by: by?.name ?? null, expires_at: invite.expires_at, already_member: this.session !== null && !!this.member(invite.space_id, this.session), signed_in: this.session !== null },
      }
    }
    if (method === 'POST' && action === 'accept') {
      if (this.session === null) return error(401, 'not_signed_in')
      if (!this.member(invite.space_id, this.session)) {
        this.join(invite.space_id, this.session, 'member')
        invite.used = true
      }
      return { status: 200, body: { space_id: invite.space_id } }
    }
    return error(404, 'not_found')
  }

  /** What an invitation offers on its page (`GET /api/invite/{secret}`): the space, who invites, and the fields of a
   * new account as the shared account module fills them (no display name given: empty; no address). */
  private inviteOffer(secret: string): Answer {
    const invite = this.invites.get(secret)
    if (!invite || invite.used || Date.parse(invite.expires_at) < this.clock()) return error(404, 'invite_invalid')
    const space = this.row('space', invite.space_id)
    const by = this.accounts.get(invite.created_by)
    const me = this.session !== null ? this.accounts.get(this.session) : undefined
    return {
      status: 200,
      body: { space: space?.data.name ?? null, role: 'member', by: by?.name ?? null, min_password: 12, signed_in_as: me?.username ?? null, display_name: '', name: '', email: '', password: true },
    }
  }

  /** A new account through a space invitation (`POST /api/invite/{secret}` {display_name, name, email, password,
   * password_confirm}; an older page sends only name and password): signed in and member. */
  private joinWithAccount(secret: string, body: Data): Answer {
    const invite = this.invites.get(secret)
    if (!invite || invite.used || Date.parse(invite.expires_at) < this.clock()) return error(404, 'invite_unknown')
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    const shown = typeof body.display_name === 'string' && body.display_name.trim() ? body.display_name.trim() : name
    const password = typeof body.password === 'string' ? body.password : ''
    if (!name) return error(422, 'invalid_account_name')
    if (password.length < 12) return error(422, 'password_too_short', { minimum: 12 })
    if (typeof body.password_confirm === 'string' && body.password_confirm !== password) return error(422, 'password_mismatch')
    if ([...this.accounts.values()].some((a) => a.username === name.toLowerCase())) return error(409, 'name_taken')
    this.session = this.addAccount(shown, { password, operator: false, username: name.toLowerCase() })
    this.join(invite.space_id, this.session, 'member')
    invite.used = true
    return { status: 200, body: { space_id: invite.space_id } }
  }

  // ---- The old paths the frame needs ------------------------------------------------------------------------------------

  oldMe(account: Account): Record<string, unknown> {
    // The address of the account lives with its notifications here (the real server keeps both on the account).
    const own = this.notify.get(account.id)
    return {
      id: account.id,
      name: account.username,
      display_name: account.name,
      role: account.operator ? 'operator' : 'member',
      sign_in: account.viaProvider ? 'oidc' : 'password',
      has_password: !account.viaProvider,
      email: own?.confirmed ? own.address : '',
      email_confirmed: !!own?.confirmed,
      pending_email: own?.pending ?? '',
      // What a sign-in provider knows the account by, offered in the profile (konten 0.3.3).
      provider_email: own && !own.confirmed ? own.suggestion : '',
      provider_email_from: own && !own.confirmed && own.suggestion ? 'Pocket ID' : '',
      language: account.language,
      // The account's own time zone, as the real server says it (E14).
      timezone: account.timezone,
      two_factor: false,
      two_factor_recovery_left: this.ownFactor.recoveryLeft,
      factor_state: account.factorState ?? 'none',
      passkeys: this.ownFactor.passkeys,
      passkeys_allowed: true,
      passkeys_can_add: this.passkeysCanAdd,
      new_sign_in_mail: true,
      min_password: 12,
      second_factor_setup_required: !!account.setupRequired,
      avatar: null,
      version: 'dev',
      whats_new_seen: 'dev',
      mail: !!this.settings.smtp_host,
    }
  }

  /** A new address of the own account (profile, a provider's offer): with a mail server it waits for its link. */
  private changeAddress(me: Account, address: string): Answer | null {
    if (!this.settings.smtp_host) return error(409, 'mail_off')
    if (!this.settings.public_url) return error(409, 'public_url_missing')
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return error(422, 'invalid_email')
    this.notifyOf(me.id).pending = address
    this.mails.push({ to: address, kind: 'confirm', token: `nxm_${this.mails.length + 1}fake` })
    return null
  }

  /** The notifications of one account, made on first use: mail off except the mail of a share (teilen 0.1.3), the
   * browsers and the app on for what they carried before there were choices (due, assigned, changed), as the real
   * server. */
  notifyOf(account: number) {
    let found = this.notify.get(account)
    if (!found) {
      const pushed = ['webpush', 'app']
      found = { address: '', confirmed: false, pending: '', suggestion: '', routes: { assigned: [...pushed], due: [...pushed], changed: [...pushed], shared: ['mail'] }, schedules: { daily: { time: '07:00', weekday: 6 }, weekly: { time: '18:00', weekday: 6 } }, lastOk: null }
      this.notify.set(account, found)
    }
    return found
  }

  /** Whether a channel can take something for the account now (mail: a mail server and a confirmed address). */
  channelReady(account: number, kind: string): boolean {
    if (kind === 'mail') return !!this.settings.smtp_host && this.notifyOf(account).confirmed
    if (kind === 'webpush') return this.webpush.some((w) => w.account === account)
    if (kind === 'app') return this.devices.some((d) => d.account === account)
    return false
  }

  /** What `GET /api/notify` answers: every channel with its name, symbol and state, as the real one. */
  notifyState(account: Account): Record<string, unknown> {
    const own = this.notifyOf(account.id)
    const mail = !!this.settings.smtp_host
    const browsers = this.webpush.filter((w) => w.account === account.id)
    const paired = this.devices.filter((d) => d.account === account.id).length
    const stamp = { last_ok_at: null, last_error: '', last_error_at: null }
    const channels = [
      {
        kind: 'mail', name: 'Mail', icon: 'mail', available: mail, ready: this.channelReady(account.id, 'mail'), defaults: ['shared'],
        state: !mail ? 'unavailable' : own.confirmed ? 'ready' : 'setup',
        summary: !mail ? 'No mail server' : own.confirmed ? own.address : 'Confirm an address first',
        hint: !mail ? 'Mail comes once the operator sets up a mail server.' : own.confirmed ? 'confirmed' : 'Enter your mail address below and open the link.',
        link: '', link_label: '', ...stamp, last_ok_at: own.lastOk,
        address: own.confirmed ? own.address : '', confirmed: own.confirmed, pending: own.pending, pending_until: own.pending ? this.iso(this.clock() + 86_400_000) : null, suggestion: own.confirmed ? '' : own.suggestion, can_send: !!this.settings.public_url,
      },
      {
        kind: 'webpush', name: 'Browser', icon: 'globe', available: true, ready: browsers.length > 0, defaults: ['assigned', 'changed', 'due'],
        state: browsers.length ? 'ready' : 'setup', summary: browsers.length === 1 ? '1 browser' : browsers.length ? `${browsers.length} browsers` : 'No browser',
        hint: browsers.length ? '' : 'Turn notifications on in a browser.', link: '', link_label: '', ...stamp,
        browsers: browsers.map((w) => ({ id: w.id, browser: /Firefox/.test(w.agent) ? 'Firefox' : /Chrome/.test(w.agent) ? 'Chrome' : '', system: /Windows/.test(w.agent) ? 'Windows' : /Android/.test(w.agent) ? 'Android' : '', since: w.since, last_ok_at: null, mark: `mark-${w.endpoint}` })),
      },
      {
        kind: 'app', name: 'iPhone/iPad', icon: 'smartphone', available: true, ready: paired > 0, defaults: ['assigned', 'changed', 'due'],
        state: paired ? 'ready' : 'setup', summary: paired === 1 ? '1 device paired' : paired ? `${paired} devices paired` : 'No device',
        hint: paired ? '' : 'Pair the app under Connections.', link: paired ? '' : '/account?tab=connections', link_label: paired ? '' : 'Pair the app', ...stamp,
      },
    ]
    const routes: Record<string, string[]> = {}
    for (const event of ['daily', 'weekly', 'assigned', 'due', 'changed', 'joined', 'shared']) routes[event] = ['mail', 'webpush', 'app'].filter((kind) => (own.routes[event] ?? []).includes(kind))
    return { channels, reports: ['daily', 'weekly'], events: ['assigned', 'due', 'changed', 'joined', 'shared'], ways: { shared: ['mail'] }, routes, schedules: own.schedules, timezone: account.timezone }
  }

  /** Opens the confirmation link of the last mail to `address` (as its owner would). */
  confirmMail(token: string): boolean {
    for (const [, own] of this.notify) {
      if (own.pending && this.mails.some((m) => m.token === token && m.to === own.pending)) {
        own.address = own.pending
        own.pending = ''
        own.confirmed = true
        return true
      }
    }
    return false
  }

  /** `GET/PUT /api/focus`: up to three ids of tasks the account sees, outside the bin. */
  private focusCall(account: number, method: string, body: Data): Answer {
    const today = new Date().toISOString().slice(0, 10)
    const seen = (id: string) => {
      const row = this.row('reminder', id)
      const list = row ? this.data('list', row.data.list_id as string) : undefined
      return !!row && !row.data.deleted_at && !!list && !!this.member(list.space_id as string, account)
    }
    if (method === 'PUT') {
      const ids = [...new Set((body.ids as string[]) ?? [])]
      if (ids.length > 3) return error(422, 'invalid_input')
      if (!ids.every(seen)) return error(404, 'not_found')
      this.focus.set(account, ids)
    }
    return { status: 200, body: { date: today, ids: (this.focus.get(account) ?? []).filter(seen), most: 3 } }
  }

  private old(method: string, path: string, body: Data): Answer | null {
    const me = this.session !== null ? this.accounts.get(this.session) : undefined
    if (path === '/api/setup' && method === 'GET') return { status: 200, body: { needs_setup: this.needsSetup, code_required: this.needsSetup, signed_in: !!me, version: 'dev', min_password: 12 } }
    // "Forgot your password?" by mail needs a mail server and the public address, as on the real server.
    if (path === '/api/auth/methods') return { status: 200, body: { password: true, providers: [], passkeys: true, forgot_mail: !!this.settings.smtp_host && !!this.settings.public_url } }
    // "Forgot your password?": the same answer whatever was typed.
    if (path === '/api/auth/forgot' && method === 'POST') return { status: 202, body: { sent: true } }
    if (path.startsWith('/api/reset/') && method === 'GET') return { status: 200, body: { name: 'kim', username: 'kim', min_password: 12, expires_at: this.iso(this.clock() + 86_400_000) } }
    if (path === '/api/auth/login' && method === 'POST') {
      const found = [...this.accounts.values()].find((a) => a.username === String(body.name ?? '').toLowerCase() && a.password === body.password)
      if (!found) return error(401, 'wrong_credentials')
      if (this.secondStep) return { status: 200, body: this.secondStep }
      this.session = found.id
      return { status: 200, body: this.oldMe(found) }
    }
    if (path === '/api/locales') {
      const built = [['de', 'Deutsch'], ['en', 'English'], ['fr', 'Français'], ['es', 'Español']].map(([code, name]) => ({ code, name, keys: this.locales.has(code) ? 1 : 0, built_in: true, own: this.locales.has(code) }))
      const added = [...this.locales.entries()].filter(([code]) => code !== 'de' && code !== 'en').sort(([a], [b]) => a.localeCompare(b))
      return { status: 200, body: [...built, ...added.map(([code, entry]) => ({ code, name: entry.name, keys: Object.keys(entry.texts).length, built_in: false, own: true }))] }
    }
    if (path === '/api/email/confirm' && method === 'POST') {
      const token = String(body.token ?? '')
      if (!this.confirmMail(token)) return error(404, 'email_link_invalid')
      return { status: 200, body: { email: this.mails.find((m) => m.token === token)?.to ?? '' } }
    }
    const unsubscribe = path.match(/^\/api\/notify\/unsubscribe\/([A-Za-z0-9_-]+)$/)
    if (unsubscribe) {
      const [account, event, channel] = unsubscribe[1].split('-')
      const own = this.notify.get(Number(account))
      if (!own || !event || !channel) return error(404, 'unsubscribe_invalid')
      if (method === 'POST') own.routes[event] = (own.routes[event] ?? []).filter((c) => c !== channel)
      return { status: 200, body: { event, channel, on: (own.routes[event] ?? []).includes(channel) } }
    }
    if (!me) return path.startsWith('/api/') ? error(401, 'sign_in_required') : null
    if (path === '/api/focus') return this.focusCall(me.id, method, body)
    const history = path.match(/^\/api\/reminders\/([^/]+)\/history$/)
    if (history && method === 'GET') {
      const task = this.row('reminder', history[1])
      if (!task || !this.sees(me.id, task)) return error(404, 'not_found')
      return { status: 200, body: { events: this.history.get(history[1]) ?? [], comments_via: this.commentsVia.get(history[1]) ?? {} } }
    }
    if (path === '/api/stats' && method === 'GET') return this.stats ? { status: 200, body: this.stats } : error(404, 'not_found')
    const suggested = path.match(/^\/api\/lists\/([^/]+)\/suggestions$/)
    if (suggested && method === 'GET') return this.suggestions.has(suggested[1]) ? { status: 200, body: this.suggestions.get(suggested[1]) } : error(404, 'not_found')
    if (path === '/api/sweep' && method === 'GET') {
      if (!this.sweep) return error(404, 'not_found')
      const tasks = this.sweep.filter((task) => !this.kept.has(task.id))
      return { status: 200, body: { today: new Date().toISOString().slice(0, 10), stale_days: 14, keep_days: 30, total: tasks.length, tasks } }
    }
    if (path === '/api/sweep/keep' && method === 'POST') {
      this.kept.add(String(body.id))
      return { status: 200, body: { id: body.id, until: new Date(this.clock() + 30 * 86_400_000).toISOString() } }
    }
    if (path === '/api/notify' && method === 'GET') return { status: 200, body: this.notifyState(me) }
    if (path === '/api/notify/routes' && method === 'PUT') {
      const own = this.notifyOf(me.id)
      const event = String(body.event)
      const channel = String(body.channel)
      if (event === 'shared' && channel !== 'mail') return error(422, 'invalid_input')
      if (body.on && channel === 'mail' && !this.settings.smtp_host) return error(409, 'channel_unavailable')
      if (body.on && !this.channelReady(me.id, channel)) return error(409, 'channel_not_confirmed')
      const now = (own.routes[event] ?? []).filter((c) => c !== channel)
      own.routes[event] = body.on ? [...now, channel] : now
      return { status: 200, body: this.notifyState(me) }
    }
    const report = path.match(/^\/api\/notify\/schedules\/(daily|weekly)$/)
    if (report && method === 'PUT') {
      const own = this.notifyOf(me.id)
      own.schedules[report[1]] = { time: String(body.time), weekday: typeof body.weekday === 'number' ? body.weekday : own.schedules[report[1]].weekday }
      return { status: 200, body: this.notifyState(me) }
    }
    const browser = path.match(/^\/api\/notify\/browsers\/(\d+)$/)
    if (browser && method === 'DELETE') {
      const before = this.webpush.length
      this.webpush = this.webpush.filter((w) => !(w.id === Number(browser[1]) && w.account === me.id))
      if (this.webpush.length === before) return error(404, 'not_found')
      return { status: 200, body: this.notifyState(me) }
    }
    if (path === '/api/me/email' && method === 'PUT') {
      if (body.password !== me.password) return error(401, 'wrong_password')
      const refused = this.changeAddress(me, String(body.address ?? '').trim())
      if (refused) return refused
      return { status: 200, body: { ...this.notifyState(me), sent: true } }
    }
    if (path === '/api/oidc/me/address' && method === 'POST') {
      const own = this.notifyOf(me.id)
      if (!own.suggestion) return error(404, 'not_found')
      if (body.password !== me.password) return error(401, 'wrong_password')
      const refused = this.changeAddress(me, own.suggestion)
      if (refused) return refused
      return { status: 200, body: this.oldMe(me) }
    }
    if (path === '/api/oidc/me/address' && method === 'DELETE') {
      this.notifyOf(me.id).suggestion = ''
      return { status: 204 }
    }
    if (path === '/api/me/email' && method === 'DELETE') {
      // Taken away only with the own password (konten 0.3.10).
      if (body.password !== me.password) return error(401, 'wrong_password')
      const own = this.notifyOf(me.id)
      Object.assign(own, { address: '', confirmed: false, pending: '' })
      return { status: 200, body: this.notifyState(me) }
    }
    if (path === '/api/me/email/pending' && method === 'DELETE') {
      this.notifyOf(me.id).pending = ''
      return { status: 200, body: this.notifyState(me) }
    }
    if (path === '/api/me/email/resend' && method === 'POST') {
      const own = this.notifyOf(me.id)
      if (!own.pending) return error(404, 'email_nothing_waits')
      this.mails.push({ to: own.pending, kind: 'confirm', token: `nxm_${this.mails.length + 1}fake` })
      return { status: 200, body: this.notifyState(me) }
    }
    if (path === '/api/auth/logout' && method === 'POST') {
      this.session = null
      return { status: 204 }
    }
    if (path === '/api/auth/me') return { status: 200, body: this.oldMe(me) }
    if (path === '/api/me/theme' && method === 'PUT') {
      ;(me as { theme?: string }).theme = String(body.theme ?? '')
      return { status: 200, body: this.oldMe(me) }
    }
    if (path === '/api/me/theme/adopt' && method === 'POST') return { status: 200, body: { theme: (me as { theme?: string }).theme || 'system' } }
    if (path === '/api/me/language' && method === 'PUT') {
      me.language = String(body.language ?? me.language)
      return { status: 200, body: this.oldMe(me) }
    }
    if (path === '/api/me/profile' && method === 'PUT') {
      // One "Save" for display name, username and address; a new username or address with the own password.
      const name = typeof body.name === 'string' ? body.name.trim().toLowerCase() : me.username
      const email = typeof body.email === 'string' ? body.email.trim() : undefined
      const own = this.notify.get(me.id)
      const newAddress = email !== undefined && email.toLowerCase() !== (own?.confirmed ? own.address : '').toLowerCase()
      if ((name !== me.username || newAddress) && body.password !== me.password) return error(401, 'wrong_password')
      if (name !== me.username && [...this.accounts.values()].some((a) => a.id !== me.id && a.username === name)) return error(409, 'name_taken')
      if (newAddress) {
        const refused = this.changeAddress(me, email ?? '')
        if (refused) return refused
      }
      me.username = name
      me.name = String(body.display_name ?? me.name)
      return { status: 200, body: this.oldMe(me) }
    }
    if (path === '/api/auth/logout-all' && method === 'POST') {
      // "Sign out everywhere else": the other browsers and devices go, this one stays.
      this.otherSessions = []
      return { status: 204 }
    }
    if (path === '/api/auth/sessions') return { status: 200, body: [{ uid: 'this', kind: 'browser', label: 'Firefox on Linux', address: '', created_at: this.iso(), last_seen_at: this.iso(), current: true, device: false }, ...this.otherSessions] }
    if (path === '/api/auth/passkeys') return { status: 200, body: [] }
    if (path === '/api/auth/totp/setup') return { status: 200, body: { waiting: false } }
    if (path === '/api/auth/access') return { status: 200, body: { origin: '', access: [] } }
    if (path === '/api/me/new-sign-in-mail' && method === 'PUT') return { status: 200, body: this.oldMe(me) }
    if (path === '/api/settings') {
      if (!me.operator) return error(403, 'forbidden')
      if (method === 'PUT') Object.assign(this.settings, body)
      return { status: 200, body: this.settings }
    }
    if (path === '/api/oidc/me') return { status: 200, body: [] }
    if (path === '/api/oidc/admin/providers') return { status: 200, body: [] }
    if (path === '/api/api-tokens') return { status: 200, body: { allowed: true, tokens: [], choices: [] } }
    if (path === '/api/admin/api-tokens') return { status: 200, body: [] }
    if (path === '/api/accounts') return { status: 200, body: [...this.accounts.values()].map((a) => ({ ...this.oldMe(a), locked: false, created_at: this.iso(), last_seen_at: null, providers: [], ...this.listed.get(a.id) })) }
    if (path === '/api/invites' || path === '/api/backups') return { status: 200, body: [] }
    if (path === '/api/server/mail') {
      const set = this.settings as Record<string, unknown>
      if (method === 'PUT') {
        const change = body as Record<string, unknown>
        Object.assign(set, { smtp_host: change.host, smtp_port: change.port, smtp_security: change.security, smtp_user: change.user, smtp_from: change.sender, smtp_sender_name: change.sender_name })
      }
      return { status: 200, body: { host: set.smtp_host ?? '', port: set.smtp_port ?? 587, security: set.smtp_security ?? 'starttls', user: set.smtp_user ?? '', password_set: !!set.smtp_password_set, sender: set.smtp_from ?? '', sender_name: set.smtp_sender_name ?? '', sender_name_default: 'nextasks', ca_file: '', configured: !!set.smtp_host, warnings: [], last_ok_at: null, last_error: '', last_error_at: null, waiting: 0 } }
    }
    if (path === '/api/connections/interfaces') {
      const set = this.settings as Record<string, unknown>
      if (method === 'PUT') {
        const change = body as Record<string, boolean>
        if ('api' in change) set.api_tokens_allowed = change.api
        if ('app' in change) set.app_enabled = change.app
        if ('pairing' in change) set.app_pairing_allowed = change.pairing
        if ('mcp' in change) set.mcp_enabled = change.mcp
      }
      return { status: 200, body: { api: !!set.api_tokens_allowed, mcp: !!set.mcp_enabled, app: set.app_enabled !== false, pairing: set.app_pairing_allowed !== false } }
    }
    // The operator's MCP settings under the switch "MCP access" (mcp, `McpOperatorSettings`).
    if (path === '/api/connections/mcp/admin') return { status: 200, body: { programs: true, levels: ['read', 'write'], max_level: 'write', blocked_tools: [], tools: [] } }
    // The operator's card "Other nex apps" (verbinden, `ConnectionsOperatorCard`): both switches and the addresses.
    if (path === '/api/connect/admin') {
      const set = this.settings as Record<string, unknown>
      if (method === 'PUT') {
        const change = body as Record<string, unknown>
        if ('connections' in change) set.connections_enabled = change.connections
        if ('local' in change) set.connections_local_network = change.local
      }
      return { status: 200, body: { connections: set.connections_enabled !== false, local: !!set.connections_local_network, partners: ['nexnotes', 'nexmail', 'nextime', 'nexpaper', 'nexdiary', 'nexfolk'], addresses: {} } }
    }
    if (path === '/api/connections/keys' && method === 'GET') {
      const set = this.settings as Record<string, unknown>
      return { status: 200, body: { app: 'nextasks', api: !!set.api_tokens_allowed, mcp: null, programs: false, api_path: '/api/v1', mcp_path: null, keys_wait: false, warn_days: 7, kinds: [{ id: 'api', prefix: 'ntk_', creatable: true, editable: true, rights: ['read', 'write'], default_right: 'read', options: [], areas: [], areas_required: false, expiry_days: [30, 90, 365, null], default_days: 90, default_days_by_right: {}, max_keys: 20, count: 0, name_max: 100 }], keys: [], address: 'https://tasks.example.com' } }
    }
    if (path === '/api/connections/admin/keys') return { status: 200, body: { keys: [] } }
    // The other nex apps (verbinden 0.1.1): nextasks' six partners, none connected yet; nexfolk (since 0.1.13) asks
    // about the contact it shows, so its card says what nexfolk sends (V53).
    if (path === '/api/connect/partners' && method === 'GET')
      return {
        status: 200,
        body: ['nexnotes', 'nexmail', 'nextime', 'nexpaper', 'nexdiary', 'nexfolk'].map((partner) => ({ partner, state: 'none', address: '', address_from_operator: false, host: '', uses: [], grants: [], uses_levels: {}, grants_levels: {}, account: null, since: null, ok_at: null, used_at: null, stale_since: null, problem: null, areas_used: null, areas_granted: null, legacy: null, version: '', areas_choice: [], sends_person: false, receives_person: partner === 'nexfolk' })),
      }
    if (path === '/api/server/storage') return { status: 200, body: { app: 'nextasks', used: 0, parts: [], complete: true, total: 0, disk_used: 0, free: 0, nearly_full: false, where: {}, network: [] } }
    if (path === '/api/server/storage/backups') return { status: 200, body: { schedule: { every: 'daily', time: '03:00', keep: 7 }, zone: 'UTC', last: null, count: 0, kept: 0, failure: null, running: false, restore_failure: null, restored: null, restore: 'restart', download_password: false, backups: [] } }
    if (path === '/api/logs') return { status: 200, body: [] }
    if (path === '/api/logs/level') return { status: 200, body: { mode: 'normal', until: null, fixed_by_env: false, variable: 'NEXTASKS_LOG_LEVEL', modes: ['quiet', 'normal', 'detailed', 'trace'], durations: [30, 60, 120, 480] } }
    if (path === '/api/about') return { status: 200, body: { version: 'dev', license: 'AGPL-3.0', repo_url: 'https://github.com/example/nextasks', releases_url: 'https://github.com/example/nextasks/releases', project_url: '' } }
    if (path === '/api/me/whats-new/seen') return { status: 200, body: this.oldMe(me) }
    // The device module's browser routes (geraete 0.1.0, `routers/geraete.py`), under /api/devices.
    const entry = (d: (typeof this.devices)[number]) => ({ id: d.id, name: d.name, kind: 'ios', model: null, system: null, app_version: null, via: 'qr', created_at: d.created_at, last_seen_at: d.last_seen, push: false, this: false })
    const own = this.devices.filter((d) => d.account === me.id)
    if (path === '/api/devices/app-devices' && method === 'GET') return { status: 200, body: { devices: own.map(entry), max: 30, app_store_url: '', has_app: true } }
    if (path === '/api/devices/app-devices' && method === 'DELETE') {
      this.devices = this.devices.filter((d) => d.account !== me.id)
      return { status: 200, body: { removed: own.length } }
    }
    const device = path.match(/^\/api\/devices\/app-devices\/([^/]+)(\/push-kinds)?$/)
    if (device) {
      const found = own.find((d) => d.id === device[1])
      if (!found) return error(404, 'not_found')
      if (device[2]) return { status: 200, body: { kinds: [] } }
      if (method === 'DELETE') {
        this.devices = this.devices.filter((d) => d !== found)
        return { status: 204 }
      }
      if (method === 'PATCH') {
        found.name = String(body.name ?? '').trim() || found.name
        return { status: 200, body: entry(found) }
      }
    }
    if (path === '/api/devices/app-pairing' && method === 'POST') {
      // As the module's `pairing.start`: the app switched off first, then pairing.
      if (!this.settings.app_enabled) return error(403, 'app_disabled')
      if (!this.settings.app_pairing_allowed) return error(403, 'app_pairing_disabled')
      const address = String(this.settings.public_url || body.address || '')
      if (!address) return error(422, 'app_address_missing')
      if ([...this.pairings.values()].filter((p) => p.account === me.id && p.state === 'waiting').length >= 5) return error(409, 'too_many_pairings')
      const id = uuid4()
      const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
      const code = Array.from({ length: 8 }, (_, i) => letters[(i * 7 + this.pairings.size * 3) % letters.length]).join('')
      const pairing = { id, account: me.id, code: `${code.slice(0, 4)}-${code.slice(4)}`, state: 'waiting' as const, device: null, expires_at: this.iso(this.clock() + 600_000) }
      this.pairings.set(id, pairing)
      const link = `nextasks://connect?server=${encodeURIComponent(address)}&address=${encodeURIComponent(address)}&pairing=${id}&secret=fake`
      const qr = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><rect width="21" height="21" fill="#fff"/><path d="M1 1h7v7H1zM13 1h7v7h-7zM1 13h7v7H1zM10 10h2v2h-2zM14 14h3v3h-3z" fill="#000"/></svg>`
      return { status: 201, body: { id, secret: 'fake', code: pairing.code, expires_at: pairing.expires_at, address, link, qr_svg: qr, app_store_url: '' } }
    }
    const pairing = path.match(/^\/api\/devices\/app-pairing\/([^/]+)$/)
    if (pairing) {
      const found = this.pairings.get(pairing[1])
      if (!found || found.account !== me.id) return error(404, 'not_found')
      if (method === 'DELETE') {
        this.pairings.delete(found.id)
        return { status: 204 }
      }
      const made = this.devices.find((d) => d.account === me.id && d.name === found.device)
      return { status: 200, body: { state: found.state === 'connected' ? 'used' : found.state, device: made ? entry(made) : null } }
    }
    if (path === '/api/devices/app-connect' && method === 'POST') {
      const address = encodeURIComponent(String(this.settings.public_url || 'http://localhost'))
      const redirect = body.state ? `nextasks://connected?code=fake&state=${encodeURIComponent(String(body.state))}` : `nextasks://connect?server=${address}&address=${address}&pairing=fake&secret=fake`
      return { status: 200, body: { redirect } }
    }
    const operatorView = path.match(/^\/api\/devices\/server\/accounts\/(\d+)\/devices$/)
    if (operatorView) {
      const theirs = this.devices.filter((d) => d.account === Number(operatorView[1]))
      if (method === 'DELETE') {
        this.devices = this.devices.filter((d) => !theirs.includes(d))
        return { status: 200, body: { removed: theirs.length } }
      }
      return { status: 200, body: { count: theirs.length, devices: theirs.map((d) => ({ kind: 'ios', model: null, last_seen_at: d.last_seen })) } }
    }
    return null
  }

  /** Lets a pairing count as done (an iPhone took it). */
  connectPairing(id: string, device: string): void {
    const found = this.pairings.get(id)
    if (!found) return
    found.state = 'connected'
    found.device = device
    this.devices.push({ id: uuid4(), account: found.account, name: device, created_at: this.iso(), last_seen: this.iso() })
  }

  /** One language of the operator: its texts for anybody, adding and removing for the operator (sprachen 1.0.0). */
  private async localeCall(method: string, code: string, body: unknown, account: number | null, headers: Record<string, string>): Promise<Answer> {
    const found = this.locales.get(code)
    if (method === 'GET') return found ? { status: 200, body: found.texts } : error(404, 'not_found')
    if (account === null) return error(401, 'not_signed_in')
    if (!this.accounts.get(account)?.operator) return error(403, 'operator_only')
    this.localeClients.push(headers['x-nextasks-client'] ?? '')
    if (method === 'DELETE') return this.locales.delete(code) ? { status: 204 } : error(404, 'not_found')
    if (method !== 'PUT') return error(405, 'not_allowed')
    const raw = body instanceof Blob ? await body.text() : typeof body === 'string' ? body : JSON.stringify(body ?? {})
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return error(422, 'locale_unusable', { reason: 'not_json' })
    }
    const { _meta: meta, ...texts } = parsed
    const name = (meta as { name?: string } | undefined)?.name ?? code
    this.locales.set(code, { name, texts })
    return { status: 200, body: { code, name, keys: Object.keys(texts).length } }
  }

  // ---- The door ---------------------------------------------------------------------------------------------------------

  /** One request, as `account` (the session's when not given). */
  async handle(method: string, url: string, body: unknown, account: number | null = this.session, headers: Record<string, string> = {}): Promise<Answer> {
    const parsed = new URL(url, 'http://fake')
    const path = parsed.pathname
    this.requests.push({ method, path: path + parsed.search, body: body instanceof FormData ? '[form]' : body })
    const failure = this.failures.find((f) => f.match === `${method} ${path}` || f.match === path)
    if (failure) {
      failure.times -= 1
      if (failure.times <= 0) this.failures = this.failures.filter((f) => f !== failure)
      const answer = error(failure.status, failure.code)
      if (failure.retryAfter) answer.headers = { 'Retry-After': String(failure.retryAfter) }
      return answer
    }
    const json = (body && !(body instanceof FormData) ? body : {}) as Data
    const invite = path.match(/^\/api\/invites\/([^/]+)(?:\/(accept))?$/)
    if (invite) return this.inviteCall(method, invite[1], invite[2])
    const join = path.match(/^\/api\/invite\/([^/]+)$/)
    if (join && method === 'POST') return this.joinWithAccount(join[1], json)
    if (join && method === 'GET') return this.inviteOffer(join[1])
    const locale = path.match(/^\/api\/locales\/([^/]+)$/)
    if (locale) return this.localeCall(method, decodeURIComponent(locale[1]), body, account, headers)
    if (path.startsWith('/api/sharing/') || path.startsWith(`${BASE}/sharing/`)) return this.sharingCall(method, path, json, account)
    if (path === '/api/immich' || path.startsWith('/api/immich/')) return this.immichCall(method, path, json, account)
    if (!path.startsWith(BASE)) return this.old(method, path, json) ?? error(404, 'not_found')
    if (account === null) return error(401, 'not_signed_in')
    if (headers['x-nextasks-client'] !== undefined && headers['x-nextasks-client'] !== 'web') return error(403, 'bad_client')
    const me = this.accounts.get(account)!
    const rest = path.slice(BASE.length)
    const query = parsed.searchParams
    if (rest === '/me' && method === 'GET') return { status: 200, body: this.meBody(me) }
    if (rest === '/me' && method === 'PUT') {
      if (typeof json.timezone === 'string') me.timezone = json.timezone
      if (json.language === 'de' || json.language === 'en') me.language = json.language
      return { status: 200, body: this.meBody(me) }
    }
    if (rest === '/changes' && method === 'GET') {
      const since = Number(query.get('since') ?? 0)
      const limit = Math.min(1000, Number(query.get('limit') ?? 500))
      if (!Number.isInteger(since) || since < 0 || !(limit > 0)) return error(422, 'invalid_input', { fields: ['since'] })
      return this.changes(account, since, limit)
    }
    if (rest === '/wait' && method === 'GET') {
      const cursor = Number(query.get('cursor') ?? 0)
      if (cursor !== this.cursor) return { status: 200, body: { cursor: this.cursor } }
      await new Promise<void>((resolve) => {
        const wake = () => {
          this.waiters.delete(wake)
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(wake, this.waitMs)
        this.waiters.add(wake)
      })
      return { status: 200, body: { cursor: this.cursor } }
    }
    if (rest === '/batch' && method === 'POST') {
      const ops = (json.ops ?? null) as Op[] | null
      if (!Array.isArray(ops) || ops.length > 200) return error(422, 'invalid_input', { fields: ['ops'] })
      if (JSON.stringify(json).length > 2 * 1024 * 1024) return error(413, 'too_large')
      return { status: 200, body: { results: ops.map((op) => this.apply(account, op)), cursor: this.cursor } }
    }
    if (rest === '/files' && method === 'POST' && body instanceof FormData) return this.file(account, body)
    const file = rest.match(/^\/files\/([^/]+)$/)
    if (file && method === 'GET') {
      const row = this.row('attachment', file[1])
      if (!row || !this.sees(account, row)) return error(404, 'not_found')
      return { status: 200, blob: this.files.get(row.data.hash as string), headers: { ETag: String(row.data.hash) } }
    }
    const avatar = rest.match(/^\/people\/(\d+)\/avatar$/)
    if (avatar) return error(404, 'not_found')
    const spaceCall = rest.match(/^\/spaces\/([^/]+)\/(invites|members)(?:\/([^/]+))?$/)
    if (spaceCall) return this.spaceCall(account, method, [spaceCall[1], spaceCall[2], spaceCall[3]], json)
    if (rest === '/webpush/key' && method === 'GET') return { status: 200, body: { public_key: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U' } }
    if (rest === '/webpush' && method === 'PUT') {
      this.webpush = this.webpush.filter((w) => w.endpoint !== json.endpoint)
      this.webpush.push({ id: this.webpush.reduce((top, w) => Math.max(top, w.id), 0) + 1, account, endpoint: String(json.endpoint), agent: typeof navigator === 'undefined' ? '' : navigator.userAgent, since: this.iso() })
      return { status: 204 }
    }
    if (rest === '/webpush' && method === 'DELETE') {
      this.webpush = this.webpush.filter((w) => w.endpoint !== json.endpoint)
      return { status: 204 }
    }
    return error(404, 'not_found')
  }

  private meBody(me: Account) {
    return {
      version: 'dev',
      now: this.clock(),
      account: { id: me.id, name: me.name, username: me.username, operator: me.operator, timezone: me.timezone, language: me.language, avatar_hash: me.avatar_hash },
      device: null,
      features: this.features,
      limits: this.limits,
    }
  }

  /** A `fetch` that talks to this server as `account` (the session's when not given). */
  fetcher(account?: number): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
    return async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = (init.method ?? 'GET').toUpperCase()
      if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError')
      let body: unknown = undefined
      if (init.body instanceof FormData) body = init.body
      else if (typeof init.body === 'string' && init.body) body = JSON.parse(init.body)
      else if (init.body instanceof Blob) body = init.body
      const headers: Record<string, string> = {}
      new Headers(init.headers).forEach((value, key) => (headers[key.toLowerCase()] = value))
      this.pending += 1
      try {
        const answer = await new Promise<Answer>((resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
          void this.handle(method, url, body, account ?? this.session, headers).then(resolve, reject)
        })
        const responseHeaders = new Headers(answer.headers)
        if (answer.blob) return new Response(answer.blob, { status: answer.status, headers: responseHeaders })
        if (answer.status === 204 || answer.body === undefined) return new Response(null, { status: answer.status === 200 ? 204 : answer.status, headers: responseHeaders })
        responseHeaders.set('Content-Type', 'application/json')
        return new Response(JSON.stringify(answer.body), { status: answer.status, headers: responseHeaders })
      } finally {
        this.pending -= 1
      }
    }
  }
}

function reminderKey(field: string): string | null {
  if (['list_id', 'section_id', 'parent_id', 'position'].includes(field)) return 'place'
  if (['due_date', 'due_time', 'repeat', 'repeat_from'].includes(field)) return 'due'
  if (['completed_at', 'completed_by'].includes(field)) return 'completion'
  if (['id', 'created_by', 'created_at'].includes(field)) return null
  return field
}

/** A small world: Robin (operator) and Alex, Robin's "Private" and a shared space "Family" with a list. */
export function smallWorld(server = new FakeServer()): { server: FakeServer; robin: number; alex: number; family: string; home: string; privateList: string } {
  const robin = server.addAccount('Robin', { operator: true })
  const alex = server.addAccount('Alex')
  const family = server.addSpace('Family', robin, { color: 'green', icon: 'house' })
  server.join(family, alex, 'member')
  const home = server.addList(family, 'Home', { color: 'orange', icon: 'house' })
  const privateList = [...server.rows.values()].find((r) => r.kind === 'list' && server.data('space', r.data.space_id as string)?.private && server.member(r.data.space_id as string, robin))!.id
  server.session = robin
  return { server, robin, alex, family, home, privateList }
}
