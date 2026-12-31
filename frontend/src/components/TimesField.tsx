/**
 * The time of a task, and further ones of the same day (issue #9): one task that is due at each of them. The time it
 * stands on is the framed one; those before it on the same day are through.
 */
import { Clock, Plus, X } from 'lucide-react'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { localDay, localTime } from '../lib/due'
import { MOST_TIMES, offeredTime, timesChange } from '../sync/times'
import type { Data, Reminder } from '../sync/types'

export default function TimesField({ reminder, onSave }: { reminder: Reminder; onSave: (fields: Data) => void }) {
  const { t } = useTranslation()
  const box = useRef<HTMLDivElement>(null)
  const several = reminder.times.length > 0
  const times = several ? reminder.times : [reminder.due_time ?? '']
  const today = localDay()
  const save = (wanted: string[]) => onSave(timesChange(reminder, wanted, today, localTime()))
  const add = () => {
    const fresh = offeredTime(times)
    save([...times, fresh])
    // The new field is there after this change is drawn; it takes the cursor.
    requestAnimationFrame(() => box.current?.querySelector<HTMLInputElement>(`input[data-time="${fresh}"]`)?.focus())
  }
  return (
    <div ref={box} className={'flex flex-wrap items-center ' + (several ? 'w-full gap-x-1 gap-y-2' : 'gap-2')} data-testid="times" role={several ? 'group' : undefined} aria-label={several ? t('detail.times') : undefined}>
      {!several && <Clock className="h-4 w-4 text-mist-500" aria-hidden />}
      {times.map((time, at) => {
        const through = several && !reminder.completed_at && !!reminder.due_time && time < reminder.due_time
        const stands = several && !reminder.completed_at && time === reminder.due_time
        return (
          <span key={several ? time : 'one'} className="flex items-center" data-state={through ? 'done' : stands ? 'now' : undefined}>
            <input
              type="time"
              data-time={time}
              // Several: written on leaving the field, as the row sorts itself and a half typed time would jump.
              {...(several ? { defaultValue: time, onBlur: (e) => e.target.value !== time && save(times.map((other, i) => (i === at ? e.target.value : other))), onKeyDown: (e) => e.key === 'Enter' && e.currentTarget.blur() } : { value: time, onChange: (e) => onSave({ due_date: reminder.due_date, due_time: e.target.value || null, repeat: reminder.repeat, repeat_from: reminder.repeat_from }) })}
              aria-label={several ? t('detail.timeAt', { n: at + 1 }) + (through ? `, ${t('detail.timeDone')}` : '') : t('detail.time')}
              title={through ? t('detail.timeDone') : undefined}
              aria-current={stands ? 'time' : undefined}
              className={'nt-field h-9 w-auto px-2' + (through ? ' text-mist-500 line-through' : stands ? ' border-accent-400' : '')}
            />
            {several && (
              <button type="button" className="nt-icon-btn h-8 w-7" onClick={() => save(times.filter((_, i) => i !== at))} aria-label={t('detail.removeTime', { time })} title={t('detail.removeTime', { time })}>
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            )}
          </span>
        )
      })}
      {reminder.due_time && times.length < MOST_TIMES && (
        <button type="button" className="nt-btn-quiet flex items-center gap-1 text-xs" onClick={add} data-testid="add-time">
          <Plus className="h-3.5 w-3.5" aria-hidden />
          {t('detail.addTime')}
        </button>
      )}
    </div>
  )
}
