/**
 * Several times in one day (`times` of a reminder, issue #9; the server's `services/times.py`): one task that is due at
 * each of them. `due_time` is the one it stands on; ticking off completes that one and what has passed by then, and the
 * task moves on to the next time of the day, after the last one to its next date.
 */
import type { Data, Reminder } from './types'

/** The most times in one day. */
export const MOST_TIMES = 12

type Timed = Pick<Reminder, 'due_date' | 'due_time' | 'times'>

/** Sorted, each once; a single one is none (`due_time` says it already). */
export function cleanTimes(times: string[]): string[] {
  const out = [...new Set(times.filter(Boolean))].sort()
  return out.length > 1 ? out : []
}

/** What the done copy of one time of a day is named after. */
export function timeOccurrence(day: string, time: string): string {
  return `${day}T${time}`
}

/** The next time of the same day after ticking off on the day `on` at `now`; null when the day is through. */
export function followingTime(reminder: Timed, on: string, now: string | null): string | null {
  const { due_date: day, due_time: stands, times } = reminder
  if (!day || !stands || !times.length || on > day) return null
  const done = on === day && now && now > stands ? now : stands
  return times.find((time) => time > done) ?? null
}

/** The times still to come on the day after the one the task stands on. */
export function laterTimes(reminder: Partial<Timed>): string[] {
  const stands = reminder.due_time
  return stands ? (reminder.times ?? []).filter((time) => time > stands) : []
}

/** The time a task starts another day with: the first of several, else the one it has. */
export function firstTime(reminder: Pick<Reminder, 'due_time'> & Partial<Pick<Reminder, 'times'>>): string | null {
  return reminder.due_time ? (reminder.times?.[0] ?? reminder.due_time) : null
}

/**
 * The fields after the times of the day were changed to `wanted`. The task keeps standing on its time; is that one
 * gone, it goes to the next one. A new one still to come today, or any new one of a later day, may be the next.
 */
export function timesChange(reminder: Timed & Pick<Reminder, 'repeat' | 'repeat_from'>, wanted: string[], today: string, now: string): Data {
  const all = [...new Set(wanted.filter(Boolean))].sort()
  const stands = reminder.due_time
  const had = reminder.times.length ? reminder.times : stands ? [stands] : []
  let next = stands && all.includes(stands) ? stands : (all.find((time) => time > (stands ?? '')) ?? all[0] ?? null)
  if (reminder.due_date && reminder.due_date > today) next = all[0] ?? null
  else if (reminder.due_date === today) next = all.find((time) => !had.includes(time) && time >= now && time < (next ?? '')) ?? next
  return { times: cleanTimes(all), due_date: reminder.due_date, due_time: next, repeat: reminder.repeat, repeat_from: reminder.repeat_from }
}

/** The time a further one is offered with: four hours after the last, by the full or half hour, within the day. */
export function offeredTime(times: string[]): string {
  const [h, m] = (times[times.length - 1] ?? '08:00').split(':').map(Number)
  const free = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  for (const step of [240, 120, 60, 30, 15, 5, 1]) if (h * 60 + m + step < 1440) return free(h * 60 + m + step)
  for (let minutes = 0; minutes < 1440; minutes += 60) if (!times.includes(free(minutes))) return free(minutes)
  return '12:00'
}
