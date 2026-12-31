/**
 * "Skip this time" (issue #6): a repeating task moves on to its next date by its rule without being done. Nobody did
 * the work, so the assignees stay (taking turns, whose turn it was keeps it), and the review shows the date it moved
 * over as skipped, as it does for a date moved on by hand (`services/stats.py`). It is a change of the date like any
 * other, which the app knows already: no word of the contract; the server's history tells it as skipped
 * (`services/history.py`). A rule that ends with this date has nothing to skip to, so the task offers nothing.
 */
import type { SyncEngine } from '../sync/engine'
import { step } from '../sync/repeat'
import { firstTime } from '../sync/times'
import type { Data, Reminder } from '../sync/types'
import { showNotice } from './notice'

type Skippable = Pick<Reminder, 'completed_at' | 'due_date' | 'due_time' | 'repeat' | 'repeat_from'> & Partial<Pick<Reminder, 'times'>>

/** The fields after skipping the date the task stands on, or null when there is nothing to skip to. `on` is today
 * on this device (the start of a rule that repeats from completing). */
export function skipFields(reminder: Skippable, on: string): Data | null {
  if (reminder.completed_at || !reminder.due_date || !reminder.repeat) return null
  const next = step(reminder.repeat, reminder.repeat_from ?? 'due', reminder.due_date, on)
  if (next.ended) return null
  return { due_date: next.due, due_time: firstTime(reminder), repeat: next.repeat, repeat_from: reminder.repeat_from ?? 'due' }
}

/** Skips the date; the notice names the next one and brings the date back for ten seconds. */
export function skipReminder(engine: SyncEngine, reminder: Reminder, on: string, say: (title: string, next: string) => string): void {
  const fields = skipFields(reminder, on)
  if (!fields) return
  const before = { due_date: reminder.due_date, due_time: reminder.due_time, repeat: reminder.repeat, repeat_from: reminder.repeat_from }
  engine.put('reminder', reminder.id, fields)
  showNotice({ text: say(reminder.title, fields.due_date as string), undo: () => engine.put('reminder', reminder.id, before) })
}
