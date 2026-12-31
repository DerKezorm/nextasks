/**
 * What the page does with the things: make, move, sort, clear. Each step is a `put` (or `delete`, `complete`,
 * `position`) through the engine; the order keys come from `fractional-indexing`.
 */
import type { SyncEngine } from '../sync/engine'
import { byPosition, keyAtEnd, keyAtStart, keysBetween, placeAt } from '../sync/position'
import { DONE_WORDS, DUE_WORDS, TILE_IDS, type Rules, type Tile } from '../sync/tiles'
import type { Data, FilterRules, ListSort, Reminder } from '../sync/types'
import { uuid4 } from '../sync/uuid'
import type { View } from '../sync/view'
import { inheritedAssignees } from './assign'
import { showNotice } from './notice'
import { plainNotes } from './notes'

export interface Spot {
  list_id: string
  section_id: string | null
  parent_id: string | null
}

/**
 * A new due date (and time) for a task, as the detail, the context menu and the day columns of "Scheduled" write it:
 * the four fields under one clock together. A repeating task is one record whose date is its open occurrence: a new
 * date moves that occurrence and keeps the rule; no date clears the time and the rule (as the server does).
 */
export function dueChange(reminder: Pick<Reminder, 'repeat' | 'repeat_from'> & Partial<Pick<Reminder, 'due_date' | 'due_time' | 'times'>>, date: string | null, time: string | null): Data {
  // Another day begins with the first of several times, as the server has it.
  if (date && reminder.times?.length && time === reminder.due_time && date !== reminder.due_date) time = reminder.times[0]
  return { due_date: date, due_time: date ? time : null, repeat: date ? reminder.repeat : null, repeat_from: date ? reminder.repeat_from : 'due' }
}

/** Moves a task to another day; its time, its repetition and everything else stay. */
export function moveToDay(engine: SyncEngine, reminder: Reminder, day: string): void {
  if (reminder.due_date === day) return
  engine.put('reminder', reminder.id, dueChange(reminder, day, reminder.due_time))
}

/** The reminders that share a place (same list and section, or the same parent), in order. */
export function siblingsAt(view: View, spot: Spot, without?: string): Reminder[] {
  return view.reminders
    .filter((r) => r.id !== without && !view.inTrash(r) && r.list_id === spot.list_id && (spot.parent_id ? r.parent_id === spot.parent_id : !r.parent_id && r.section_id === spot.section_id))
    .sort(byPosition)
}

/** Makes a task at `spot`. A subtask whose fields name no assignees takes those of its parent (`lib/assign.ts`). */
export function createReminder(engine: SyncEngine, view: View, spot: Spot, fields: Data, atStart = false): string {
  const id = uuid4()
  const parent = spot.parent_id ? view.reminder(spot.parent_id) : undefined
  if (parent && !('assignees' in fields)) {
    const given = inheritedAssignees(view, parent)
    if (given.length) fields = { ...fields, assignees: given }
  }
  const siblings = siblingsAt(view, spot)
  const position = atStart ? keyAtStart(siblings) : keyAtEnd(siblings)
  engine.put('reminder', id, { ...fields, list_id: spot.list_id, section_id: spot.parent_id ? null : spot.section_id, parent_id: spot.parent_id, position })
  return id
}

/** Puts a reminder at `index` among the reminders of `spot` (its subtasks go along to another list). */
export function moveReminder(engine: SyncEngine, view: View, id: string, spot: Spot, index: number): void {
  const reminder = view.reminder(id)
  if (!reminder) return
  const siblings = siblingsAt(view, spot, id)
  const { key, moved } = placeAt(siblings, Math.max(0, Math.min(index, siblings.length)))
  for (const m of moved) engine.put('reminder', m.id, { position: m.position })
  engine.put('reminder', id, { list_id: spot.list_id, section_id: spot.parent_id ? null : spot.section_id, parent_id: spot.parent_id, position: key })
  if (reminder.list_id !== spot.list_id) for (const child of view.childrenOf(id)) engine.put('reminder', child.id, { list_id: spot.list_id, section_id: null })
}

export function createSpace(engine: SyncEngine, view: View, name: string, color: string, icon: string): string {
  const id = uuid4()
  engine.put('space', id, { name, color, icon })
  // At the end of the own sidebar, once the order was ever set.
  const own = view.spaces.map((s) => view.membersOf(s.id).find((m) => m.account_id === view.me)?.position ?? null)
  if (own.some(Boolean)) engine.setSpacePosition(id, keyAtEnd(own.map((position) => ({ position }))))
  return id
}

export function createList(engine: SyncEngine, view: View, spaceId: string, name: string, color: string, icon: string): string {
  const id = uuid4()
  engine.put('list', id, { space_id: spaceId, name, color, icon, view: 'list', position: keyAtEnd(view.listsOf(spaceId)) })
  return id
}

export function createSection(engine: SyncEngine, view: View, listId: string, name: string): string {
  const id = uuid4()
  engine.put('section', id, { list_id: listId, name, position: keyAtEnd(view.sectionsOf(listId)) })
  return id
}

/** A list to `index` within a space (maybe another one). */
export function moveList(engine: SyncEngine, view: View, listId: string, spaceId: string, index: number): void {
  const siblings = view.listsOf(spaceId).filter((l) => l.id !== listId)
  const { key, moved } = placeAt(siblings, Math.max(0, Math.min(index, siblings.length)))
  for (const m of moved) engine.put('list', m.id, { position: m.position })
  const list = view.list(listId)
  engine.put('list', listId, list?.space_id === spaceId ? { position: key } : { space_id: spaceId, position: key })
}

export function moveSection(engine: SyncEngine, view: View, sectionId: string, index: number): void {
  const section = view.section(sectionId)
  if (!section) return
  const siblings = view.sectionsOf(section.list_id).filter((s) => s.id !== sectionId)
  const { key, moved } = placeAt(siblings, Math.max(0, Math.min(index, siblings.length)))
  for (const m of moved) engine.put('section', m.id, { position: m.position })
  engine.put('section', sectionId, { position: key })
}

/** The own order of the spaces: every space gets a key, so the order holds as dragged. */
export function moveSpace(engine: SyncEngine, view: View, spaceId: string, index: number): void {
  const order = view.spaces.map((s) => s.id).filter((id) => id !== spaceId)
  order.splice(Math.max(0, Math.min(index, order.length)), 0, spaceId)
  const current = (id: string) => view.membersOf(id).find((m) => m.account_id === view.me)?.position ?? null
  const keys = keysBetween(null, null, order.length)
  order.forEach((id, i) => {
    if (current(id) !== keys[i]) engine.setSpacePosition(id, keys[i])
  })
}

/** "Delete completed" of a list: every done reminder into the trash, each on its own. */
/** Puts the completed ones of a list into the trash; the notice says how many, with "Undo" for ten seconds. */
export function clearCompleted(engine: SyncEngine, view: View, listId: string, say: (count: number) => string): number {
  const done = view.live.filter((r) => r.list_id === listId && r.completed_at)
  for (const r of done) engine.trash('reminder', r.id)
  if (done.length) showNotice({ text: say(done.length), undo: () => done.forEach((r) => engine.trash('reminder', r.id, true)) })
  return done.length
}

/** A task into the trash, as nexnotes a note: the notice at the bottom brings it back for ten seconds. */
export function trashReminder(engine: SyncEngine, reminder: Pick<Reminder, 'id' | 'title'>, say: (title: string) => string): void {
  engine.trash('reminder', reminder.id)
  showNotice({ text: say(reminder.title), undo: () => engine.trash('reminder', reminder.id, true) })
}

export function setPref(engine: SyncEngine, listId: string, change: { show_completed?: boolean; notify_changes?: boolean; sort?: ListSort }): void {
  engine.put('list_pref', listId, change)
}

/** Hides a space for oneself (everywhere one signs in), or shows it again. */
export function setSpaceHidden(engine: SyncEngine, spaceId: string, hidden: boolean): void {
  engine.put('space_pref', spaceId, { hidden })
}

/** Hides a collection from the sidebar for oneself (everywhere one signs in), or shows it again. */
export function setTileHidden(engine: SyncEngine, tile: Tile, hidden: boolean): void {
  engine.put('tile_pref', TILE_IDS[tile], { hidden })
}

/** A new own filter, at the end of the filters. */
export function createFilter(engine: SyncEngine, view: View, fields: { name: string; color: string; icon: string; rules: FilterRules }): string {
  const id = uuid4()
  engine.put('filter', id, { ...fields, hidden: false, position: keyAtEnd(view.filters) })
  return id
}

export function setFilterHidden(engine: SyncEngine, filterId: string, hidden: boolean): void {
  engine.put('filter', filterId, { hidden })
}

/** Filters have no trash: deleting is for good. */
export function deleteFilter(engine: SyncEngine, filterId: string): void {
  engine.remove('filter', filterId)
}

const RULE_KEYS = ['state', 'due', 'done', 'spaces', 'lists', 'flagged', 'assignees', 'priority', 'tags']

/**
 * The conditions as stored. What this page does not know (keys and values of a newer app) stays as it was; a
 * condition the chosen state leaves without meaning (due dates for completed ones, completion days for open ones) and
 * an empty one are left out.
 */
export function writeRules(rules: Rules, before: unknown = {}): FilterRules {
  const old = (before && typeof before === 'object' && !Array.isArray(before) ? before : {}) as Record<string, unknown>
  const out: FilterRules = {}
  for (const [key, value] of Object.entries(old)) if (!RULE_KEYS.includes(key)) out[key] = value
  const unknown = (key: string, isKnown: (value: unknown) => boolean) => (Array.isArray(old[key]) ? (old[key] as unknown[]).filter((value) => !isKnown(value)) : [])
  const put = (key: string, values: unknown[]) => {
    if (values.length) out[key] = values
  }
  out.state = rules.state
  if (rules.state !== 'completed') put('due', [...rules.due, ...unknown('due', (v) => DUE_WORDS.includes(v as never))])
  if (rules.state !== 'open') put('done', [...rules.done, ...unknown('done', (v) => DONE_WORDS.includes(v as never))])
  put('spaces', rules.spaces)
  put('lists', rules.lists)
  if (rules.flagged) out.flagged = true
  put('assignees', [...rules.assignees, ...unknown('assignees', (v) => v === 'me' || v === 'nobody' || Number.isInteger(v))])
  put('priority', [...rules.priority].sort())
  put('tags', rules.tags)
  return out
}

/** Searching: title, the note as plain text, tags and link, every word must occur; hidden spaces stay out. */
export function search(view: View, query: string, withDone: boolean): Reminder[] {
  const words = query.toLowerCase().normalize('NFC').split(/\s+/).filter(Boolean)
  if (!words.length) return []
  return view.visible
    .filter((r) => withDone || !r.completed_at)
    .filter((r) => {
      const said = view.commentsOf(r.id).map((c) => c.text)
      const text = [r.title, plainNotes(r.notes), r.url ?? '', ...r.tags.map((t) => '#' + t), ...said].join(' ').toLowerCase().normalize('NFC')
      return words.every((w) => text.includes(w))
    })
}
