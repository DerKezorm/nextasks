// Several times in one day (issue #9): a task that is due at each of them stays one row; ticking off completes the time
// it stands on, the last one the day; the detail adds, changes and removes times.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { addDays } from '../sync/repeat'
import { cleanTimes, followingTime, laterTimes, offeredTime, timesChange } from '../sync/times'
import { FakeServer, smallWorld } from '../test/fakeServer'
import { click, mount, row, unmount } from '../test/harness'

const DAY = '2026-11-06'
const FOUR = ['07:30', '12:30', '14:30', '16:30']
const DAILY = { due_date: DAY, due_time: '07:30', times: FOUR, repeat: 'FREQ=DAILY', repeat_from: 'due' as const }

const all = (server: FakeServer, title: string) => [...server.rows.values()].filter((r) => r.kind === 'reminder' && r.data.title === title)
const open = (server: FakeServer, title: string) => all(server, title).find((r) => !r.data.completed_at)?.data

describe('the rules', () => {
  const task = { ...DAILY, repeat: null }
  it('go on to the next time still to come, and to none after the last or on a later day', () => {
    expect(followingTime(task, DAY, '07:31')).toBe('12:30')
    expect(followingTime(task, DAY, '12:31')).toBe('14:30')
    expect(followingTime(task, addDays(DAY, -1), '23:00')).toBe('12:30')
    expect(followingTime({ ...task, due_time: '16:30' }, DAY, '16:31')).toBeNull()
    expect(followingTime(task, addDays(DAY, 1), '06:00')).toBeNull()
    expect(laterTimes({ ...task, due_time: '14:30' })).toEqual(['16:30'])
    expect(cleanTimes(['12:30', '', '07:30', '12:30'])).toEqual(['07:30', '12:30'])
    expect(cleanTimes(['07:30', '07:30'])).toEqual([])
  })

  it('keep the task on its time when others change', () => {
    const at = (wanted: string[], today = DAY, now = '10:00', stands = '12:30') => timesChange({ ...task, due_time: stands }, wanted, today, now)
    expect(at([...FOUR, '18:00'])).toMatchObject({ due_time: '12:30', times: [...FOUR, '18:00'] })
    // Its time gone: the next one. A new one still to come today goes first, one that has passed does not.
    expect(at(['07:30', '14:30'])).toMatchObject({ due_time: '14:30' })
    expect(at([...FOUR, '11:00'])).toMatchObject({ due_time: '11:00' })
    expect(at([...FOUR, '09:00'])).toMatchObject({ due_time: '12:30' })
    expect(at(FOUR, addDays(DAY, -1))).toMatchObject({ due_time: '07:30' })
    expect(at(['12:30'])).toMatchObject({ due_time: '12:30', times: [] })
    expect(at([])).toMatchObject({ due_time: null, times: [] })
  })

  it('offer a time that is still free', () => {
    expect(offeredTime(['07:30'])).toBe('11:30')
    expect(offeredTime(['22:30'])).toBe('23:30')
    expect(offeredTime(['23:59'])).toBe('00:00')
  })
})

describe('in the web', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${DAY}T07:31:00`) }))
  afterEach(async () => {
    await unmount()
    vi.useRealTimers()
  })

  const tick = (page: Element, title: string) => click(row(page, title)!.querySelector('[role="checkbox"]'))

  it('stays one row that names the times to come; a tick completes one time, the last one the day', async () => {
    const { server, home } = smallWorld()
    server.addReminder(home, 'Drops', DAILY)
    const page = await mount(server, `/lists/${home}`)
    expect(row(page, 'Drops')!.textContent).toContain('Today, 07:30, 12:30 +2')
    await tick(page, 'Drops')
    expect(open(server, 'Drops')).toMatchObject({ due_date: DAY, due_time: '12:30', times: FOUR })
    expect(all(server, 'Drops').filter((r) => r.data.completed_at).map((r) => [r.data.due_date, r.data.due_time, r.data.repeat])).toEqual([[DAY, '07:30', null]])
    expect(row(page, 'Drops')!.textContent).toContain('Today, 12:30, 14:30, 16:30')
    vi.setSystemTime(new Date(`${DAY}T16:45:00`))
    await tick(page, 'Drops')
    expect(open(server, 'Drops')).toMatchObject({ due_date: addDays(DAY, 1), due_time: '07:30', times: FOUR })
  })

  it('adds, changes and removes times in the detail', async () => {
    const { server, home } = smallWorld()
    const id = server.addReminder(home, 'Drops', { ...DAILY, due_time: '08:00', times: [] })
    const page = await mount(server, `/lists/${home}?reminder=${id}`)
    const fields = () => [...page.querySelectorAll<HTMLInputElement>('[data-testid="times"] input')]
    expect(fields().map((f) => f.value)).toEqual(['08:00'])
    await click(page.querySelector('[data-testid="add-time"]'))
    expect(open(server, 'Drops')).toMatchObject({ due_time: '08:00', times: ['08:00', '12:00'] })
    expect(fields().map((f) => f.value)).toEqual(['08:00', '12:00'])
    await act(async () => {
      fields()[1].focus()
      fields()[1].value = '07:45'
      fields()[1].blur()
    })
    expect(open(server, 'Drops')).toMatchObject({ due_time: '07:45', times: ['07:45', '08:00'] })
    await click(page.querySelector('[aria-label="Remove 07:45"]'))
    expect(open(server, 'Drops')).toMatchObject({ due_time: '08:00', times: [] })
    expect(fields()).toHaveLength(1)
  })
})
