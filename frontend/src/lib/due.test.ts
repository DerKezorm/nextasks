/**
 * The due date of a row says the date of a weekday within the week and how far off it is: minutes within the hour,
 * hours from yesterday to tomorrow when it has a time, else days; nothing where "today", "tomorrow" or "yesterday"
 * already say it.
 */
import type { TFunction } from 'i18next'
import { describe, expect, it } from 'vitest'

import { dueLabel, relativeDue } from './due'

const words: Record<string, string> = { 'due.today': 'Heute', 'due.tomorrow': 'Morgen', 'due.yesterday': 'Gestern' }
const t = ((key: string) => words[key] ?? key) as unknown as TFunction
// Friday, 11 December 2026, 12:00 in the browser's zone.
const NOW = new Date(2026, 11, 11, 12, 0)
const TODAY = '2026-12-11'

describe('a due date in a row', () => {
  it('names the date of a weekday within the week and the days until it', () => {
    expect(dueLabel({ due_date: '2026-12-17', due_time: '18:00' }, TODAY, 'de', t, NOW)).toBe('Donnerstag, 17. Dez., 18:00 · in 6 Tagen')
    expect(dueLabel({ due_date: '2026-12-17', due_time: null }, TODAY, 'en', t, NOW)).toBe('Thursday, Dec 17 · in 6 days')
  })

  it('counts hours to a time tomorrow and minutes within the hour', () => {
    expect(dueLabel({ due_date: '2026-12-12', due_time: '09:00' }, TODAY, 'de', t, NOW)).toBe('Morgen, 09:00 · in 21 Std.')
    expect(relativeDue({ due_date: TODAY, due_time: '12:25' }, NOW, 'de')).toBe('in 25 Min.')
    expect(relativeDue({ due_date: TODAY, due_time: '08:00' }, NOW, 'de')).toBe('vor 4 Std.')
  })

  it('says nothing more where the words already do', () => {
    expect(dueLabel({ due_date: '2026-12-10', due_time: null }, TODAY, 'de', t, NOW)).toBe('Gestern')
    expect(dueLabel({ due_date: '2026-12-12', due_time: null }, TODAY, 'de', t, NOW)).toBe('Morgen')
    expect(dueLabel({ due_date: TODAY, due_time: null }, TODAY, 'de', t, NOW)).toBe('Heute')
    expect(relativeDue({ due_date: TODAY, due_time: '12:00' }, NOW, 'de')).toBe('')
  })

  it('counts days back for what is long overdue and leaves far dates as they were', () => {
    expect(dueLabel({ due_date: '2026-12-07', due_time: null }, TODAY, 'de', t, NOW)).toBe('Mo., 7. Dez. · vor 4 Tagen')
    expect(dueLabel({ due_date: '2027-01-15', due_time: null }, TODAY, 'de', t, NOW)).toBe('15. Jan. 2027 · in 35 Tagen')
    // Without a clock (a done task, other views) the label stays as before.
    expect(dueLabel({ due_date: '2026-12-17', due_time: null }, TODAY, 'de', t)).toBe('Donnerstag, 17. Dez.')
  })
})
