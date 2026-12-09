/**
 * Who a task is for, as the rows, the context menu and the detail change it (issue #1; data model, "Neue Unteraufgabe
 * übernimmt die Zuständigen"):
 *
 * - A new subtask takes the assignees of its parent (while the parent takes turns, whose turn it is), members only,
 *   never in "Private". `createReminder` asks `inheritedAssignees` when the fields name none.
 * - Changing the assignees of a task with open subtasks that had the same ones offers, in the notice, to give the new
 *   ones to those subtasks as well. Nothing changes without the click. Several changes in a row (the detail's chips)
 *   keep comparing with the assignees before the first one, so the offer stays right until the notice is gone; changed
 *   back, the offer goes.
 */
import type { SyncEngine } from '../sync/engine'
import { takesTurns, whoseTurn } from '../sync/rotation'
import type { Reminder } from '../sync/types'
import type { View } from '../sync/view'
import { hideNotice, showNotice, UNDO_MS } from './notice'
import { assignable } from './shared'

type Parent = Pick<Reminder, 'list_id' | 'assignees' | 'rotation' | 'repeat' | 'due_date'>

/** What a new subtask of `parent` is assigned to. */
export function inheritedAssignees(view: Pick<View, 'membersOf' | 'list' | 'space'>, parent: Parent): number[] {
  const members = new Set(assignable(view, parent.list_id).map((m) => m.account_id))
  const people = parent.assignees.filter((id) => members.has(id))
  if (people.length && takesTurns(parent)) return [whoseTurn(parent.rotation, people)]
  return people
}

const same = (a: number[], b: number[]) => a.length === b.length && a.every((id) => b.includes(id))

/** The assignees of the task before the changes the shown offer is about. */
let offer: { id: string; before: number[]; until: number } | null = null

/** The open subtasks of `parent` that had the same assignees as it had `before`, and differ from `next`. */
export function followers(view: View, parent: Pick<Reminder, 'id'>, before: number[], next: number[]): Reminder[] {
  return view
    .childrenOf(parent.id)
    .filter((child) => !child.completed_at && !view.inTrash(child) && same(child.assignees, before) && !same(child.assignees, next))
}

/**
 * Gives `reminder` the assignees `next` and, where open subtasks had the same ones as the task, offers to give them
 * the new ones too. `say` words the notice and its button.
 */
export function assign(engine: SyncEngine, view: View, reminder: Reminder, next: number[], say: { offer: (count: number) => string; act: string }): void {
  const now = Date.now()
  const before = offer && offer.id === reminder.id && offer.until > now ? offer.before : reminder.assignees
  engine.put('reminder', reminder.id, { assignees: next })
  const children = followers(view, reminder, before, next)
  if (!children.length) {
    // Changed back: the offer of this task has nothing left to do.
    if (offer?.id === reminder.id && offer.until > now) hideNotice()
    if (offer?.id === reminder.id) offer = null
    return
  }
  offer = { id: reminder.id, before, until: now + UNDO_MS }
  showNotice({
    text: say.offer(children.length),
    act: {
      label: say.act,
      run: () => {
        offer = null
        const fresh = engine.view()
        const parent = fresh.reminder(reminder.id)
        if (!parent) return
        const given = inheritedAssignees(fresh, parent)
        for (const child of followers(fresh, parent, before, given)) engine.put('reminder', child.id, { assignees: given })
      },
    },
  })
}
