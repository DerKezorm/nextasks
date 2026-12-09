/**
 * Who a task is for, in one place of its row (issue #1): the pictures of its assignees are the button that changes
 * them. A task for nobody shows a dashed circle there under the pointer (`.nt-row-ask`; on a touch screen the context
 * menu and the detail do it). Only in shared spaces; a subtask in the detail has the same button, smaller.
 */
import { Check, UserPlus } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { assign } from '../lib/assign'
import { assignable } from '../lib/shared'
import { offered, pickAssignee, turnOf } from '../sync/rotation'
import type { Reminder } from '../sync/types'
import { useEngine, useView } from '../state/sync'
import { PersonAvatar, personName } from './People'
import { Popover } from './Popover'
import { TaskPeople } from './Rotation'

/** The words of the offer to give the subtasks the same assignees. */
// eslint-disable-next-line react-refresh/only-export-components
export function useAssignWords() {
  const { t } = useTranslation()
  return { offer: (count: number) => t('assign.offer', { count }), act: t('assign.alsoSubtasks') }
}

/** The members to pick from, oneself first (taking turns: the people of the rotation in their order). */
export function AssignChoices({ reminder }: { reminder: Reminder }) {
  const { t } = useTranslation()
  const engine = useEngine()
  const view = useView()
  const words = useAssignWords()
  const members = offered(reminder, assignable(view, reminder.list_id))
  const sorted = turnOf(reminder) ? members : [...members.filter((m) => m.account_id === view.me), ...members.filter((m) => m.account_id !== view.me)]
  return sorted.map((member) => {
    const on = reminder.assignees.includes(member.account_id)
    const person = view.people.get(member.account_id)
    return (
      <button
        key={member.account_id}
        type="button"
        role="menuitemcheckbox"
        aria-checked={on}
        className="nt-menu-item"
        onClick={() => assign(engine, view, reminder, pickAssignee(reminder, member.account_id), words)}
      >
        <PersonAvatar id={member.account_id} person={person} className="h-5 w-5 text-[10px]" />
        <span className="min-w-0 flex-1 truncate">{personName(person, t)}</span>
        <Check className={'h-4 w-4 shrink-0 text-accent-400 ' + (on ? '' : 'invisible')} aria-hidden />
      </button>
    )
  })
}

/**
 * The assignees of a task as the button that changes them. `ask`: a task for nobody offers the dashed circle (under the
 * pointer in a row, always in the detail's subtasks). A completed task shows its people without the button.
 */
export function PeopleButton({ reminder, size = 'row', ask = 'hover' }: { reminder: Reminder; size?: 'row' | 'small'; ask?: 'hover' | 'always' }) {
  const { t } = useTranslation()
  const view = useView()
  const names = reminder.assignees.map((id) => personName(view.people.get(id), t)).join(', ')
  const anybody = reminder.assignees.length > 0
  if (reminder.completed_at || !assignable(view, reminder.list_id).length) return anybody ? <TaskPeople reminder={reminder} /> : null
  const circle = size === 'row' ? 'h-[22px] w-[22px]' : 'h-5 w-5'
  return (
    <span className={anybody ? undefined : ask === 'hover' ? 'nt-row-ask' : undefined} data-testid="people-button">
      <Popover
        label={anybody ? t('assign.change', { names }) : t('assign.nobody')}
        className="flex rounded-full outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent-500"
        button={
          anybody ? (
            <TaskPeople reminder={reminder} max={size === 'row' ? 3 : 2} size={size === 'row' ? 'row' : 'card'} />
          ) : (
            <span className={'grid place-items-center rounded-full border border-dashed border-mist-500 text-mist-500 hover:border-accent-400 hover:text-accent-400 ' + circle} aria-hidden>
              <UserPlus className="h-3 w-3" strokeWidth={2.2} />
            </span>
          )
        }
      >
        {() => <AssignChoices reminder={reminder} />}
      </Popover>
    </span>
  )
}
