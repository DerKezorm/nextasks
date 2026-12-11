// A list as a week: seven day columns from today, above them the overdue tasks and those without a date. "Week" is this
// device's choice per list; "List" and "Sections" stay the list's own look on the server.
import { afterEach, describe, expect, it } from 'vitest'

import { forgetPrefs } from '../lib/devicePref'
import { localDay } from '../lib/due'
import { addDays } from '../sync/repeat'
import { smallWorld } from '../test/fakeServer'
import { button, click, drag, mount, settle, submit, type, unmount } from '../test/harness'

afterEach(async () => {
  await unmount()
  forgetPrefs()
  localStorage.clear()
})

const today = localDay()
const days = (page: HTMLElement) => [...page.querySelectorAll<HTMLElement>('[data-testid="day-board"] > section')].map((s) => s.dataset.day)
const column = (page: HTMLElement, day: string) => page.querySelector<HTMLElement>(`[data-testid="day-board"] > section[data-day="${day}"]`)!
const cards = (section: Element) => [...section.querySelectorAll('[data-testid="day-card"]')].map((r) => r.getAttribute('aria-label'))
const inBox = (page: HTMLElement, box: 'late' | 'undated') => [...page.querySelectorAll(`[data-testid="week-${box}"] [data-reminder]`)].map((r) => r.getAttribute('aria-label'))
const reminder = (server: ReturnType<typeof smallWorld>['server'], title: string) => [...server.rows.values()].find((r) => r.kind === 'reminder' && r.data.title === title)!

function world() {
  const all = smallWorld()
  const { server, home } = all
  server.addReminder(home, 'Mounjaro', { position: 'a0', due_date: addDays(today, 6), due_time: '18:00', repeat: 'FREQ=WEEKLY' })
  server.addReminder(home, 'Weigh', { position: 'a1', due_date: addDays(today, 1), due_time: '09:00' })
  server.addReminder(home, 'Old backup', { position: 'a2', due_date: addDays(today, -1) })
  server.addReminder(home, 'Tax papers', { position: 'a3' })
  server.addReminder(home, 'Far away', { position: 'a4', due_date: addDays(today, 9) })
  server.addReminder(home, 'Done long ago', { position: 'a5', due_date: addDays(today, -3), completed_at: '2026-01-01T10:00:00Z' })
  return all
}

async function asWeek(page: HTMLElement) {
  await click(button(page, 'Week'))
  await settle()
}

describe('a list as a week', () => {
  it('shows seven days from today, the overdue and the undated above them, and keeps the choice on this device', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await asWeek(page)
    expect(days(page)).toEqual([0, 1, 2, 3, 4, 5, 6].map((n) => addDays(today, n)))
    expect(cards(column(page, addDays(today, 1)))).toEqual(['Weigh'])
    expect(cards(column(page, addDays(today, 6)))).toEqual(['Mounjaro'])
    // Overdue has its box above, not a column; done tasks and days beyond the week show nowhere.
    expect(inBox(page, 'late')).toEqual(['Old backup'])
    expect(inBox(page, 'undated')).toEqual(['Tax papers'])
    expect(page.textContent).not.toContain('Done long ago')
    expect(page.textContent).not.toContain('Far away')
    // The cards of one list do not name it.
    expect(column(page, addDays(today, 1)).textContent).not.toContain('Home')
    // The head of a day says how far off it is.
    expect(column(page, addDays(today, 6)).querySelector('[data-testid="day-far"]')?.textContent).toBe('in 6 days')
    // The list's own look stays as it was, for the other devices.
    expect(server.data('list', home)!.view).toBe('list')
    expect([...Object.keys(localStorage)].some((key) => key.startsWith(`nextasks.listWeek.${home}.`))).toBe(true)
  })

  it('turns the page a week on and comes back to today', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await asWeek(page)
    await click(button(page, 'Later days'))
    expect(days(page)[0]).toBe(addDays(today, 7))
    expect(cards(column(page, addDays(today, 9)))).toEqual(['Far away'])
    await click(button(page, 'Today'))
    expect(days(page)[0]).toBe(today)
  })

  it('puts every overdue task on today with one click', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await asWeek(page)
    await click(page.querySelector('[data-testid="week-all-today"]'))
    await settle()
    expect(reminder(server, 'Old backup').data.due_date).toBe(today)
    expect(page.querySelector('[data-testid="week-late"]')).toBeNull()
    expect(cards(column(page, today))).toEqual(['Old backup'])
  })

  it('takes the date away from a card dropped on "No date", and gives a day to an undated row dropped on it', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await asWeek(page)
    await drag(column(page, addDays(today, 6)).querySelector('[data-testid="day-card"]')!, page.querySelector('[data-testid="week-undated"]')!)
    await settle()
    const jab = reminder(server, 'Mounjaro').data
    expect(jab.due_date).toBeNull()
    expect(jab.repeat).toBeNull()
    expect(inBox(page, 'undated')).toEqual(['Mounjaro', 'Tax papers'])
    await drag(page.querySelector('[data-testid="week-undated"] [data-reminder]')!, column(page, addDays(today, 3)))
    await settle()
    expect(reminder(server, 'Mounjaro').data.due_date).toBe(addDays(today, 3))
  })

  it('makes a new task of a day and one without a date in this list', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await asWeek(page)
    await click(column(page, addDays(today, 2)).querySelector('[data-testid="day-add"]'))
    const field = column(page, addDays(today, 2)).querySelector('[data-testid="quick-entry"]')
    await type(field, 'Pick up parcel')
    await submit(field)
    await settle()
    const parcel = reminder(server, 'Pick up parcel').data
    expect(parcel.list_id).toBe(home)
    expect(parcel.due_date).toBe(addDays(today, 2))
    const undated = page.querySelector('[data-testid="week-undated"] [data-testid="quick-entry"]')
    await type(undated, 'Call the dentist')
    await submit(undated)
    await settle()
    const dentist = reminder(server, 'Call the dentist').data
    expect(dentist.list_id).toBe(home)
    expect(dentist.due_date ?? null).toBeNull()
  })

  it('goes back to sections as the list’s own look and forgets the week', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await asWeek(page)
    await click(button(page, 'Sections'))
    await settle()
    expect(server.data('list', home)!.view).toBe('columns')
    expect(page.querySelector('[data-testid="week-band"]')).toBeNull()
    expect([...Object.keys(localStorage)].some((key) => key.startsWith(`nextasks.listWeek.${home}.`))).toBe(false)
  })
})
