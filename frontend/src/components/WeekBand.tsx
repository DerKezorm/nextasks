/**
 * Above a list's week: what has no day in it. Left the overdue tasks (red, with "All to today"), right those without a
 * date with the line for new tasks. Each box folds on this device (`nextasks.weekFold.<box>.<account>`) and keeps
 * to a third of the window, scrolling inside. A card from a day dropped on "Without date" loses its date (and with it
 * its repetition, as in the detail); a row from either box dropped on a day gets that day.
 */
import { ChevronDown, ChevronRight, Clock } from 'lucide-react'
import { useEffect, useState, type DragEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { dueChange, moveToDay, type Spot } from '../lib/actions'
import { useDevicePref } from '../lib/devicePref'
import { draggedReminder } from '../lib/drag'
import { useEngine, useView } from '../state/sync'
import type { Reminder } from '../sync/types'
import { QuickEntry } from './QuickEntry'
import { ReminderRow } from './ReminderRow'

export function WeekBand({ late, undated, today, spot }: { late: Reminder[]; undated: Reminder[]; today: string; spot: Spot }) {
  const { t } = useTranslation()
  const engine = useEngine()
  const view = useView()
  const [over, setOver] = useState(false)
  // A subtask of a task in the same box stands under it.
  const rows = (items: Reminder[]) => {
    const here = new Set(items.map((r) => r.id))
    const tops = items.filter((r) => !r.parent_id || !here.has(r.parent_id))
    return tops.flatMap((top) => [{ reminder: top, depth: 0 }, ...items.filter((c) => c.parent_id === top.id).map((child) => ({ reminder: child, depth: 1 }))])
  }
  const lateTops = late.filter((r) => !r.parent_id || !late.some((p) => p.id === r.parent_id))

  useEffect(() => {
    if (!over) return
    const end = () => setOver(false)
    window.addEventListener('dragend', end)
    window.addEventListener('drop', end)
    return () => {
      window.removeEventListener('dragend', end)
      window.removeEventListener('drop', end)
    }
  }, [over])

  const dated = (event: DragEvent) => {
    const id = draggedReminder(event)
    const reminder = id ? view.reminder(id) : undefined
    return reminder && reminder.list_id === spot.list_id && reminder.due_date ? reminder : null
  }

  return (
    <div className={'mb-3 grid shrink-0 gap-3 ' + (late.length ? 'lg:grid-cols-2' : '')} data-testid="week-band">
      {late.length > 0 && (
        <Box
          kind="late"
          title={t('week.late')}
          count={late.length}
          action={
            <button type="button" className="rounded-md px-1.5 text-[12.5px] font-semibold text-accent-400 hover:underline" onClick={() => lateTops.forEach((r) => moveToDay(engine, r, today))} data-testid="week-all-today">
              {t('week.allToday')}
            </button>
          }
        >
          <div role="list">
            {rows(late).map(({ reminder, depth }) => (
              <ReminderRow key={reminder.id} reminder={reminder} depth={depth} />
            ))}
          </div>
        </Box>
      )}
      <Box
        kind="undated"
        title={t('week.undated')}
        count={undated.length}
        over={over}
        drop={{
          onDragOver: (event) => {
            if (!dated(event)) return
            event.preventDefault()
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
            setOver(true)
          },
          onDragLeave: (event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
          },
          onDrop: (event) => {
            setOver(false)
            const reminder = dated(event)
            if (!reminder) return
            event.preventDefault()
            engine.put('reminder', reminder.id, dueChange(reminder, null, null))
          },
        }}
      >
        <div role="list">
          {rows(undated).map(({ reminder, depth }) => (
            <ReminderRow key={reminder.id} reminder={reminder} depth={depth} />
          ))}
        </div>
        <QuickEntry spot={spot} label={t('week.newUndated')} />
      </Box>
    </div>
  )
}

interface DropHandlers {
  onDragOver: (event: DragEvent<HTMLElement>) => void
  onDragLeave: (event: DragEvent<HTMLElement>) => void
  onDrop: (event: DragEvent<HTMLElement>) => void
}

function Box({ kind, title, count, action, over = false, drop, children }: { kind: 'late' | 'undated'; title: string; count: number; action?: ReactNode; over?: boolean; drop?: DropHandlers; children: ReactNode }) {
  const { t } = useTranslation()
  const [folded, setFolded] = useDevicePref(`weekFold.${kind}`, (raw) => raw === '1')
  const late = kind === 'late'
  const Fold = folded ? ChevronRight : ChevronDown
  return (
    <section
      aria-label={title}
      data-testid={`week-${kind}`}
      data-over={over || undefined}
      className={'nt-group flex min-w-0 flex-col overflow-hidden transition-colors ' + (over ? 'ring-2 ring-accent-500 ' : late ? 'ring-1 ring-late/45 ' : '')}
      {...drop}
    >
      <header className="flex items-center gap-2 px-3 pt-2.5 pb-1.5">
        <button type="button" className="flex min-w-0 items-center gap-1.5 rounded-md text-left" onClick={() => setFolded(folded ? null : '1')} aria-expanded={!folded} title={t(folded ? 'week.unfold' : 'week.fold')}>
          <Fold className="h-3.5 w-3.5 shrink-0 text-mist-500" aria-hidden />
          {late && <Clock className="h-3.5 w-3.5 shrink-0 text-late" aria-hidden />}
          <h2 className={'nt-sec truncate ' + (late ? 'text-late' : '')}>{title}</h2>
          <span className={'shrink-0 text-[11px] font-medium tabular-nums ' + (late ? 'text-late' : 'text-mist-600')}>{count}</span>
        </button>
        <span className="ml-auto">{!folded && action}</span>
      </header>
      {!folded && <div className="nt-scroll max-h-[32vh] overflow-y-auto px-1 pb-1">{children}</div>}
    </section>
  )
}
