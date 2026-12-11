/**
 * A list as a week: seven day columns from today with the list's open tasks of each day, and above them what has no
 * day in the week, the overdue ones and those without a date. "List" and "Sections" are the list's own look
 * (its field view, the same on every device); "Week" is this device's choice for this list (`nextasks.listWeek.<list>.
 * <account>`), so the iPhone and other devices keep theirs. A phone shows the list's own look.
 */
import { useEngine } from '../state/sync'
import { byDue } from '../sync/tiles'
import type { List, Reminder } from '../sync/types'
import type { View } from '../sync/view'
import { useDevicePref } from './devicePref'

export type ListLook = 'list' | 'columns' | 'week'

export const LOOKS: ListLook[] = ['list', 'columns', 'week']

/** Days a page of the week holds. */
export const WEEK_DAYS = 7

/** The narrowest a day column of the week gets; narrower windows scroll sideways. */
export const WEEK_DAY_MIN = 168

export function useListLook(list: List): [ListLook, (look: ListLook) => void] {
  const engine = useEngine()
  const [week, setWeek] = useDevicePref(`listWeek.${list.id}`, (raw) => raw === '1')
  const look: ListLook = week ? 'week' : list.view === 'columns' ? 'columns' : 'list'
  return [
    look,
    (next) => {
      if (next === 'week') return setWeek('1')
      setWeek(null)
      if (list.view !== next) engine.put('list', list.id, { view: next })
    },
  ]
}

export interface WeekParts {
  /** Open tasks of an earlier day, every level, by date. */
  late: Reminder[]
  /** Open tasks without a date, only those standing on their own (a subtask goes with its task). */
  undated: Reminder[]
  /** Open tasks from today on, every level, by date: the day columns take them. */
  dated: Reminder[]
}

export function weekParts(view: View, listId: string, today: string): WeekParts {
  const open = view.live.filter((r) => r.list_id === listId && !r.completed_at)
  return {
    late: open.filter((r) => r.due_date && r.due_date < today).sort(byDue),
    undated: open.filter((r) => !r.due_date && !r.parent_id).sort(byDue),
    dated: open.filter((r) => r.due_date && r.due_date >= today).sort(byDue),
  }
}
