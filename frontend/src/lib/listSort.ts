/**
 * How one person sorts a list (``list_pref.sort``, contract 0.11; rules in ``datenmodell.md``, „Sortieren“):
 * by hand (position), by due date (without a date last), by priority (high first, then by due date) or by title
 * (as people read it, numbers as numbers). Ties always end on position, then id, so every device shows one order.
 */
import { byPosition } from '../sync/position'
import { byDue } from '../sync/tiles'
import type { ListSort, Reminder } from '../sync/types'

export const SORTS: ListSort[] = ['manual', 'due', 'priority', 'title']

const titles = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

export function byListSort(sort: ListSort | undefined): (a: Reminder, b: Reminder) => number {
  switch (sort) {
    case 'due':
      return byDue
    case 'priority':
      return (a, b) => (b.priority ?? 0) - (a.priority ?? 0) || byDue(a, b)
    case 'title':
      return (a, b) => titles.compare(a.title, b.title) || byPosition(a, b)
    default:
      return byPosition
  }
}
