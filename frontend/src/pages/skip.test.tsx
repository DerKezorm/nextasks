// "Skip this time" on a repeating task (issue #6): from the menu of a row and below the repetition in the detail, the
// task moves on to its next date by its rule without being done; whose turn it is stays; "Undo" brings the date back.
import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'

import { localDay } from '../lib/due'
import { skipFields } from '../lib/skip'
import { addDays } from '../sync/repeat'
import { FakeServer, smallWorld } from '../test/fakeServer'
import { click, mount, row, unmount } from '../test/harness'

afterEach(unmount)

const today = localDay()

function find(server: FakeServer, title: string) {
  return [...server.rows.values()].filter((r) => r.kind === 'reminder' && r.data.title === title)
}

const notice = () => document.querySelector('[data-testid="notice"]')
const rightClick = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 })))
const entry = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="context-menu"] [role^="menuitem"]')].find((b) => b.dataset.entry === label)

describe('the next date of a skip', () => {
  const task = { completed_at: null, due_date: '2026-11-24', due_time: '07:00', repeat: 'FREQ=WEEKLY;BYDAY=TU', repeat_from: 'due' as const }

  it('follows the rule, keeps the time and counts a count on', () => {
    expect(skipFields(task, '2026-11-20')).toEqual({ due_date: '2026-12-01', due_time: '07:00', repeat: 'FREQ=WEEKLY;BYDAY=TU', repeat_from: 'due' })
    expect(skipFields({ ...task, repeat: 'FREQ=DAILY;COUNT=3' }, '2026-11-20')).toMatchObject({ due_date: '2026-11-25', repeat: 'FREQ=DAILY;COUNT=2' })
  })

  it('starts from today for a rule that repeats from completing', () => {
    expect(skipFields({ ...task, repeat: 'FREQ=DAILY;INTERVAL=3', repeat_from: 'completion' }, '2026-11-28')).toMatchObject({ due_date: '2026-12-01' })
  })

  it('offers nothing without a repetition, a date, when done, or on the last date of the rule', () => {
    expect(skipFields({ ...task, repeat: null }, '2026-11-20')).toBeNull()
    expect(skipFields({ ...task, due_date: null }, '2026-11-20')).toBeNull()
    expect(skipFields({ ...task, completed_at: '2026-11-24T08:00:00.000Z' }, '2026-11-20')).toBeNull()
    expect(skipFields({ ...task, repeat: 'FREQ=DAILY;COUNT=1' }, '2026-11-20')).toBeNull()
    expect(skipFields({ ...task, repeat: 'FREQ=DAILY;UNTIL=20261124' }, '2026-11-20')).toBeNull()
  })
})

describe('skipping in the web', () => {
  it('moves the date on from the menu of a row, without a done copy, whose turn it is stays, and "Undo" brings it back', async () => {
    const { server, home, robin, alex } = smallWorld()
    server.addReminder(home, 'Bins', { due_date: today, repeat: 'FREQ=DAILY;COUNT=4', repeat_from: 'due', assignees: [robin], rotation: [robin, alex] })
    const page = await mount(server, `/lists/${home}`)
    await rightClick(row(page, 'Bins')!)
    await click(entry('Skip this time'))
    const [bins] = find(server, 'Bins')
    expect(find(server, 'Bins')).toHaveLength(1)
    expect(bins.data).toMatchObject({ due_date: addDays(today, 1), repeat: 'FREQ=DAILY;COUNT=3', completed_at: null, assignees: [robin] })
    expect(notice()?.textContent).toContain('“Bins” skipped, next: Tomorrow')
    await click(notice()!.querySelector('[data-testid="notice-undo"]'))
    expect(find(server, 'Bins')[0].data).toMatchObject({ due_date: today, repeat: 'FREQ=DAILY;COUNT=4' })
  })

  it('offers nothing for a task that does not repeat', async () => {
    const { server, home } = smallWorld()
    const once = server.addReminder(home, 'Once', { due_date: today })
    const page = await mount(server, `/lists/${home}?reminder=${once}`)
    expect(page.querySelector('[data-testid="skip"]')).toBeNull()
    await rightClick(row(page, 'Once')!)
    expect(entry('Complete')).toBeDefined()
    expect(entry('Skip this time')).toBeUndefined()
  })

  it('offers it below the repetition in the detail, naming the next date', async () => {
    const { server, home } = smallWorld()
    const plants = server.addReminder(home, 'Plants', { due_date: today, repeat: 'FREQ=DAILY;INTERVAL=2', repeat_from: 'due' })
    const page = await mount(server, `/lists/${home}?reminder=${plants}`)
    const skip = page.querySelector('[data-testid="skip"]')!
    expect(skip.textContent).toContain(`Skip this time, next: ${new Date(`${addDays(today, 2)}T12:00`).toLocaleDateString('en', { weekday: 'long' })}`)
    await click(skip)
    expect(server.data('reminder', plants)).toMatchObject({ due_date: addDays(today, 2), completed_at: null })
  })
})
