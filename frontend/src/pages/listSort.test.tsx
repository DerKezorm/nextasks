// Sorting a list (list_pref.sort, contract 0.11): by hand, by due date, by priority or by title, one's own per list.
import { afterEach, describe, expect, it } from 'vitest'

import { forgetPrefs } from '../lib/devicePref'
import { localDay } from '../lib/due'
import { byListSort } from '../lib/listSort'
import { addDays } from '../sync/repeat'
import type { Reminder } from '../sync/types'
import { smallWorld } from '../test/fakeServer'
import { button, click, mount, settle, titles, unmount } from '../test/harness'

afterEach(async () => {
  await unmount()
  forgetPrefs()
})

const today = localDay()

function task(title: string, position: string, extra: Partial<Reminder> = {}): Reminder {
  return { id: title, title, position, due_date: null, due_time: null, priority: 0, ...extra } as Reminder
}

describe('the order of a list', () => {
  const weigh = task('Weigh', 'a0', { due_date: '2026-12-05', due_time: '09:00', priority: 3 })
  const jab = task('jab', 'a1', { due_date: '2026-12-10', due_time: '18:00', priority: 3 })
  const bread = task('Bread', 'a2')
  const tax = task('Tax 10', 'a3', { due_date: '2026-12-05', priority: 1 })
  const tax2 = task('Tax 9', 'a4', { priority: 2 })
  const all = [jab, bread, tax2, weigh, tax]
  const order = (sort: Parameters<typeof byListSort>[0]) => [...all].sort(byListSort(sort)).map((r) => r.title)

  it('by hand follows the position', () => {
    expect(order('manual')).toEqual(['Weigh', 'jab', 'Bread', 'Tax 10', 'Tax 9'])
    expect(order(undefined)).toEqual(order('manual'))
  })

  it('by due date puts the earlier day first, a day without time before its times, no date last', () => {
    expect(order('due')).toEqual(['Tax 10', 'Weigh', 'jab', 'Bread', 'Tax 9'])
  })

  it('by priority puts high first, then by due date', () => {
    expect(order('priority')).toEqual(['Weigh', 'jab', 'Tax 9', 'Tax 10', 'Bread'])
  })

  it('by title reads like people do: no case, numbers as numbers', () => {
    expect(order('title')).toEqual(['Bread', 'jab', 'Tax 9', 'Tax 10', 'Weigh'])
  })
})

describe('sorting in the list page', () => {
  it('sorts by due date from the menu and keeps the choice as one’s own', async () => {
    const { server, home, robin, alex } = smallWorld()
    server.addReminder(home, 'Mounjaro', { position: 'a0', due_date: addDays(today, 7), due_time: '18:00' })
    server.addReminder(home, 'Weigh', { position: 'a1', due_date: addDays(today, 2), due_time: '09:00' })
    const page = await mount(server, `/lists/${home}`)
    expect(titles(page)).toEqual(['Mounjaro', 'Weigh'])
    await click(button(page, 'More about the list'))
    await click(page.querySelector('[data-testid="list-sort-due"]'))
    await settle()
    expect(titles(page)).toEqual(['Weigh', 'Mounjaro'])
    const pref = [...server.rows.values()].find((r) => r.kind === 'list_pref' && r.id === home)!
    expect(pref.data.sort).toBe('due')
    expect(pref.owner).toBe(robin)
    expect(pref.owner).not.toBe(alex)
    await click(button(page, 'More about the list'))
    expect(page.querySelector('[data-testid="list-sort-due"]')?.getAttribute('aria-checked')).toBe('true')
    await click(page.querySelector('[data-testid="list-sort-manual"]'))
    await settle()
    expect(titles(page)).toEqual(['Mounjaro', 'Weigh'])
  })
})
