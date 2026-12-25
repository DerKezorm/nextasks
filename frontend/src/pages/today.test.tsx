// "Today" as a page of the day: the three cards with what was ticked off today, "All to today", the timeline with the
// line of now, the week band (a click leads to the day, a drop moves there), the focus of the day on the server, the
// right column shared and alone, "Plan tomorrow", the quiet card once nothing is left.
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { localDay } from '../lib/due'
import { fromNow, nowIndex } from '../lib/today'
import { addDays } from '../sync/repeat'
import { FakeServer, smallWorld } from '../test/fakeServer'
import { button, click, drag, mount, row, settle, unmount, where } from '../test/harness'

afterEach(async () => {
  await unmount()
  vi.useRealTimers()
})

const today = localDay()
const tomorrow = addDays(today, 1)

function reminder(server: FakeServer, title: string) {
  return [...server.rows.values()].find((r) => r.kind === 'reminder' && r.data.title === title)
}

function world() {
  const w = smallWorld()
  const { server, home, robin } = w
  server.addReminder(home, 'Overdue bins', { due_date: addDays(today, -1) })
  server.addReminder(home, 'Early call', { due_date: today, due_time: '00:01' })
  server.addReminder(home, 'Late pickup', { due_date: today, due_time: '23:58' })
  server.addReminder(home, 'Today without time', { due_date: today })
  server.addReminder(home, 'Swept already', { due_date: today, completed_at: new Date().toISOString(), completed_by: robin })
  server.addReminder(home, 'Tomorrow bins', { due_date: tomorrow, due_time: '19:00' })
  server.addReminder(home, 'No date')
  return w
}

const card = (page: HTMLElement, name: string) => page.querySelector<HTMLElement>(`[data-testid="card-${name}"]`)!
const titlesIn = (part: HTMLElement) => [...part.querySelectorAll('[data-reminder]')].map((r) => r.getAttribute('aria-label'))

function stats(alone: boolean, people: { id: number; done: number; due: number; due_done: number }[] = []) {
  return {
    scope: { alone, today },
    people: [
      { id: 1, name: 'Robin', me: true, former: false },
      { id: 2, name: 'Alex', me: false, former: false },
    ],
    heatmap: { from: addDays(today, -370), to: today, days: [...Array(364).fill(0), 2, 5, 1, 0, 3, 4, 1] },
    streak: { current: 12, done_today: true, record: 20 },
    today: { date: today, done: 1, due: 4, due_done: 1, open: 3, overdue: 1, people },
  }
}

describe('the words of time', () => {
  it('say how far a time is from now, by halves of an hour', () => {
    expect(fromNow('16:15', '12:40')).toEqual({ key: 'inHours', value: '3½', late: false })
    expect(fromNow('10:00', '12:05')).toEqual({ key: 'sinceHours', value: '2', late: true })
    expect(fromNow('12:55', '12:40')).toEqual({ key: 'inMinutes', value: '15', late: false })
    expect(fromNow('12:40', '12:40').key).toBe('now')
    expect(nowIndex([{ due_time: '08:00' }, { due_time: '10:00' }, { due_time: '16:15' }], '12:40')).toBe(2)
    expect(nowIndex([{ due_time: '08:00' }], '12:40')).toBe(1)
  })
})

describe('Today', () => {
  it('parts the day into overdue, with a time and some time today, and keeps what was done today ticked', async () => {
    // Noon of today: 00:01 has passed and 23:58 is still to come, whenever the run starts.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today}T12:00:00`) })
    const { server } = world()
    const page = await mount(server, '/today')
    expect(titlesIn(card(page, 'overdue'))).toEqual(['Overdue bins'])
    expect(titlesIn(card(page, 'timed'))).toEqual(['Early call', 'Late pickup'])
    expect(titlesIn(card(page, 'anytime'))).toEqual(['Today without time', 'Swept already'])
    // The line of now stands between the past and the coming time.
    const timeline = card(page, 'timed')
    const line = timeline.querySelector('[data-testid="now-line"]')!
    expect(line.compareDocumentPosition(row(timeline, 'Late pickup')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(line.compareDocumentPosition(row(timeline, 'Early call')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    expect(row(timeline, 'Early call')!.querySelector('[data-testid="from-now"]')?.textContent).toMatch(/ago$/)
    expect(row(timeline, 'Late pickup')!.querySelector('[data-testid="from-now"]')?.textContent).toMatch(/^in /)
    const swept = row(page, 'Swept already')!
    expect(swept.querySelector('[role="checkbox"]')?.getAttribute('aria-checked')).toBe('true')
    expect(swept.querySelector('[data-testid="done-by"]')?.textContent).toMatch(/^done by Robin, \d\d:\d\d$/)
    expect(page.querySelector('header')?.textContent).toContain(' · from all spaces')
    // Tomorrow on the right, not among the rows.
    expect(page.querySelector('[data-testid="today-tomorrow"]')?.textContent).toContain('Tomorrow bins · 19:00')
    expect(row(page, 'Tomorrow bins')).toBeUndefined()
    // 1 of 4 due today done, 3 of them still open and the overdue one besides: the 4 open of the head.
    expect(page.querySelector('[data-testid="progress-line"]')?.textContent).toBe('1 of 4 for today done')
    expect(page.querySelector('[data-testid="today-progress"]')?.textContent).toContain('3 still open · plus one overdue')
    expect(page.querySelector('header')?.textContent).toContain('4 open tasks, one of them overdue')
  })

  it('keeps "overdue" for what is open: one ticked off today goes to the end of some time today and counts in the ring', async () => {
    const { server, home, robin } = smallWorld()
    server.addReminder(home, 'Water the ferns', { due_date: addDays(today, -1), due_time: '18:00', repeat: 'FREQ=DAILY;INTERVAL=7' })
    const page = await mount(server, '/today')
    const line = () => page.querySelector('[data-testid="progress-line"]')?.textContent
    const tick = () => click(row(page, 'Water the ferns')!.querySelector('[role="checkbox"]'))
    expect(titlesIn(card(page, 'overdue'))).toEqual(['Water the ferns'])
    expect(line()).toBe('Nothing is due today')
    await tick()
    await settle()
    // Nothing open is overdue any more: no red heading, no "0" beside it.
    expect(card(page, 'overdue')).toBeNull()
    expect(titlesIn(card(page, 'anytime'))).toEqual(['Water the ferns'])
    expect(row(page, 'Water the ferns')!.querySelector('[role="checkbox"]')?.getAttribute('aria-checked')).toBe('true')
    expect(row(page, 'Water the ferns')!.querySelector('[data-testid="done-by"]')).not.toBeNull()
    expect(line()).toBe('1 of 1 for today done')
    expect(page.querySelector('[data-testid="today-progress"]')?.textContent).not.toContain('overdue')
    expect(page.querySelector('header')?.textContent).not.toContain('overdue')
    expect(page.querySelector('[data-testid="today-calm"]')).not.toBeNull()
    // Opened again it is overdue again.
    await tick()
    await settle()
    expect(titlesIn(card(page, 'overdue'))).toEqual(['Water the ferns'])
    expect(titlesIn(card(page, 'anytime'))).toEqual([])
    await unmount()

    // Beside open ones it stands last, and with yesterday's tick it is gone.
    server.addReminder(home, 'Sort the post', { due_date: today })
    server.addReminder(home, 'Return the books', { due_date: addDays(today, -2) })
    server.addReminder(home, 'Paid the bill', { due_date: addDays(today, -3), completed_at: new Date().toISOString(), completed_by: robin })
    server.addReminder(home, 'Done yesterday', { due_date: addDays(today, -3), completed_at: new Date(Date.now() - 26 * 3_600_000).toISOString(), completed_by: robin })
    const again = await mount(server, '/today')
    expect(titlesIn(card(again, 'overdue'))).toEqual(['Return the books', 'Water the ferns'])
    expect(titlesIn(card(again, 'anytime'))).toEqual(['Sort the post', 'Paid the bill'])
    expect(again.querySelector('[data-testid="progress-line"]')?.textContent).toBe('1 of 2 for today done')
    expect(row(again, 'Done yesterday')).toBeUndefined()
  })

  it('keeps a done subtask under its open overdue task, and a done task with an open overdue subtask above it', async () => {
    const { server, home, robin } = smallWorld()
    const late = addDays(today, -1)
    const done = { completed_at: new Date().toISOString(), completed_by: robin }
    const shed = server.addReminder(home, 'Clear the shed', { due_date: late })
    server.addReminder(home, 'Sweep the floor', { due_date: late, parent_id: shed, ...done })
    const fence = server.addReminder(home, 'Paint the fence', { due_date: late, ...done })
    server.addReminder(home, 'Buy the paint', { due_date: late, parent_id: fence })
    const page = await mount(server, '/today')
    expect(titlesIn(card(page, 'overdue'))).toEqual(['Clear the shed', 'Sweep the floor', 'Paint the fence', 'Buy the paint'])
    expect(titlesIn(card(page, 'anytime'))).toEqual([])
  })

  it('moves every overdue task to today at once', async () => {
    const { server } = world()
    const page = await mount(server, '/today')
    await click(page.querySelector('[data-testid="all-to-today"]'))
    await settle()
    expect(reminder(server, 'Overdue bins')!.data.due_date).toBe(today)
    expect(page.querySelector('[data-testid="card-overdue"]')).toBeNull()
  })

  it('shows the next seven days in the band; a click opens the day in Scheduled, a drop moves the task there', async () => {
    const { server } = world()
    const page = await mount(server, '/today')
    const days = [...page.querySelectorAll<HTMLElement>('[data-testid="band-day"]')]
    expect(days.map((d) => d.dataset.day)).toEqual(Array.from({ length: 7 }, (_, n) => addDays(today, n)))
    expect(days[1].textContent).toContain('1 · Tomorrow bins')
    await drag(row(page, 'Today without time')!, days[3])
    expect(reminder(server, 'Today without time')!.data.due_date).toBe(addDays(today, 3))
    await click(days[1])
    expect(where.path).toBe(`/scheduled?day=${tomorrow}`)
  })

  it('keeps up to three tasks in focus on the server, by the star in the row or by dropping them on the card', async () => {
    const { server, robin } = world()
    const page = await mount(server, '/today')
    await click(row(page, 'Late pickup')!.querySelector('[data-testid="row-focus"]'))
    await settle()
    expect(server.focus.get(robin)).toEqual([reminder(server, 'Late pickup')!.id])
    const focusCard = page.querySelector<HTMLElement>('[data-testid="today-focus"]')!
    await drag(row(page, 'Today without time')!, focusCard)
    await click(row(page, 'Overdue bins')!.querySelector('[data-testid="row-focus"]'))
    await settle()
    expect([...focusCard.querySelectorAll('[data-testid="focus-item"]')].map((i) => i.textContent)).toEqual(['1Late pickup', '2Today without time', '3Overdue bins'])
    // Three is the most: the star of a fourth waits.
    expect(row(page, 'Early call')!.querySelector('[data-testid="row-focus"]')?.hasAttribute('disabled')).toBe(true)
    // A task gone to the bin falls out.
    server.change('reminder', reminder(server, 'Overdue bins')!.id, { deleted_at: new Date().toISOString() })
    await unmount()
    const again = await mount(server, '/today')
    expect(again.querySelectorAll('[data-testid="focus-item"]')).toHaveLength(2)
  })

  it('changes the order of the focus by dragging or with Alt and the arrows', async () => {
    const { server, robin } = world()
    const id = (title: string) => reminder(server, title)!.id
    server.focus.set(robin, [id('Late pickup'), id('Today without time'), id('Overdue bins')])
    const page = await mount(server, '/today')
    const items = () => [...page.querySelectorAll<HTMLElement>('[data-testid="focus-item"]')]
    const shown = () => items().map((i) => i.textContent)
    expect(shown()).toEqual(['1Late pickup', '2Today without time', '3Overdue bins'])
    await drag(items()[2], items()[0])
    expect(server.focus.get(robin)).toEqual([id('Overdue bins'), id('Late pickup'), id('Today without time')])
    expect(shown()).toEqual(['1Overdue bins', '2Late pickup', '3Today without time'])
    await act(async () => {
      items()[0].querySelector('button:not([role="checkbox"])')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }))
    })
    await settle()
    expect(server.focus.get(robin)).toEqual([id('Late pickup'), id('Overdue bins'), id('Today without time')])
  })

  it('shows the family\'s day where others share a space, and "Your week" alone', async () => {
    const shared = world()
    shared.server.stats = stats(false, [
      { id: 1, done: 1, due: 2, due_done: 1 },
      { id: 2, done: 0, due: 1, due_done: 0 },
    ])
    let page = await mount(shared.server, '/today')
    expect([...page.querySelectorAll('[data-testid="family-person"]')].map((p) => p.textContent)).toEqual(['RRobin1 / 2', 'AAlex0 / 1'])
    expect(page.querySelector('[data-testid="today-your-week"]')).toBeNull()
    expect(page.querySelector('[data-testid="today-progress"]')?.textContent).toContain('Run: 12 days')
    await unmount()

    const server = new FakeServer()
    const solo = server.addAccount('Sam')
    server.session = solo
    const list = [...server.rows.values()].find((r) => r.kind === 'list')!.id
    server.addReminder(list, 'Run 5 km', { due_date: today })
    server.stats = stats(true)
    page = await mount(server, '/today')
    expect(page.querySelector('[data-testid="today-family"]')).toBeNull()
    expect(page.querySelector('[data-testid="today-your-week"] svg')?.getAttribute('aria-label')).toBe('Done on the last seven days: 2, 5, 1, 0, 3, 4, 1')
    expect(page.querySelector('[data-testid="today-focus"]')).not.toBeNull()
  })

  it('plans tomorrow: what stayed open goes to tomorrow, some time or the bin (all at once after a question)', async () => {
    const { server } = world()
    const page = await mount(server, '/today')
    await click(page.querySelector('[data-testid="plan-tomorrow-open"]'))
    const dialog = document.querySelector<HTMLElement>('[data-testid="plan-tomorrow"]')!
    expect([...dialog.querySelectorAll('[data-testid="plan-item"]')]).toHaveLength(4)
    expect(dialog.querySelector('[data-testid="plan-coming"]')?.textContent).toContain('Tomorrow bins')
    await click(button(dialog, '“Overdue bins” to tomorrow'))
    await click(button(dialog, '“Today without time” some time'))
    await settle()
    expect(reminder(server, 'Overdue bins')!.data.due_date).toBe(tomorrow)
    expect(reminder(server, 'Today without time')!.data.due_date).toBeNull()
    await click(dialog.querySelector('[data-testid="plan-all-trash"]'))
    expect(document.querySelector('[data-testid="confirm-dialog"]')).not.toBeNull()
    await click(document.querySelector('[data-testid="confirm-go"]'))
    await settle()
    expect(reminder(server, 'Late pickup')!.data.deleted_at).toBeTruthy()
    expect(reminder(server, 'Early call')!.data.deleted_at).toBeTruthy()
    expect(document.querySelector('[data-testid="plan-nothing"]')).not.toBeNull()
  })

  it('names the parent of a subtask that stands alone, after the list; under its parent it needs not (issue #3)', async () => {
    const { server, home } = smallWorld()
    const move = server.addReminder(home, 'Plan the move')
    server.addReminder(home, 'Call the movers', { due_date: today, parent_id: move })
    const party = server.addReminder(home, 'Birthday party', { due_date: today })
    server.addReminder(home, 'Bake the cake', { due_date: today, parent_id: party })
    const page = await mount(server, '/today')
    const anytime = card(page, 'anytime')
    const alone = row(anytime, 'Call the movers')!
    expect(alone.querySelector('[data-testid="row-place"]')?.textContent).toContain('Home')
    const parent = alone.querySelector<HTMLElement>('[data-testid="row-parent"]')!
    expect(parent.textContent).toContain('Plan the move')
    expect(parent.title).toBe('Subtask of “Plan the move”')
    expect(row(anytime, 'Bake the cake')!.querySelector('[data-testid="row-parent"]')).toBeNull()
    expect(row(anytime, 'Birthday party')!.querySelector('[data-testid="row-parent"]')).toBeNull()
  })

  it('names the parent in the head of a subtask\'s detail; a click opens the parent there (issue #3)', async () => {
    const { server, home } = smallWorld()
    const move = server.addReminder(home, 'Plan the move')
    const movers = server.addReminder(home, 'Call the movers', { due_date: today, parent_id: move })
    const page = await mount(server, `/today?reminder=${movers}`)
    const parent = page.querySelector<HTMLElement>('[data-testid="detail"] [data-testid="detail-parent"]')!
    expect(parent.textContent).toBe('Plan the move')
    expect(parent.getAttribute('aria-label')).toBe('Open the parent task “Plan the move”')
    await click(parent)
    expect(where.path).toContain(`reminder=${move}`)
    expect(page.querySelector('[data-testid="detail"] [data-testid="detail-parent"]')).toBeNull()
  })

  it('shows all, my own or one person\'s tasks, kept on the device; alone it offers no choice (issue #3)', async () => {
    const { server, home, privateList, robin, alex } = smallWorld()
    server.addReminder(home, 'For me', { due_date: today, assignees: [robin] })
    server.addReminder(home, 'For Alex', { due_date: today, assignees: [alex] })
    server.addReminder(home, 'For both', { due_date: addDays(today, -1), assignees: [robin, alex] })
    server.addReminder(home, 'For nobody', { due_date: today })
    server.addReminder(privateList, 'Private errand', { due_date: today })
    server.addReminder(home, 'Alex tomorrow', { due_date: tomorrow, assignees: [alex] })
    let page = await mount(server, '/today')
    const shown = () => [...page.querySelectorAll('[data-testid^="card-"] [data-reminder]')].map((r) => r.getAttribute('aria-label')).sort()
    const choice = (name: string) => [...page.querySelectorAll<HTMLElement>('[data-testid="today-who"] [role="radio"]')].find((b) => b.getAttribute('aria-label') === name)!
    expect([...page.querySelectorAll('[data-testid="today-who"] [role="radio"]')].map((b) => b.getAttribute('aria-label'))).toEqual(['All', 'Mine', 'Alex'])
    expect(shown()).toEqual(['For Alex', 'For both', 'For me', 'For nobody', 'Private errand'])
    // Mine: assigned to me, and everything of a space nobody else shares ("Privat" has no assignees).
    await click(choice('Mine'))
    expect(choice('Mine').getAttribute('aria-checked')).toBe('true')
    expect(shown()).toEqual(['For both', 'For me', 'Private errand'])
    await click(choice('Alex'))
    expect(shown()).toEqual(['For Alex', 'For both'])
    expect(page.querySelector('[data-testid="today-rail"]')?.textContent).toContain('Alex tomorrow')
    // The choice stays on this device.
    await unmount()
    page = await mount(server, '/today')
    expect(shown()).toEqual(['For Alex', 'For both'])
    await click(choice('All'))
    expect(shown()).toHaveLength(5)
    await unmount()

    const solo = new FakeServer()
    const sam = solo.addAccount('Sam')
    solo.session = sam
    page = await mount(solo, '/today')
    expect(page.querySelector('[data-testid="today-who"]')).toBeNull()
  })

  it('says so quietly once nothing is left, with what tomorrow brings', async () => {
    const { server, home } = smallWorld()
    server.addReminder(home, 'Done early', { due_date: today, completed_at: new Date().toISOString(), completed_by: 1 })
    server.addReminder(home, 'Tomorrow bins', { due_date: tomorrow })
    const page = await mount(server, '/today')
    const calm = page.querySelector('[data-testid="today-calm"]')!
    expect(calm.textContent).toContain('All done for today')
    expect(calm.textContent).toContain('Tomorrow bins')
    expect(row(page, 'Done early')).toBeDefined()
  })
})
