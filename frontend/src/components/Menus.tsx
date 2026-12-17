/**
 * What the context menu offers on a task, a list, a space and an own filter: the actions the web has elsewhere already (the "…"
 * menus, the detail, the dialogs), nothing the server could not do. A member sees no manager's entries.
 */
import { ArrowUpDown, Bell, Bookmark, CalendarDays, Check, ChevronsUp, Columns3, Eye, EyeOff, FolderInput, FolderPlus, Link2, List as ListIcon, ListPlus, ListTree, LogOut, PanelRightOpen, Pencil, RotateCcw, SkipForward, SquareArrowOutUpRight, Star, Trash2, Users } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router-dom'

import { ApiError } from '../api/client'
import { deleteFilter, dueChange, moveList, moveReminder, setFilterHidden, setPref, setSpaceHidden, siblingsAt, trashReminder } from '../lib/actions'
import { assign } from '../lib/assign'
import { copyText } from '../lib/copy'
import { dayLabel, localDay } from '../lib/due'
import { LOOKS, useListLook } from '../lib/listWeek'
import { SORTS } from '../lib/listSort'
import { usePhone } from '../lib/phone'
import { errorText } from '../lib/errors'
import { useFocusOffered } from '../lib/focus'
import { showNotice } from '../lib/notice'
import { assignable } from '../lib/shared'
import { skipFields, skipReminder } from '../lib/skip'
import { parkReminder, SOMEDAY_ICON } from '../lib/someday'
import { colorOf } from '../lib/color'
import { useEngine, useView } from '../state/sync'
import { addDays } from '../sync/repeat'
import { AppError } from '../sync/transport'
import { offered, pickAssignee } from '../sync/rotation'
import type { Filter, List, Reminder, Space } from '../sync/types'
import type { Question } from './ConfirmDialog'
import { useContextMenu, type MenuItems } from './ContextMenu'
import { personName } from './People'
import { useShell } from './Shell'
import { useShareTexts } from '../vendor/nexteilen/teilen'
import { symbolOf } from '../vendor/nexui'

type T = (key: string, values?: Record<string, unknown>) => string

/** The questions before deleting a list, a space, a filter: the same from the menus and from the dialogs. */
export function askTrashList(list: List, t: T, run: () => void): Question {
  return { title: t('list.deleteTitle', { name: list.name }), text: t('list.deleteText'), confirm: t('list.delete'), run }
}

export function askTrashSpace(space: Space, t: T, run: () => void): Question {
  return { title: t('space.deleteTitle', { name: space.name }), text: t('space.deleteText'), confirm: t('space.delete'), run }
}

export function askDeleteFilter(filter: Filter, t: T, run: () => void): Question {
  return { title: t('filter.deleteTitle', { name: filter.name }), text: t('filter.deleteText'), final: true, confirm: t('filter.delete'), run }
}

const wide = () => typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 1024px)').matches

/** The menu of a task: in a list, a collection, the search, on the board, as a subtask. */
export function useTaskMenu(reminder: Reminder) {
  const { t, i18n } = useTranslation()
  const engine = useEngine()
  const view = useView()
  const shell = useShell()
  const focus = useFocusOffered()
  return useContextMenu((): MenuItems => {
    const id = reminder.id
    const list = view.list(reminder.list_id)
    const space = list ? view.space(list.space_id) : undefined
    // Only where others share the space: alone, there is nobody to assign to.
    const members = assignable(view, reminder.list_id)
    const put = (fields: Record<string, unknown>) => engine.put('reminder', id, fields)
    const due = (date: string | null) => put(dueChange(reminder, date, reminder.due_time))
    const today = localDay()
    const move = (spot: { list_id: string; section_id: string | null; parent_id: null }) => moveReminder(engine, view, id, spot, siblingsAt(view, spot, id).length)
    return [
      { label: t('menu.open'), icon: SquareArrowOutUpRight, keys: 'Enter', run: () => shell.openReminder(id) },
      wide() && { label: t(shell.pane === id ? 'menu.hideInPane' : 'menu.showInPane'), icon: PanelRightOpen, run: () => shell.togglePane(id) },
      'line',
      { label: t(reminder.completed_at ? 'menu.reopen' : 'menu.complete'), icon: Check, keys: 'X', run: () => engine.toggle(id) },
      // A repeating task: on to its next date without being done (issue #6).
      skipFields(reminder, today) && { label: t('menu.skip'), icon: SkipForward, run: () => skipReminder(engine, reminder, today, (title, next) => t('reminder.skipped', { title, date: dayLabel(next, today, i18n.language, t) })) },
      { label: t(reminder.flagged ? 'menu.unmark' : 'menu.mark'), icon: Bookmark, keys: 'F', run: () => put({ flagged: !reminder.flagged }) },
      // The focus of the day, on "Today" only.
      focus?.ready && !reminder.completed_at && { label: t(focus.has(id) ? 'today.focus.remove' : focus.full ? 'today.focus.full' : 'today.focus.add'), icon: Star, checked: focus.has(id), disabled: !focus.has(id) && focus.full, run: () => focus.toggle(id) },
      { label: t('detail.priority'), icon: ChevronsUp, items: [0, 1, 2, 3].map((p) => ({ label: t(`priority.${p}`), checked: reminder.priority === p, run: () => put({ priority: p }) })) },
      {
        label: t('detail.due'),
        icon: CalendarDays,
        items: [
          { label: t('detail.today'), checked: reminder.due_date === today, run: () => due(today) },
          { label: t('menu.tomorrow'), checked: reminder.due_date === addDays(today, 1), run: () => due(addDays(today, 1)) },
          { label: t('menu.nextWeek'), checked: reminder.due_date === addDays(today, 7), run: () => due(addDays(today, 7)) },
          'line',
          { label: t('someday.set'), icon: SOMEDAY_ICON, disabled: !reminder.due_date, run: () => parkReminder(engine, reminder, (title) => t('someday.moved', { title })) },
        ],
      },
      members.length > 0 && {
        label: t('menu.assign'),
        icon: Users,
        items: offered(reminder, members).map((m) => {
          const on = reminder.assignees.includes(m.account_id)
          return { label: personName(view.people.get(m.account_id), t), checked: on, run: () => assign(engine, view, reminder, pickAssignee(reminder, m.account_id), { offer: (count) => t('assign.offer', { count }), act: t('assign.alsoSubtasks') }) }
        }),
      },
      {
        label: t('menu.moveTo'),
        icon: FolderInput,
        items: view.spaces.filter((s) => !view.isHidden(s.id) || s.id === space?.id).flatMap((s, n): MenuItems => [
          n > 0 && 'line',
          ...view.listsOf(s.id).map((l) => {
            const sections = reminder.parent_id ? [] : view.sectionsOf(l.id)
            const here = l.id === reminder.list_id
            if (!sections.length) return { label: l.name, icon: symbolOf(l.icon).Icon, color: colorOf(l.color), disabled: here && !reminder.section_id, run: () => move({ list_id: l.id, section_id: null, parent_id: null }) }
            return {
              label: l.name,
              icon: symbolOf(l.icon).Icon,
              color: colorOf(l.color),
              items: [{ label: t('list.noSection'), checked: here && !reminder.section_id, run: () => move({ list_id: l.id, section_id: null, parent_id: null }) }, ...sections.map((sec) => ({ label: sec.name, checked: here && reminder.section_id === sec.id, run: () => move({ list_id: l.id, section_id: sec.id, parent_id: null }) }))],
            }
          }),
        ]),
      },
      'line',
      !reminder.parent_id && {
        label: t('menu.addSubtask'),
        icon: ListTree,
        run: () => {
          shell.openReminder(id)
          setTimeout(() => document.querySelector<HTMLInputElement>(`[data-testid="detail"] input[aria-label="${t('detail.addSubtask')}"]`)?.focus(), 50)
        },
      },
      { label: t('menu.copyLink'), icon: Link2, run: () => void copyText(`${window.location.origin}/lists/${reminder.list_id}?reminder=${id}`) },
      'line',
      {
        label: t('detail.delete'),
        icon: Trash2,
        danger: true,
        keys: t('keys.del'),
        run: () => {
          trashReminder(engine, reminder, (title) => t('reminder.trashed', { title }))
          if (shell.selected === id) shell.closeReminder()
          if (shell.pane === id) shell.closePane()
        },
      },
    ]
  })
}

/** The menu of a list in the sidebar. */
export function useListMenu(list: List) {
  const { t } = useTranslation()
  const engine = useEngine()
  const view = useView()
  const shell = useShell()
  const navigate = useNavigate()
  const location = useLocation()
  const phone = usePhone()
  const [look, setLook] = useListLook(list)
  return useContextMenu((): MenuItems => {
    const space = view.space(list.space_id)
    const pref = view.pref(list.id)
    const others = view.shownSpaces.filter((s) => s.id !== list.space_id)
    return [
      { label: t('menu.open'), icon: SquareArrowOutUpRight, run: () => navigate(`/lists/${list.id}`) },
      { label: t('menu.editList'), icon: Pencil, run: () => shell.editList(list.id) },
      'line',
      { label: t('list.look.title'), icon: look === 'week' ? CalendarDays : look === 'columns' ? Columns3 : ListIcon, items: LOOKS.filter((choice) => !phone || choice !== 'week').map((choice) => ({ label: t(`list.look.${choice}`), checked: look === choice, run: () => setLook(choice) })) },
      { label: t('list.showDone'), icon: Eye, checked: pref.show_completed, run: () => setPref(engine, list.id, { show_completed: !pref.show_completed }) },
      { label: t('list.sortBy'), icon: ArrowUpDown, items: SORTS.map((choice) => ({ label: t(`list.sort.${choice}`), checked: (pref.sort ?? 'manual') === choice, run: () => setPref(engine, list.id, { sort: choice }) })) },
      space && !space.private && { label: t('list.notifyOn'), icon: Bell, checked: pref.notify_changes, run: () => setPref(engine, list.id, { notify_changes: !pref.notify_changes }) },
      others.length > 0 && { label: t('menu.moveToSpace'), icon: FolderInput, items: others.map((s) => ({ label: s.name, icon: symbolOf(s.icon).Icon, color: colorOf(s.color), run: () => moveList(engine, view, list.id, s.id, view.listsOf(s.id).length) })) },
      'line',
      { label: t('list.delete'), icon: Trash2, danger: true, run: () => shell.ask(askTrashList(list, t, () => {
        engine.trash('list', list.id)
        if (location.pathname === `/lists/${list.id}`) navigate('/today')
      })) },
    ]
  })
}

/** Hides a space for oneself; a page of one of its lists that is open goes to "Today". */
export function useHideSpace(): (spaceId: string) => void {
  const engine = useEngine()
  const view = useView()
  const navigate = useNavigate()
  const location = useLocation()
  return (spaceId) => {
    setSpaceHidden(engine, spaceId, true)
    const open = /^\/lists\/([^/]+)/.exec(location.pathname)?.[1]
    if (open && view.list(open)?.space_id === spaceId) navigate('/today')
  }
}

/** The menu of a space's head in the sidebar. */
export function useSpaceMenu(space: Space) {
  const { t, i18n } = useTranslation()
  // The words of sharing are the module's (plan "Teilen – Modul", decision 10): "Teilen …", "Verlassen …".
  const shareTerms = useShareTexts(i18n.language).terms
  const engine = useEngine()
  const shell = useShell()
  const navigate = useNavigate()
  const leave = useLeaveSpace()
  const hide = useHideSpace()
  return useContextMenu((): MenuItems => {
    const manager = space.role === 'manager'
    return [
      { label: t('sidebar.newList'), icon: ListPlus, run: () => shell.newList(space.id) },
      { label: t('sidebar.newSpace'), icon: FolderPlus, run: () => shell.newSpace() },
      'line',
      manager && { label: t('menu.editSpace'), icon: Pencil, run: () => shell.editSpace(space.id) },
      { label: t('space.hide'), icon: EyeOff, run: () => hide(space.id) },
      !space.private && 'line',
      !space.private && manager && { label: shareTerms.shareMenu, icon: Users, run: () => shell.share(space.id) },
      !space.private && { label: shareTerms.leaveMenu, icon: LogOut, run: () => leave(space.id) },
      !space.private && manager && 'line',
      !space.private &&
        manager && {
          label: t('space.delete'),
          icon: Trash2,
          danger: true,
          run: () =>
            shell.ask(
              askTrashSpace(space, t, () => {
                engine.trash('space', space.id)
                navigate('/today')
              }),
            ),
        },
    ]
  })
}

/** The menu of an own filter in the sidebar: open, change, hide (it stays in the settings), delete for good. */
export function useFilterMenu(filter: Filter) {
  const { t } = useTranslation()
  const engine = useEngine()
  const shell = useShell()
  const navigate = useNavigate()
  const location = useLocation()
  return useContextMenu((): MenuItems => [
    { label: t('menu.open'), icon: SquareArrowOutUpRight, run: () => navigate(`/filters/${filter.id}`) },
    { label: t('menu.editFilter'), icon: Pencil, run: () => shell.editFilter(filter.id) },
    { label: t('filter.hide'), icon: EyeOff, run: () => setFilterHidden(engine, filter.id, true) },
    'line',
    {
      label: t('filter.delete'),
      icon: Trash2,
      danger: true,
      run: () =>
        shell.ask(
          askDeleteFilter(filter, t, () => {
            deleteFilter(engine, filter.id)
            if (location.pathname === `/filters/${filter.id}`) navigate('/today')
          }),
        ),
    },
  ])
}

/** The menu of an entry of the trash: bring it back (for good the server removes it by itself after 30 days). */
export function useTrashMenu(restore: (() => void) | null) {
  const { t } = useTranslation()
  return useContextMenu((): MenuItems => (restore ? [{ label: t('trash.restore'), icon: RotateCcw, run: restore }] : []))
}

function codeOf(error: unknown): string {
  return error instanceof AppError || error instanceof ApiError ? error.code : 'internal_error'
}

/** "Leave the space …" (everybody in a shared space, since 0.10.0 outside the dialog "Share", which only who manages
 * the space sees): the question, then out of the space on the module's way (`DELETE /api/app/1/sharing/space/{id}/
 * people/{me}`, teilen 0.1.1: alone in a space one may go, the space then waits 30 days; the last manager stays while
 * others are in it) and to "Today". A refusal speaks the module's words. */
export function useLeaveSpace(): (spaceId: string) => void {
  const { t, i18n } = useTranslation()
  const shareTexts = useShareTexts(i18n.language)
  const engine = useEngine()
  const view = useView()
  const shell = useShell()
  const navigate = useNavigate()
  return (spaceId: string) => {
    const space = view.space(spaceId)
    if (!space) return
    shell.ask({
      title: t('share.leaveTitle', { space: space.name }),
      text: t('share.leaveText'),
      confirm: shareTexts.terms.leave,
      run: () =>
        void engine.call('DELETE', `/sharing/space/${encodeURIComponent(spaceId)}/people/${view.me}`).then(
          () => navigate('/today'),
          (error: unknown) => {
            const code = codeOf(error)
            showNotice({ text: (shareTexts.error as Record<string, string>)[code] ?? errorText(code) })
          },
        ),
    })
  }
}
