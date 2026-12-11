// The main ways through the web, against the fake server: tiles, quick entry, ticking off, the detail pane with
// repetition, sections and columns, dragging, completed ones, trash, search, keys, members, invitations, settings.
import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'

import { localDay } from '../lib/due'
import { colorOf } from '../lib/color'
import { addDays } from '../sync/repeat'
import { TILE_IDS } from '../sync/tiles'
import { FakeServer, smallWorld } from '../test/fakeServer'
import { blur, button, choose, click, drag, focus, mount, press, row, settle, submit, titles, type, unmount, where } from '../test/harness'

/** `#rrggbb` as the DOM gives a colour back. */
const hexToRgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`

afterEach(unmount)

const today = localDay()

function reminder(server: FakeServer, title: string) {
  return [...server.rows.values()].find((r) => r.kind === 'reminder' && r.data.title === title)
}

function world() {
  const w = smallWorld()
  const { server, home, privateList, robin, alex } = w
  server.addReminder(home, 'Overdue bins', { due_date: addDays(today, -1) })
  server.addReminder(home, 'Today at nine', { due_date: today, due_time: '09:00' })
  server.addReminder(home, 'Today without time', { due_date: today })
  server.addReminder(home, 'Next week', { due_date: addDays(today, 7), flagged: true })
  server.addReminder(home, 'Mine', { assignees: [robin] })
  server.addReminder(home, 'Alex only', { assignees: [alex] })
  server.addReminder(home, 'Done already', { completed_at: new Date().toISOString(), completed_by: robin })
  server.addReminder(privateList, 'Private thought')
  return w
}

type NoteView = { state: { tr: { insertText: (text: string, from?: number) => unknown }; doc: { textContent: string } }; dispatch: (tr: unknown) => void; dom: HTMLElement }

/** The note editor of the open detail, once its lazily loaded code is there. */
async function noteEditor(page: HTMLElement): Promise<NoteView> {
  const until = Date.now() + 5000
  while (Date.now() < until) {
    const el = page.querySelector('[data-testid="note-editor"] [data-testid="notes"]') as (HTMLElement & { nextasksEditor?: NoteView }) | null
    if (el?.nextasksEditor) return el.nextasksEditor
    await settle()
  }
  throw new Error('no note editor')
}

/** Types into the note and leaves it, which saves. */
async function writeNote(page: HTMLElement, text: string, at?: number): Promise<void> {
  const editor = await noteEditor(page)
  await act(async () => editor.dispatch(editor.state.tr.insertText(text, at)))
  await act(async () => void editor.dom.dispatchEvent(new FocusEvent('blur')))
  await settle()
}

describe('the tiles', () => {
  it('count open reminders by the rules of the data model', async () => {
    const { server } = world()
    const page = await mount(server, '/today')
    const count = (tile: string) => page.querySelector(`[data-testid="tile-count-${tile}"]`)?.textContent
    expect(count('today')).toBe('3')
    expect(count('scheduled')).toBe('4')
    expect(count('all')).toBe('7')
    expect(count('flagged')).toBe('1')
    expect(count('assigned')).toBe('1')
    expect(page.querySelector('[data-testid="tile-count-done"]')).toBeNull()
  })

  it('show Today in its cards: overdue, then the timeline, then some time today', async () => {
    const { server } = world()
    const page = await mount(server, '/today')
    expect(titles(page)).toEqual(['Overdue bins', 'Today at nine', 'Today without time'])
  })

  it('show Completed with the latest first', async () => {
    const { server, home } = world()
    server.addReminder(home, 'Done just now', { completed_at: new Date(Date.now() + 1000).toISOString() })
    const page = await mount(server, '/done')
    expect(titles(page)).toEqual(['Done just now', 'Done already'])
  })
})

describe('the own look (docs "Aussehen")', () => {
  it('shows a task with a tick box, the priority as a word and a bookmark, never "!!" or a flag', async () => {
    const { server, home } = world()
    server.addReminder(home, 'Urgent one', { priority: 3, flagged: true })
    const page = await mount(server, `/lists/${home}`)
    const urgent = row(page, 'Urgent one')!
    expect(urgent.querySelector('[role="checkbox"]')?.className).toContain('nt-box')
    expect(urgent.querySelector('[data-testid="priority"]')?.textContent).toBe('High')
    expect(urgent.textContent).not.toContain('!')
    expect(urgent.querySelector('svg.lucide-bookmark')).not.toBeNull()
    expect(page.querySelector('main svg.lucide-flag')).toBeNull()
  })

  it('shows a small note sign in the row, never the note or its Markdown', async () => {
    const { server, home } = world()
    server.addReminder(home, 'With a note', { notes: '**Spiegel** nicht vergessen' })
    const page = await mount(server, `/lists/${home}`)
    const noted = row(page, 'With a note')!
    expect(noted.querySelector('[data-testid="has-note"]')).not.toBeNull()
    expect(noted.textContent).not.toContain('Spiegel')
    expect(row(page, 'Mine')!.querySelector('[data-testid="has-note"]')).toBeNull()
  })

  it('shows the collections as rows without coloured grounds, and no number where there is nothing', async () => {
    const { server } = smallWorld()
    const page = await mount(server, '/today')
    const rows = [...page.querySelectorAll('[data-testid^="tile-"]:not([data-testid^="tile-count"])')]
    // The six collections and the web's own "Someday".
    expect(rows).toHaveLength(7)
    expect(rows.every((r) => !(r as HTMLElement).style.background)).toBe(true)
    expect(page.querySelector('[data-testid^="tile-count-"]')).toBeNull()
  })

  it('heads a list with its symbol on a tinted tile and the title in the colour of text, and offers "New task" in the sidebar', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    const head = page.querySelector('main header')!
    expect(head.querySelector('[data-mark-tile] svg[data-symbol]')).not.toBeNull()
    expect(head.querySelector('[data-plaque]')).toBeNull()
    expect((head.querySelector('h1') as HTMLElement).style.color).toBe('')
    expect(page.querySelector('aside [data-testid="new-reminder"]')?.textContent).toBe('New task')
    expect(page.textContent).not.toMatch(/reminder/i)
  })

  it('leads the head of a space in the sidebar with its symbol, small and in its colour, before the name', async () => {
    const { server, family } = world()
    const page = await mount(server, '/today')
    const head = page.querySelector(`aside [data-space="${family}"] button[aria-expanded]`)!
    const symbol = head.querySelector('svg[data-space-icon]')!
    expect(symbol.getAttribute('data-space-icon')).toBe('house')
    expect(symbol.getAttribute('class')).toContain('h-3.5 w-3.5')
    expect(symbol.getAttribute('stroke-width')).toBe('1.8')
    expect((symbol as SVGElement).style.color).toBe(hexToRgb(colorOf(server.data('space', family)!.color as string)))
    expect(head.firstElementChild).toBe(symbol)
    expect(head.textContent).toBe('Family')
  })
})

describe('making and ticking off', () => {
  it('reads the quick entry and makes the reminder in the list', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    const field = page.querySelector('[data-testid="quick-entry"]')
    await type(field, 'Call plumber tomorrow 9am #house !!')
    expect(page.querySelector('[data-testid="quick-chips"]')?.textContent).toContain('09:00')
    await submit(field)
    const made = reminder(server, 'Call plumber')!
    expect(made.data).toMatchObject({ list_id: home, due_date: addDays(today, 1), due_time: '09:00', tags: ['house'], priority: 2 })
    expect((field as HTMLInputElement).value).toBe('')
  })

  it('ticks off with the tick box and hides the done one', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await click(row(page, 'Mine')?.querySelector('[role="checkbox"]'))
    expect(reminder(server, 'Mine')!.data.completed_at).not.toBeNull()
    expect(row(page, 'Mine')).toBeUndefined()
  })

  it('shows and deletes completed ones of a list, and brings one back from the trash', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await click(button(page, 'More about the list'))
    await click(button(page, 'Show completed'))
    expect(row(page, 'Done already')).toBeDefined()
    await click(button(page, 'More about the list'))
    await click(button(page, 'Delete completed (one)'))
    expect(reminder(server, 'Done already')!.data.deleted_at).not.toBeNull()
    await click(page.querySelector('a[href="/trash"]'))
    expect(page.querySelector('[data-testid="trash-list"]')?.textContent).toContain('Done already')
    await click(button(page, 'Restore “Done already”'))
    expect(reminder(server, 'Done already')!.data.deleted_at).toBeNull()
  })
})

describe('the detail pane', () => {
  it('saves title on leaving the field, the mark and priority at once', async () => {
    const { server, home } = world()
    const id = reminder(server, 'Mine')!.id
    const page = await mount(server, `/lists/${home}?reminder=${id}`)
    const detail = page.querySelector('[data-testid="detail"]')!
    const title = detail.querySelector('input[aria-label="Title"]')
    await focus(title)
    await type(title, 'Mine, renamed')
    await blur(title)
    await click(button(detail, 'Mark'))
    await click(button(detail, 'High'))
    expect(server.data('reminder', id)).toMatchObject({ title: 'Mine, renamed', flagged: true, priority: 3 })
  })

  it('sets a repetition through the dialog in words', async () => {
    const { server, home } = world()
    const id = reminder(server, 'Next week')!.id
    const page = await mount(server, `/lists/${home}?reminder=${id}`)
    await click(page.querySelector('[data-testid="repeat-open"]'))
    await choose(page.querySelector('select[aria-label="Repeat"]'), 'WEEKLY')
    await type(page.querySelector('input[aria-label="Every"]'), '2')
    await settle()
    expect(page.querySelector('[data-testid="repeat-sentence"]')?.textContent).toMatch(/^Every 2 weeks on /)
    await click(button(page, 'Save'))
    expect(server.data('reminder', id)!.repeat).toMatch(/^FREQ=WEEKLY;INTERVAL=2;BYDAY=[A-Z]{2}$/)
  })

  it('adds subtasks and assigns people of the space', async () => {
    const { server, home, alex } = world()
    const id = reminder(server, 'Mine')!.id
    const page = await mount(server, `/lists/${home}?reminder=${id}`)
    const detail = page.querySelector('[data-testid="detail"]')!
    const field = detail.querySelector('input[aria-label="+ Subtask"]')
    await type(field, 'First step')
    await submit(field)
    expect(reminder(server, 'First step')!.data.parent_id).toBe(id)
    await click([...detail.querySelectorAll('button[aria-pressed]')].find((b) => b.textContent?.includes('Alex')))
    expect(server.data('reminder', id)!.assignees).toContain(alex)
  })

  it('gives every row its own icon, none a plus that reads like an add button', async () => {
    const { server, home } = world()
    const id = reminder(server, 'Mine')!.id
    const page = await mount(server, `/lists/${home}?reminder=${id}`)
    const icons = [...page.querySelectorAll('[data-testid="detail"] svg[data-field-icon]')].map((svg) => svg.getAttribute('class')?.match(/lucide-[a-z0-9-]+/)?.[0])
    expect(icons.length).toBeGreaterThanOrEqual(8)
    expect(icons).not.toContain('lucide-plus')
    expect(new Set(icons).size).toBe(icons.length)
  })

  it('removes a location set in the app, but cannot set one', async () => {
    const { server, home } = world()
    const id = server.addReminder(home, 'At the shop', { location: { name: 'Corner shop', lat: 1, lon: 2, radius_m: 100, on: 'arrive' } })
    const page = await mount(server, `/lists/${home}?reminder=${id}`)
    expect(page.querySelector('[data-testid="detail"]')?.textContent).toContain('When arriving: Corner shop')
    await click(button(page, 'Remove'))
    expect(server.data('reminder', id)!.location).toBeNull()
  })
})

describe('the detail as a card over the blurred page', () => {
  const openRow = async (page: HTMLElement, title: string) => click(row(page, title)?.querySelector('button:not([role="checkbox"])'))

  it('opens as a modal dialog with the focus inside, and Escape gives the focus back to the row', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await openRow(page, 'Mine')
    const detail = page.querySelector('[data-testid="detail"]')!
    expect(detail.getAttribute('role')).toBe('dialog')
    expect(detail.getAttribute('aria-modal')).toBe('true')
    expect(detail.closest('[data-testid="detail-veil"]')).not.toBeNull()
    expect(detail.contains(document.activeElement)).toBe(true)
    expect(document.body.style.overflow).toBe('hidden')
    await press(document.activeElement, 'Escape')
    expect(page.querySelector('[data-testid="detail"]')).toBeNull()
    expect(where.path).toBe(`/lists/${home}`)
    expect(document.activeElement).toBe(row(page, 'Mine'))
    expect(document.body.style.overflow).toBe('')
  })

  it('closes by a click on the ground around it, not by one inside', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await openRow(page, 'Mine')
    const detail = page.querySelector('[data-testid="detail"]')!
    await act(async () => detail.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(page.querySelector('[data-testid="detail"]')).not.toBeNull()
    const veil = page.querySelector('[data-testid="detail-veil"]')!
    await act(async () => veil.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    await settle()
    expect(page.querySelector('[data-testid="detail"]')).toBeNull()
  })

  it('keeps Tab inside the card and leafs through the tasks with the arrows and j and k', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    const order = titles(page)
    await openRow(page, order[1])
    const detail = () => page.querySelector<HTMLElement>('[data-testid="detail"]')!
    const fields = [...detail().querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]')].filter((el) => el.tabIndex >= 0 && el.getAttribute('type') !== 'file')
    await focus(fields.at(-1))
    await press(fields.at(-1), 'Tab')
    expect(document.activeElement).toBe(fields[0])
    await press(detail(), 'ArrowDown')
    expect(detail().querySelector<HTMLInputElement>('input[aria-label="Title"]')?.value).toBe(order[2])
    await press(detail(), 'k')
    await press(detail(), 'k')
    expect(detail().querySelector<HTMLInputElement>('input[aria-label="Title"]')?.value).toBe(order[0])
  })
})

describe('the detail as a column on the right', () => {
  it('is switched on and off by the small button of a row, and shows another task on its button', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    const toggle = (title: string) => row(page, title)!.querySelector<HTMLButtonElement>('[data-testid="pane-toggle"]')!
    await click(toggle('Mine'))
    const pane = () => page.querySelector('[data-testid="detail-pane"]')
    expect(pane()?.querySelector<HTMLInputElement>('input[aria-label="Title"]')?.value).toBe('Mine')
    expect(toggle('Mine').getAttribute('aria-pressed')).toBe('true')
    expect(toggle('Mine').title).toBe('Show or hide the details in the side column')
    expect(page.querySelector('[data-testid="detail"]')).toBeNull()
    await click(toggle('Alex only'))
    expect(pane()?.querySelector<HTMLInputElement>('input[aria-label="Title"]')?.value).toBe('Alex only')
    expect(toggle('Mine').getAttribute('aria-pressed')).toBe('false')
    await click(toggle('Alex only'))
    expect(pane()).toBeNull()
  })

  it('opens the task of a program link (?task=) in the card, or in the column while the column is shown', async () => {
    const { server, home } = world()
    const id = reminder(server, 'Mine')!.id
    const card = await mount(server, `/lists/${home}?task=${id}`)
    expect(card.querySelector<HTMLInputElement>('[data-testid="detail"] input[aria-label="Title"]')?.value).toBe('Mine')
    const other = reminder(server, 'Alex only')!.id
    const column = await mount(server, `/lists/${home}?pane=${id}&task=${other}`)
    expect(column.querySelector<HTMLInputElement>('[data-testid="detail-pane"] input[aria-label="Title"]')?.value).toBe('Alex only')
    expect(column.querySelector('[data-testid="detail"]')).toBeNull()
  })

  it('takes a clicked task while it is shown, so does Enter on a row; without it a click opens the card', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await click(row(page, 'Mine')!.querySelector('[data-testid="pane-toggle"]'))
    await click(row(page, 'Alex only')?.querySelector('button:not([role="checkbox"])'))
    expect(page.querySelector('[data-testid="detail"]')).toBeNull()
    expect(page.querySelector('[data-testid="detail-pane"] input[aria-label="Title"]')).toHaveProperty('value', 'Alex only')
    await focus(row(page, 'Mine'))
    await press(row(page, 'Mine'), 'Enter')
    expect(page.querySelector('[data-testid="detail-pane"] input[aria-label="Title"]')).toHaveProperty('value', 'Mine')
    expect(page.querySelector('[data-testid="detail"]')).toBeNull()
    await click(row(page, 'Mine')!.querySelector('[data-testid="pane-toggle"]'))
    await click(row(page, 'Alex only')?.querySelector('button:not([role="checkbox"])'))
    expect(page.querySelector('[data-testid="detail"] input[aria-label="Title"]')).toHaveProperty('value', 'Alex only')
  })

  it('splits a wide card in two: title, notes and subtasks on the left, the fields on the right', async () => {
    const { server, home } = world()
    const id = reminder(server, 'Mine')!.id
    const page = await mount(server, `/lists/${home}?reminder=${id}`)
    const columns = page.querySelector('[data-testid="detail"] [data-testid="detail-columns"]')!
    expect(columns.className).toMatch(/@min-\[860px\]:grid-cols-\[minmax\(0,1fr\)_300px\]/)
    const [main, fields] = [...columns.children]
    expect(main.getAttribute('data-part')).toBe('main')
    expect(fields.getAttribute('data-part')).toBe('fields')
    expect(main.querySelector('input[aria-label="Title"]')).not.toBeNull()
    expect(main.querySelector('[data-testid="note-editor"]')).not.toBeNull()
    expect(main.querySelector('[data-testid="subtasks"]')).not.toBeNull()
    expect(fields.querySelector('input[aria-label="Date"]')).not.toBeNull()
    expect(fields.querySelector('[role="radiogroup"]')).not.toBeNull()
    await noteEditor(page)
    expect(page.querySelector('[data-testid="note-editor"] .nt-note-root')?.getAttribute('style')).toContain('Add a note …')
    expect(page.querySelector('[data-testid="note-editor"] .nt-note-root')?.getAttribute('data-empty')).toBe('true')
  })
})

describe('"+ New task" opens an empty task in the detail', () => {
  const newTasks = (server: FakeServer, before: number) => [...server.rows.values()].filter((r) => r.kind === 'reminder').length - before
  const count = (server: FakeServer) => [...server.rows.values()].filter((r) => r.kind === 'reminder').length

  it('with the focus in its title, and closing it without a title makes nothing', async () => {
    const { server, home } = world()
    const before = count(server)
    const page = await mount(server, `/lists/${home}`)
    await click(page.querySelector('[data-testid="new-reminder"]'))
    const detail = page.querySelector('[data-testid="detail"]')!
    expect(detail.getAttribute('data-draft')).toBe('true')
    expect(document.activeElement).toBe(detail.querySelector('input[aria-label="Title"]'))
    await writeNote(page, 'only a note')
    await click(button(detail, 'Close'))
    expect(page.querySelector('[data-testid="detail"]')).toBeNull()
    expect(newTasks(server, before)).toBe(0)
  })

  it('makes exactly one task with title and note in the list of the page, N does the same', async () => {
    const { server, home } = world()
    const before = count(server)
    const page = await mount(server, `/lists/${home}`)
    await press(document.body, 'n')
    const detail = () => page.querySelector('[data-testid="detail"]')!
    const title = detail().querySelector('input[aria-label="Title"]')!
    await type(title, 'Buy paint')
    await blur(title)
    await writeNote(page, 'White, two litres')
    await click(button(detail(), 'Close'))
    expect(newTasks(server, before)).toBe(1)
    expect(reminder(server, 'Buy paint')!.data).toMatchObject({ list_id: home, notes: 'White, two litres' })
  })

  it('starts marked in "Marked" and keeps a typed title when closed without leaving the field', async () => {
    const { server, privateList } = world()
    const before = count(server)
    const page = await mount(server, '/flagged')
    await click(page.querySelector('[data-testid="new-reminder"]'))
    await type(page.querySelector('[data-testid="detail"] input[aria-label="Title"]'), 'Keep me')
    await click(button(page.querySelector('[data-testid="detail"]')!, 'Close'))
    expect(newTasks(server, before)).toBe(1)
    expect(reminder(server, 'Keep me')!.data).toMatchObject({ list_id: privateList, flagged: true })
  })
})

describe('the note as Markdown', () => {
  it('shows bold and a checklist without their marks, and saves Markdown', async () => {
    const { server, home } = world()
    const id = server.addReminder(home, 'Shopping', { notes: 'Das ist **fett**\n\n- [ ] Milch\n- [x] Brot' })
    const page = await mount(server, `/lists/${home}?reminder=${id}`)
    const editor = await noteEditor(page)
    expect(editor.dom.querySelector('strong')?.textContent).toBe('fett')
    expect(editor.dom.querySelector('li[data-item-type="task"][data-checked="false"]')?.textContent).toBe('Milch')
    expect(editor.dom.querySelector('li[data-item-type="task"][data-checked="true"]')?.textContent).toBe('Brot')
    expect(editor.dom.textContent).not.toContain('**')
    await writeNote(page, ' und mehr', 1 + 'Das ist fett'.length)
    expect(server.data('reminder', id)!.notes).toMatch(/^Das ist \*\*fett und mehr\*\*\n\n[-*] \[ \] Milch\n[-*] \[x\] Brot\n?$/)
  })

  it('makes a checklist from "[] " typed at the start of a line', async () => {
    const { server, home } = world()
    const id = reminder(server, 'Mine')!.id
    const page = await mount(server, `/lists/${home}?reminder=${id}`)
    const editor = (await noteEditor(page)) as NoteView & { someProp: (name: string, f: (handler: (...args: unknown[]) => boolean) => boolean) => boolean }
    await act(async () => editor.dispatch(editor.state.tr.insertText('[]', 1)))
    await act(async () => void editor.someProp('handleTextInput', (handler) => handler(editor, 3, 3, ' ')))
    await act(async () => editor.dispatch(editor.state.tr.insertText('Milch')))
    expect(editor.dom.querySelector('li[data-item-type="task"][data-checked="false"]')?.textContent).toBe('Milch')
    await act(async () => void editor.dom.dispatchEvent(new FocusEvent('blur')))
    await settle()
    expect(String(server.data('reminder', id)!.notes).trim()).toMatch(/^[-*] \[ \] Milch$/)
  })

  it('uploads a picked picture as an attachment of the task and puts the link to it in the note', async () => {
    const { server, home } = world()
    const id = reminder(server, 'Mine')!.id
    const page = await mount(server, `/lists/${home}?reminder=${id}`)
    await noteEditor(page)
    const input = page.querySelector<HTMLInputElement>('[data-testid="note-picture"]')!
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'meter.png', { type: 'image/png' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
    await settle()
    const editor = await noteEditor(page)
    await act(async () => void editor.dom.dispatchEvent(new FocusEvent('blur')))
    await settle()
    const attachment = [...server.rows.values()].find((r) => r.kind === 'attachment' && r.data.reminder_id === id)!
    expect(attachment.data.name).toBe('meter.png')
    expect(server.data('reminder', id)!.notes).toContain(`![meter](attachment:${attachment.id})`)
    expect(page.querySelector('[data-testid="attachments"]')?.textContent ?? '').not.toContain('meter.png')
  })

  it('asks before an attachment goes, in red that it is for good, and only removes it on "Remove"', async () => {
    const { server, home, robin } = world()
    const id = reminder(server, 'Mine')!.id
    const file = server.addAttachment(id, 'receipt.txt', robin)
    const page = await mount(server, `/lists/${home}?reminder=${id}`)
    await click(page.querySelector('button[aria-label="Remove receipt.txt"]'))
    const question = document.querySelector('[data-testid="confirm-dialog"]') as HTMLElement
    expect(question.closest('[role="dialog"]')?.getAttribute('aria-label')).toBe('Remove “receipt.txt”?')
    expect(question.textContent).toContain('This cannot be undone.')
    await click(button(question, 'Cancel'))
    await settle()
    expect(server.rows.has(`attachment:${file}`)).toBe(true)
    expect(page.querySelector('[data-testid="attachments"]')?.textContent).toContain('receipt.txt')
    await click(page.querySelector('button[aria-label="Remove receipt.txt"]'))
    await click(document.querySelector('[data-testid="confirm-go"]'))
    await settle()
    expect(server.rows.has(`attachment:${file}`)).toBe(false)
    expect(page.querySelector('[data-testid="attachments"]')).toBeNull()
  })

  it('opens a picture of the note over the whole page, covering the app, with a bar of its own', async () => {
    const { server, home } = world()
    const id = reminder(server, 'Mine')!.id
    const page = await mount(server, `/lists/${home}?reminder=${id}`)
    await noteEditor(page)
    const made = URL.createObjectURL
    URL.createObjectURL = () => 'blob:meter'
    try {
      const input = page.querySelector<HTMLInputElement>('[data-testid="note-picture"]')!
      const file = new File([new Uint8Array([137, 80, 78, 71])], 'meter.png', { type: 'image/png' })
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
      await settle()
      const picture = (await noteEditor(page)).dom.querySelector<HTMLImageElement>('img[data-attachment]')!
      expect(picture.getAttribute('src')).toBe('blob:meter')
      await click(picture)
      const viewer = document.querySelector('[data-testid="picture-viewer"]')!
      expect(viewer.getAttribute('role')).toBe('dialog')
      expect(viewer.getAttribute('aria-label')).toBe('meter')
      // Over the page, not inside the editor; covering, nothing half-transparent.
      expect(viewer.parentElement).toBe(document.body)
      expect(viewer.classList.contains('nt-viewer')).toBe(true)
      expect(viewer.className).not.toMatch(/\/\d+|bg-black|bg-scrim/)
      const bar = viewer.querySelector('[data-testid="viewer-bar"]')!
      expect(bar.classList.contains('nt-viewer-bar')).toBe(true)
      expect(bar.textContent).toBe('meter')
      expect(viewer.querySelector('img')?.getAttribute('src')).toBe('blob:meter')
      expect(document.activeElement).toBe(bar.querySelector('button'))
      await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
      expect(document.querySelector('[data-testid="picture-viewer"]')).toBeNull()
      await click(picture)
      await click(document.querySelector('[data-testid="viewer-bar"] button'))
      expect(document.querySelector('[data-testid="picture-viewer"]')).toBeNull()
    } finally {
      URL.createObjectURL = made
    }
  })

  it('never loads a picture from another address, it shows as a link', async () => {
    const { server, home } = world()
    const id = server.addReminder(home, 'Logo', { notes: 'Look: ![Logo](https://tracker.example.com/pixel.png)' })
    const asked: string[] = []
    const page = await mount(server, `/lists/${home}?reminder=${id}`)
    const realFetch = globalThis.fetch
    globalThis.fetch = ((url: string, init?: RequestInit) => (asked.push(String(url)), realFetch(url, init))) as typeof fetch
    const editor = await noteEditor(page)
    expect(editor.dom.querySelector('img:not(.ProseMirror-separator)')).toBeNull()
    const link = editor.dom.querySelector<HTMLAnchorElement>('a[data-foreign-picture]')!
    expect(link.href).toBe('https://tracker.example.com/pixel.png')
    expect(asked.some((url) => url.includes('tracker.example.com'))).toBe(false)
    globalThis.fetch = realFetch
  })

  it('refuses pictures in a task that has no title yet, with a word why', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await click(page.querySelector('[data-testid="new-reminder"]'))
    await noteEditor(page)
    await click(page.querySelector('[data-testid="note-editor"] [data-tool="picture"]'))
    expect(page.querySelector('[data-testid="note-editor"] [role="status"]')?.textContent).toContain('once the task has a title')
  })
})

describe('the context menu', () => {
  const rightClick = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 })))
  const menu = () => document.querySelector('[data-testid="context-menu"]')
  const entry = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="context-menu"] [role^="menuitem"]')].find((b) => b.dataset.entry === label)

  it('opens on a right click at a task, marks it, and gives the focus back to the row', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    const target = row(page, 'Mine')!
    await focus(target)
    await rightClick(target)
    expect(menu()?.querySelector('[role="menu"]')).not.toBeNull()
    expect(document.activeElement?.getAttribute('data-entry')).toBe('Open')
    await click(entry('Mark'))
    expect(server.data('reminder', reminder(server, 'Mine')!.id)!.flagged).toBe(true)
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(target)
  })

  it('is never wider than the window, a long label is cut (also in a submenu)', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await rightClick(row(page, 'Mine')!)
    await click(entry('Priority'))
    const cards = [...document.querySelectorAll<HTMLElement>('[data-testid="context-menu"] [role="menu"]')]
    expect(cards).toHaveLength(2)
    for (const card of cards) {
      expect(card.style.maxWidth).toBe('calc(100vw - 16px)')
      const labels = [...card.querySelectorAll('[role^="menuitem"] > span.flex-1')]
      expect(labels.length).toBeGreaterThan(1)
      for (const label of labels) expect(label.classList.contains('truncate')).toBe(true)
    }
  })

  it('works with the keys: Shift+F10 opens, arrows move, right opens a submenu, left and Escape go back', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    const target = row(page, 'Mine')!
    await focus(target)
    await press(target, 'F10')
    expect(menu()).toBeNull()
    await act(async () => void target.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true })))
    await settle()
    expect(menu()).not.toBeNull()
    for (let i = 0; i < 10 && document.activeElement?.getAttribute('data-entry') !== 'Priority'; i++) await press(document.activeElement, 'ArrowDown')
    expect(document.activeElement?.getAttribute('data-entry')).toBe('Priority')
    await press(document.activeElement, 'ArrowRight')
    expect(document.querySelectorAll('[data-testid="context-menu"] [role="menu"]')).toHaveLength(2)
    expect(document.activeElement?.getAttribute('data-entry')).toBe('None')
    await press(document.activeElement, 'ArrowLeft')
    expect(document.querySelectorAll('[data-testid="context-menu"] [role="menu"]')).toHaveLength(1)
    await press(document.activeElement, 'ArrowRight')
    await click(entry('High'))
    expect(server.data('reminder', reminder(server, 'Mine')!.id)!.priority).toBe(3)
    await focus(target)
    await rightClick(target)
    await press(document.activeElement, 'Escape')
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(target)
  })

  it('opens at a list in the sidebar and shows completed ones from there', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await rightClick(page.querySelector(`aside a[href="/lists/${home}"]`)!)
    expect(entry('Show completed')?.getAttribute('aria-checked')).toBe('false')
    await click(entry('Show completed'))
    expect(row(page, 'Done already')).toBeDefined()
  })

  it('shows a member no manager entries, and leaves the browser menu in a text field', async () => {
    const { server, family, home, alex } = world()
    server.session = alex
    const page = await mount(server, `/lists/${home}`)
    await rightClick(page.querySelector(`aside [data-space="${family}"] > div`)!)
    expect(entry('Leave …')).toBeDefined()
    expect(entry('Share …')).toBeUndefined()
    expect(entry('Move to trash')).toBeUndefined()
    await press(document.activeElement, 'Escape')
    const field = page.querySelector('[data-testid="quick-entry"]')!
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    await act(async () => void field.dispatchEvent(event))
    expect(event.defaultPrevented).toBe(false)
    expect(menu()).toBeNull()
  })
})

describe('deleting as in nexnotes', () => {
  const rightClick = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 })))
  const entry = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="context-menu"] [role^="menuitem"]')].find((b) => b.dataset.entry === label)

  it('puts a task into the trash at once and brings it back with "Undo" in the notice', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await rightClick(row(page, 'Mine')!)
    await click(entry('Move to trash'))
    expect(reminder(server, 'Mine')!.data.deleted_at).not.toBeNull()
    const notice = document.querySelector('[data-testid="notice"]')!
    expect(notice.textContent).toContain('“Mine” is in the trash.')
    expect(notice.querySelector('button[aria-label]')).toBeNull()
    await click(notice.querySelector('[data-testid="notice-undo"]'))
    expect(reminder(server, 'Mine')!.data.deleted_at).toBeNull()
    expect(document.querySelector('[data-testid="notice"]')).toBeNull()
  })

  it('asks before a list goes to the trash, and says where it goes', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await rightClick(page.querySelector(`aside a[href="/lists/${home}"]`)!)
    await click(entry('Move to trash'))
    const question = document.querySelector('[data-testid="confirm-dialog"]')!
    expect(question.textContent).toContain('trash')
    expect(question.textContent).not.toContain('This cannot be undone.')
    expect(server.data('list', home)!.deleted_at).toBeFalsy()
    await click(button(question as HTMLElement, 'Cancel'))
    expect(server.data('list', home)!.deleted_at).toBeFalsy()
    await rightClick(page.querySelector(`aside a[href="/lists/${home}"]`)!)
    await click(entry('Move to trash'))
    await click(document.querySelector('[data-testid="confirm-go"]'))
    expect(server.data('list', home)!.deleted_at).toBeTruthy()
    expect(where.path).toBe('/today')
  })

  it('says so for an address nextasks does not know, instead of showing another page', async () => {
    const { server } = world()
    const page = await mount(server, '/nowhere')
    expect(page.querySelector('[data-testid="not-found"]')?.textContent).toContain('There is no such page in nextasks.')
  })
})

describe('hiding a space (space_pref)', () => {
  const rightClick = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 })))
  const entry = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="context-menu"] [role^="menuitem"]')].find((b) => b.dataset.entry === label)
  const count = (page: HTMLElement, tile: string) => page.querySelector(`[data-testid="tile-count-${tile}"]`)?.textContent ?? null
  const hiddenHead = (page: HTMLElement) => page.querySelector('[data-testid="hidden-spaces"] button[aria-expanded]')

  it('hides a space from the head’s context menu: out of the sidebar and the collections, folded at the bottom', async () => {
    const { server, family, home, robin } = world()
    const page = await mount(server, `/lists/${home}`)
    expect(count(page, 'today')).toBe('3')
    await rightClick(page.querySelector(`aside [data-space="${family}"] > div`)!)
    await click(entry('Hide space'))
    await settle()
    expect(server.rows.get(`space_pref:${robin}:${family}`)?.data.hidden).toBe(true)
    expect(page.querySelector(`aside [data-space="${family}"]`)).toBeNull()
    expect(where.path).toBe('/today')
    expect(count(page, 'today')).toBeNull()
    expect(count(page, 'all')).toBe('1')
    expect(hiddenHead(page)?.textContent).toContain('Hidden spaces (1)')
    expect(hiddenHead(page)?.getAttribute('aria-expanded')).toBe('false')
  })

  it('shows it again from the folded list at the bottom', async () => {
    const { server, family, robin } = world()
    server.addPref('space_pref', family, robin, { hidden: true })
    const page = await mount(server, '/today')
    expect(page.querySelector(`aside [data-space="${family}"]`)).toBeNull()
    await click(hiddenHead(page))
    await click(page.querySelector('[data-testid="show-space-Family"]'))
    await settle()
    expect(page.querySelector(`aside [data-space="${family}"]`)).not.toBeNull()
    expect(page.querySelector('[data-testid="hidden-spaces"]')).toBeNull()
    expect(count(page, 'today')).toBe('3')
    expect(server.rows.get(`space_pref:${robin}:${family}`)?.data.hidden).toBe(false)
  })

  it('never puts a quick entry into a hidden "Private": it goes into the first list shown', async () => {
    const { server, robin, home, privateList } = world()
    const privateSpace = server.data('list', privateList)!.space_id as string
    server.addPref('space_pref', privateSpace, robin, { hidden: true })
    const page = await mount(server, '/all')
    expect(page.querySelector('[data-testid="quick-entry"]')?.getAttribute('placeholder')).toBe('New task in “Home”')
    await type(page.querySelector('[data-testid="quick-entry"]'), 'Call the plumber')
    await submit(page.querySelector('[data-testid="quick-entry"]')!.closest('form'))
    await settle()
    expect(reminder(server, 'Call the plumber')?.data.list_id).toBe(home)
  })

  it('is switched in the settings (Appearance), one switch per space', async () => {
    const { server, family, robin } = world()
    const page = await mount(server, '/settings/appearance')
    const label = [...page.querySelectorAll('[data-card="spaces"] label')].find((entry) => entry.textContent === 'Family') as HTMLLabelElement
    const toggle = document.getElementById(label.htmlFor) as HTMLInputElement
    expect(toggle.checked).toBe(true)
    await click(toggle)
    await settle()
    expect(server.rows.get(`space_pref:${robin}:${family}`)?.data.hidden).toBe(true)
    expect(page.querySelector(`aside [data-space="${family}"]`)).toBeNull()
  })
})

describe('lists, sections and columns', () => {
  it('offers the entries of the list and space menus as menu items to a screen reader', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    // A group ("Sort by") counts by its entries: a labelled group of radio items inside a menu.
    const entries = () =>
      [...page.querySelectorAll('[role="menu"] > :not([role="separator"])')]
        .flatMap((item) => (item.getAttribute('role') === 'group' ? [...item.querySelectorAll('button')] : [item]))
        .map((item) => item.getAttribute('role'))
    await click(button(page, 'More about the list'))
    expect(entries().length).toBeGreaterThan(3)
    expect(entries().every((role) => role === 'menuitem' || role === 'menuitemcheckbox' || role === 'menuitemradio')).toBe(true)
    // View (list, sections, week) and sort by (four).
    expect(entries().filter((role) => role === 'menuitemradio')).toHaveLength(7)
    await click(button(page, 'More about the list'))
    await click([...page.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => b.getAttribute('aria-label')?.startsWith('More about “')))
    expect(entries().length).toBeGreaterThan(1)
    expect(entries().every((role) => role === 'menuitem')).toBe(true)
  })

  it('makes a section, turns the list into columns, and drags a reminder into a column', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await click(button(page, 'More about the list'))
    await click(button(page, 'New section'))
    const name = page.querySelector('input[aria-label="Name of the section"]')
    await type(name, 'Later')
    await submit(name)
    const section = [...server.rows.values()].find((r) => r.kind === 'section' && r.data.name === 'Later')!
    await click(button(page, 'Sections'))
    expect(server.data('list', home)!.view).toBe('columns')
    const column = page.querySelector('section[aria-label="Later"] [role="list"]')!
    await drag(row(page, 'Mine')!, column)
    expect(reminder(server, 'Mine')!.data.section_id).toBe(section.id)
  })

  it('sorts by dragging: after another reminder, and onto one as its subtask', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await drag(row(page, 'Overdue bins')!, row(page, 'Alex only')!, 'after')
    expect(titles(page).slice(-2)).toEqual(['Alex only', 'Overdue bins'])
    await drag(row(page, 'Mine')!, row(page, 'Next week')!, 'into')
    expect(reminder(server, 'Mine')!.data.parent_id).toBe(reminder(server, 'Next week')!.id)
  })

  it('moves a reminder to another list by dropping it on the list in the sidebar', async () => {
    const { server, home, privateList } = world()
    const page = await mount(server, `/lists/${home}`)
    const target = page.querySelector(`a[href="/lists/${privateList}"]`)!.closest('li')!
    await drag(row(page, 'Mine')!, target)
    expect(reminder(server, 'Mine')!.data.list_id).toBe(privateList)
  })

  it('makes a list in a space and switches on notifications for changes', async () => {
    const { server, family } = world()
    const page = await mount(server, '/today')
    await click(button(page, 'New list'))
    await type(page.querySelector('input[maxlength="80"]'), 'Garden')
    await choose(page.querySelector('[role="dialog"] select'), family)
    await click(button(page, 'Create list'))
    const list = [...server.rows.values()].find((r) => r.kind === 'list' && r.data.name === 'Garden')!
    expect(list.data.space_id).toBe(family)
    expect(where.path).toBe(`/lists/${list.id}`)
    await click(button(page, 'More about the list'))
    await click(button(page, 'Notify me of changes'))
    expect(server.rows.get(`list_pref:1:${list.id}`)?.data.notify_changes).toBe(true)
  })
})

describe('search and keys', () => {
  it('finds by tag and by notes, done ones on request', async () => {
    const { server, home } = world()
    server.addReminder(home, 'Paint the fence', { tags: ['garden'], notes: 'white paint' })
    const page = await mount(server, '/search')
    await type(page.querySelector('[data-testid="search-field"]'), '#garden')
    await settle()
    expect(titles(page)).toEqual(['Paint the fence'])
    await type(page.querySelector('[data-testid="search-field"]'), 'already')
    await settle()
    expect(titles(page)).toEqual([])
    await click(page.querySelector('input[type="checkbox"]'))
    expect(titles(page)).toEqual(['Done already'])
  })

  it('empties the search with its X or Escape as in every nex app, the focus staying in the field (ui 1.5.0)', async () => {
    const { server, home } = world()
    server.addReminder(home, 'Paint the fence', { tags: ['garden'] })
    const page = await mount(server, '/search')
    const field = page.querySelector('[data-testid="search-field"]') as HTMLInputElement
    expect(document.activeElement).toBe(field)
    expect(page.querySelector('[data-part="search-clear"]')).toBeNull()
    await type(field, 'fence')
    expect(titles(page)).toEqual(['Paint the fence'])
    const clear = page.querySelector('[data-part="search-clear"]') as HTMLButtonElement
    expect(clear.getAttribute('aria-label')).toBe('Clear search')
    await click(clear)
    expect(field.value).toBe('')
    expect(document.activeElement).toBe(field)
    expect(titles(page)).toEqual([])
    await type(field, 'fence')
    await press(field, 'Escape')
    expect(field.value).toBe('')
    expect(where.path).toBe('/search')
  })

  it('Shift+N goes to the quick entry, X ticks off the row in focus, / opens the search', async () => {
    const { server, home } = world()
    const page = await mount(server, `/lists/${home}`)
    await act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'N', shiftKey: true, bubbles: true, cancelable: true })))
    expect(document.activeElement?.getAttribute('data-testid')).toBe('quick-entry')
    const target = row(page, 'Mine')!
    await focus(target)
    await press(target, 'x')
    expect(reminder(server, 'Mine')!.data.completed_at).not.toBeNull()
    await press(document.body, '/')
    expect(where.path).toBe('/search')
  })
})

describe('spaces and people', () => {
  it('shares a space from the row of pictures, with no link and no mail to invite (teilen 0.1.0)', async () => {
    const { server, family, alex } = world()
    const sam = server.addAccount('Sam')
    const page = await mount(server, '/today')
    await click(page.querySelector(`[data-space="${family}"] button[aria-label="More about “Family”"]`))
    await click(button(page, 'Share …'))
    await settle()
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog.getAttribute('aria-label') ?? dialog.textContent).toContain('Family')
    expect(dialog.textContent).not.toContain('Invitation link')
    expect(dialog.textContent).not.toContain('Invite by mail')
    await click([...dialog.querySelectorAll('button')].find((b) => b.textContent?.includes('Sam')) ?? null)
    await settle()
    expect(server.member(family, sam)?.data.role).toBe('member')
    expect(server.member(family, alex)?.data.role).toBe('member')
    expect(server.requests.filter((r) => r.path.includes('/invites'))).toEqual([])
  })

  it('offers a member no "Share …" but "Leave …" (the module\'s words), after a question', async () => {
    const { server, family, alex } = world()
    server.session = alex
    const page = await mount(server, '/today')
    await click(page.querySelector(`[data-space="${family}"] button[aria-label="More about “Family”"]`))
    expect(page.querySelector('[data-testid="share-space"]')).toBeNull()
    await click(page.querySelector('[data-testid="leave-space"]'))
    const question = document.querySelector('[data-testid="confirm-dialog"]') as HTMLElement
    expect(question.closest('[role="dialog"]')?.getAttribute('aria-label')).toBe('Leave “Family”?')
    expect(question.textContent).toContain('when somebody shares it with you again')
    await click(document.querySelector('[data-testid="confirm-go"]'))
    await settle()
    expect(server.member(family, alex)).toBeFalsy()
    expect(server.requests.some((r) => r.method === 'DELETE' && r.path === `/api/app/1/sharing/space/${family}/people/${alex}`)).toBe(true)
    expect(where.path).toBe('/today')
  })

  it('shows the manager\'s own row in "Share …" only to read, and why the last manager stays (teilen 0.1.1)', async () => {
    const { server, family } = world()
    const page = await mount(server, '/today')
    await click(page.querySelector(`[data-space="${family}"] button[aria-label="More about “Family”"]`))
    await click(button(page, 'Share …'))
    await settle()
    const mine = document.querySelector('[data-testid="share-me"]') as HTMLElement
    expect(mine.textContent).toContain('Robin')
    expect(mine.textContent).toContain('You')
    expect(mine.querySelector('select')).toBeNull()
    expect(document.querySelector('[data-testid="share-leave"]')).toBeNull()
    expect(mine.textContent).toContain('Give somebody else “Manage” first')
  })

  it('leaves a space from its own row in "Share …" once somebody else manages it, then "Today"', async () => {
    const { server, family, robin, alex } = world()
    server.member(family, alex)!.data.role = 'manager'
    const page = await mount(server, '/today')
    await click(page.querySelector(`[data-space="${family}"] button[aria-label="More about “Family”"]`))
    await click(button(page, 'Share …'))
    await settle()
    await click(document.querySelector('[data-testid="share-leave"]'))
    const ask = document.querySelector('[data-testid="share-leave-ask"]') as HTMLElement
    expect(ask.textContent).toContain('Leave “Family”?')
    await click([...ask.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Leave') ?? null)
    await settle()
    expect(server.member(family, robin)).toBeFalsy()
    expect(server.requests.some((r) => r.method === 'DELETE' && r.path === `/api/sharing/space/${family}/people/${robin}`)).toBe(true)
    expect(where.path).toBe('/today')
  })

  it('takes an invitation without an account: name, password, and in the space', async () => {
    const { server, family, robin } = world()
    server.session = robin
    const made = await server.handle('POST', `/api/app/1/spaces/${family}/invites`, {}, robin)
    const secret = String((made.body as { link: string }).link.split('/invite/')[1])
    server.session = null
    const page = await mount(server, `/invite/${secret}`)
    expect(page.textContent).toContain('Robin invites you to the space “Family”.')
    // The fields of the shared account module: display name, the username following it, the address, the password
    // twice (konten SCREENS.invite).
    await type(page.querySelector('input[autocomplete="name"]'), 'Kim')
    expect((page.querySelector('input[autocomplete="username"]') as HTMLInputElement).value).toBe('kim')
    const passwords = page.querySelectorAll('input[autocomplete="new-password"]')
    expect(passwords).toHaveLength(2)
    await type(passwords[0], 'A-long-enough-password')
    await type(passwords[1], 'A-long-enough-password')
    await submit(passwords[0])
    const kim = [...server.accounts.values()].find((a) => a.name === 'Kim')!
    expect(kim.username).toBe('kim')
    expect(server.member(family, kim.id)).toBeDefined()
    const firstList = [...server.rows.values()].find((r) => r.kind === 'list' && r.data.space_id === family)!
    expect(where.path).toBe(`/lists/${firstList.id}`)
  })

  it('switches the iPhone app and invitations off for the operator', async () => {
    const { server } = world()
    let page = await mount(server, '/settings/general')
    const toggle = (label: string) => {
      const found = [...page.querySelectorAll('label')].find((l) => l.textContent?.startsWith(label))
      return found ? document.getElementById(found.htmlFor) : null
    }
    await settle()
    await click(toggle('Invitations to spaces'))
    expect(server.settings.invites_enabled).toBe(false)
    // The iPhone app is a switch of "Interfaces", under Server › Connections since E67.
    await unmount()
    page = await mount(server, '/settings/server-connections')
    await settle()
    await click(toggle('Allow the iPhone app'))
    expect(server.settings.app_enabled).toBe(false)
  })

  it('shows the operator how many devices an account has in its window, never their names (geraete 0.1.0)', async () => {
    const { server, alex } = world()
    server.devices.push({ id: 'phone', account: alex, name: 'Alex phone', created_at: '2026-11-07T08:00:00Z', last_seen: '2026-11-20T08:00:00Z' })
    const page = await mount(server, '/settings/accounts')
    const rows = [...page.querySelectorAll('[data-testid="account-manage"]')]
    await click(rows.find((entry) => entry.getAttribute('aria-label')?.includes('Alex')) ?? null)
    await settle()
    const part = document.querySelector('[data-testid="manage-dialog"] [data-testid="account-devices"]')
    expect(part?.textContent).toContain('1 device')
    // Never the device's name: only how many, which kind, when last.
    expect(part?.textContent).not.toContain('Alex phone')
  })

  it('connects the iPhone app on /app-connect only after the click, with the link the server gives', async () => {
    const { server } = world()
    await mount(server, '/app-connect?device=Robins%20iPhone')
    await settle()
    const page = () => document.querySelector('[data-testid="app-connect"]') as HTMLElement
    expect(page().dataset.state).toBe('ask')
    expect(page().dataset.form).toBe('device')
    expect(page().textContent).toContain('Robin')
    await click(document.querySelector('[data-testid="app-connect-confirm"]'))
    await settle()
    // Handed over to the app; the way back into it stays on the page in case the app did not open.
    expect(page().dataset.state).toBe('done')
    expect(document.querySelector('[data-testid="app-connect-again"]')?.getAttribute('href')).toMatch(/^nextasks:\/\/connect\?/)
  })

  it('invites a new account into nextasks without promising a space or a role it cannot choose', async () => {
    // The module's dialog "Invite a person" (konten 0.3.9, INVITE_DIALOG) without the role: nextasks' invitation makes
    // a member, and a space's managers invite into their space themselves.
    const { server } = world()
    const page = await mount(server, '/settings/accounts')
    await click(page.querySelector('[data-testid="invite-open"]'))
    const dialog = document.querySelector('[data-testid="invite-dialog"]')
    expect([...(dialog?.querySelectorAll('label') ?? [])].map((l) => l.textContent)).toEqual(['Email', 'Display name', 'Valid for'])
    expect(dialog?.textContent).not.toMatch(/Space|Role|with that right/)
  })

  it('pairs an iPhone with a QR code and shows it among the devices', async () => {
    const { server } = world()
    server.settings.public_url = 'https://tasks.example.com'
    const page = await mount(server, '/settings/connections')
    // The device module's card (geraete 0.1.0) and its pairing window.
    await click(page.querySelector('[data-testid="devices-connect"]'))
    expect(document.querySelector('[data-testid="pair-code"]')?.textContent).toMatch(/[A-Z2-9]{4}-[A-Z2-9]{4}/)
    expect(document.querySelector('[data-testid="pair-qr"]')?.getAttribute('src')).toMatch(/^data:image\/svg\+xml/)
    server.connectPairing([...server.pairings.keys()][0], 'Test phone')
    await new Promise((resolve) => setTimeout(resolve, 2200))
    await settle()
    // Taken: the window says so, "Fertig" closes it, the phone stands among the devices.
    expect(document.querySelector('[data-testid="pair-paired"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="pair-dialog"]')?.textContent).toContain('Test phone')
    await click(document.querySelector('[data-testid="pair-done"]'))
    expect(page.querySelector('[data-testid="devices-list"]')?.textContent).toContain('Test phone')
  })
})

describe('own filters and the sidebar overview (filter, tile_pref)', () => {
  const rightClick = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 })))
  const entry = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="context-menu"] [role^="menuitem"]')].find((b) => b.dataset.entry === label)
  const filterRow = (page: HTMLElement, name: string) => page.querySelector(`aside [data-testid="filter-${name}"]`)
  const ownFilter = (server: FakeServer, owner: number, name: string) => [...server.rows.values()].find((r) => r.kind === 'filter' && r.owner === owner && r.data.name === name)

  it('shows the filters under "Filters" with their number of open tasks; a hidden one stays out', async () => {
    const { server, robin, home } = world()
    const dueHome = server.addFilter(robin, 'Due at home', { due: ['overdue', 'today'], lists: [home] }, { color: 'orange', icon: 'house' })
    server.addFilter(robin, 'Done lately', { state: 'completed', done: ['last7'] })
    server.addFilter(robin, 'Secret', {}, { hidden: true })
    const page = await mount(server, '/all')
    const section = page.querySelector('aside [data-testid="filters"]')!
    expect([...section.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['Due at home3', 'Done lately'])
    expect(page.querySelector('[data-testid="filter-count-Due at home"]')?.textContent).toBe('3')
    expect(page.querySelector('[data-testid="filter-count-Done lately"]')).toBeNull()
    expect(filterRow(page, 'Secret')).toBeNull()
    await click(filterRow(page, 'Due at home'))
    expect(where.path).toBe(`/filters/${dueHome}`)
    expect(page.querySelector('#filter-title')?.textContent).toBe('Due at home')
    expect(titles(page)).toEqual(['Overdue bins', 'Today without time', 'Today at nine'])
  })

  it('shows completed ones on the page of a filter of completed tasks, newest first', async () => {
    const { server, robin, home } = world()
    server.addReminder(home, 'Done before', { completed_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), completed_by: robin })
    const done = server.addFilter(robin, 'Done lately', { state: 'completed', done: ['today', 'yesterday', 'last7'] })
    const page = await mount(server, `/filters/${done}`)
    expect(titles(page)).toEqual(['Done already', 'Done before'])
  })

  it('leaves out the collections one hid', async () => {
    const { server, robin } = world()
    server.addPref('tile_pref', TILE_IDS.today, robin, { hidden: true })
    server.addPref('tile_pref', TILE_IDS.done, robin, { hidden: true })
    const page = await mount(server, '/all')
    const tiles = [...page.querySelectorAll('aside nav a')].map((a) => a.getAttribute('data-testid'))
    expect(tiles).toEqual(['tile-scheduled', 'tile-all', 'tile-someday', 'tile-flagged', 'tile-assigned'])
  })

  it('hides and deletes a filter from its context menu', async () => {
    const { server, robin } = world()
    const keep = server.addFilter(robin, 'Keep out')
    const gone = server.addFilter(robin, 'Away with it')
    const page = await mount(server, `/filters/${gone}`)
    await rightClick(filterRow(page, 'Keep out')!)
    await click(entry('Hide filter'))
    await settle()
    expect(server.rows.get(`filter:${robin}:${keep}`)?.data.hidden).toBe(true)
    expect(filterRow(page, 'Keep out')).toBeNull()
    await rightClick(filterRow(page, 'Away with it')!)
    await click(entry('Delete'))
    const question = document.querySelector('[data-testid="confirm-dialog"]')!
    expect(question.textContent).toContain('This cannot be undone.')
    expect(server.rows.has(`filter:${robin}:${gone}`)).toBe(true)
    await click(question.querySelector('[data-testid="confirm-go"]'))
    await settle()
    expect(server.rows.has(`filter:${robin}:${gone}`)).toBe(false)
    expect(where.path).toBe('/today')
  })

  it('switches collections and filters with the eyes of the settings; a hidden filter stays there', async () => {
    const { server, robin } = world()
    const secret = server.addFilter(robin, 'Secret', {}, { hidden: true })
    const page = await mount(server, '/settings/appearance')
    // Shown or hidden as a box to tick in a row with its name (`CheckboxRow`, ui 1.1.0), no longer an eye.
    const card = page.querySelector('[data-card="sidebar"]')!
    const box = (testId: string) => card.querySelector<HTMLInputElement>(`input[data-testid="${testId}"]`)
    const nameOf = (input: HTMLInputElement | null) => (input ? card.querySelector(`label[for="${input.id}"]`)?.textContent : null)
    expect([...card.querySelectorAll('input[data-testid^="pref-tile-"]')]).toHaveLength(7)
    expect(box('pref-tile-today')?.checked).toBe(true)
    expect(nameOf(box('pref-tile-today'))).toBe('Today')
    await click(box('pref-tile-today'))
    await settle()
    expect(server.rows.get(`tile_pref:${robin}:${TILE_IDS.today}`)?.data.hidden).toBe(true)
    expect(page.querySelector('aside [data-testid="tile-today"]')).toBeNull()
    expect(box('pref-tile-today')?.checked).toBe(false)

    expect(filterRow(page, 'Secret')).toBeNull()
    expect(box('pref-filter-Secret')?.checked).toBe(false)
    await click(box('pref-filter-Secret'))
    await settle()
    expect(server.rows.get(`filter:${robin}:${secret}`)?.data.hidden).toBe(false)
    expect(filterRow(page, 'Secret')).not.toBeNull()
    await click(box('pref-filter-Secret'))
    await settle()
    expect(filterRow(page, 'Secret')).toBeNull()
    // Still to be changed from here.
    await click(card.querySelector('[data-testid="pref-filter-Secret-edit"]'))
    expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Edit filter')
  })

  it('makes a filter in the editor: completed today in the list Home', async () => {
    const { server, robin, home } = world()
    const page = await mount(server, '/today')
    await click(page.querySelector('[data-testid="new-filter"]'))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.getAttribute('aria-label')).toBe('New filter')
    await type(dialog.querySelector('input.nt-field'), 'Done at home today')
    expect(dialog.querySelector('[data-testid="condition-done"]')).toBeNull()
    await click(dialog.querySelector('[data-testid="state-completed"]'))
    expect(dialog.querySelector('[data-testid="condition-due"]')).toBeNull()
    await click(dialog.querySelector('[data-testid="done-today"]'))
    await click(dialog.querySelector('[data-testid="place-list-Home"]'))
    expect(dialog.querySelector('[data-testid="place-list-Home"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(dialog.querySelector('[data-testid="filter-matches"]')?.textContent).toBe('Matches one task right now.')
    await click(button(dialog, 'Create filter'))
    await settle()
    const made = ownFilter(server, robin, 'Done at home today')!
    expect(made.data).toMatchObject({ color: 'blue', icon: 'funnel', hidden: false, rules: { state: 'completed', done: ['today'], lists: [home] } })
    expect(where.path).toBe(`/filters/${made.id}`)
    expect(titles(page)).toEqual(['Done already'])
    expect(filterRow(page, 'Done at home today')).not.toBeNull()
  })

  it('offers people, priorities and tags, and keeps conditions it does not know when it changes a filter', async () => {
    const { server, robin, home, alex } = world()
    const id = server.addFilter(robin, 'Mixed', { due: ['today', 'someday'], future: { x: 1 }, assignees: [alex] })
    server.addReminder(home, 'Tagged', { tags: ['Garden'], priority: 2 })
    const page = await mount(server, `/filters/${id}`)
    await click(page.querySelector('[data-testid="edit-filter"]'))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.querySelector('[data-testid="due-today"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(dialog.querySelector(`[data-testid="who-${alex}"]`)?.getAttribute('aria-pressed')).toBe('true')
    expect(dialog.querySelector(`[data-testid="who-${alex}"]`)?.textContent).toBe('Alex')
    await click(dialog.querySelector(`[data-testid="who-${alex}"]`))
    await click(dialog.querySelector('[data-testid="who-me"]'))
    await click(dialog.querySelector('[data-testid="priority-2"]'))
    await click(button(dialog, '#Garden'))
    await type(dialog.querySelector('input[aria-label="Add a tag"]'), '#Shed')
    await press(dialog.querySelector('input[aria-label="Add a tag"]'), 'Enter')
    await click(dialog.querySelector('[data-testid="flagged"]'))
    await click(button(dialog, 'Save'))
    await settle()
    expect(server.rows.get(`filter:${robin}:${id}`)?.data.rules).toEqual({ future: { x: 1 }, state: 'open', due: ['today', 'someday'], flagged: true, assignees: ['me'], priority: [2], tags: ['Garden', 'Shed'] })
  })

  it('offers neither filters nor the eyes when the server does not know them', async () => {
    const { server } = world()
    server.features = server.features.filter((word) => word !== 'filters')
    const page = await mount(server, '/settings/appearance')
    expect(page.querySelector('[data-testid="new-filter"]')).toBeNull()
    expect(page.querySelector('#sidebar')).toBeNull()
    expect(page.querySelector('#spaces')).not.toBeNull()
  })
})
