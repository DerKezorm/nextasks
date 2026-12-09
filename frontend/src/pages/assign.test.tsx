// Who a task is for (issue #1): the pictures in a row are the button, a new subtask takes the assignees of its parent,
// and changing a parent's assignees offers to give them to the subtasks that had the same ones.
import { afterEach, describe, expect, it } from 'vitest'

import { FakeServer, smallWorld } from '../test/fakeServer'
import { click, mount, row, submit, type, unmount } from '../test/harness'

afterEach(unmount)

function reminder(server: FakeServer, title: string) {
  return [...server.rows.values()].find((r) => r.kind === 'reminder' && r.data.title === title)!
}

function garden() {
  const w = smallWorld()
  const { server, home, alex, robin } = w
  const parent = server.addReminder(home, 'Garden', { assignees: [alex] })
  server.addReminder(home, 'Mow', { parent_id: parent, assignees: [alex] })
  server.addReminder(home, 'Rake', { parent_id: parent, assignees: [robin] })
  server.addReminder(home, 'Weed', { parent_id: parent, assignees: [alex], completed_at: '2026-12-01T10:00:00Z' })
  return { ...w, parent }
}

describe('who a task is for', () => {
  it('changes at the pictures of a row, oneself first, and offers the subtasks that had the same people', async () => {
    const { server, alex, robin } = garden()
    const page = await mount(server, '/all')
    await click(row(page, 'Garden')!.querySelector('button[aria-label="Assigned to Alex. Change"]'))
    const entries = [...row(page, 'Garden')!.querySelectorAll('[role="menuitemcheckbox"]')]
    // The picture's letter, then the name.
    expect(entries.map((e) => e.textContent)).toEqual(['RRobin', 'AAlex'])
    await click(entries[0])
    expect(reminder(server, 'Garden').data.assignees).toEqual([alex, robin])
    const notice = page.ownerDocument.querySelector('[data-testid="notice"]')!
    expect(notice.textContent).toContain('One subtask had the same assignees.')
    // Nothing changes before the click.
    expect(reminder(server, 'Mow').data.assignees).toEqual([alex])
    await click(page.ownerDocument.querySelector('[data-testid="notice-act"]'))
    expect(reminder(server, 'Mow').data.assignees).toEqual([alex, robin])
    // Rake had others, Weed is done: both keep theirs.
    expect(reminder(server, 'Rake').data.assignees).toEqual([robin])
    expect(reminder(server, 'Weed').data.assignees).toEqual([alex])
  })

  it('keeps comparing with the people before the first change while the offer stands', async () => {
    const { server, alex, robin } = garden()
    const page = await mount(server, '/all')
    await click(row(page, 'Garden')!.querySelector('[data-testid="people-button"] button'))
    const pick = (name: string) => [...row(page, 'Garden')!.querySelectorAll('[role="menuitemcheckbox"]')].find((e) => e.textContent?.endsWith(name))
    await click(pick('Robin'))
    await click(pick('Alex'))
    expect(reminder(server, 'Garden').data.assignees).toEqual([robin])
    // Mow still has Alex alone, as Garden had before the first change: the offer stands.
    expect(page.ownerDocument.querySelector('[data-testid="notice"]')!.textContent).toContain('One subtask')
    await click(page.ownerDocument.querySelector('[data-testid="notice-act"]'))
    expect(reminder(server, 'Mow').data.assignees).toEqual([robin])
    // Rake already had Robin: it is not counted and keeps them.
    expect(reminder(server, 'Rake').data.assignees).toEqual([robin])
    expect(alex).not.toBe(robin)
  })

  it('takes the offer away when the change is taken back', async () => {
    const { server, alex } = garden()
    const page = await mount(server, '/all')
    await click(row(page, 'Garden')!.querySelector('[data-testid="people-button"] button'))
    const robin = () => [...row(page, 'Garden')!.querySelectorAll('[role="menuitemcheckbox"]')].find((e) => e.textContent?.endsWith('Robin'))
    await click(robin())
    expect(page.ownerDocument.querySelector('[data-testid="notice-act"]')).not.toBeNull()
    await click(robin())
    expect(reminder(server, 'Garden').data.assignees).toEqual([alex])
    expect(page.ownerDocument.querySelector('[data-testid="notice-act"]')).toBeNull()
  })

  it('offers nothing when no open subtask had the same people', async () => {
    const { server, home, alex } = smallWorld()
    server.addReminder(home, 'Alone', { assignees: [alex] })
    const page = await mount(server, '/all')
    await click(row(page, 'Alone')!.querySelector('[data-testid="people-button"] button'))
    await click([...row(page, 'Alone')!.querySelectorAll('[role="menuitemcheckbox"]')].find((e) => e.textContent?.endsWith('Alex')))
    expect(reminder(server, 'Alone').data.assignees).toEqual([])
    expect(page.ownerDocument.querySelector('[data-testid="notice-act"]')).toBeNull()
  })

  it('gives a new subtask the people of its parent, and shows them in the detail', async () => {
    const { server, alex, parent, home } = garden()
    const page = await mount(server, `/lists/${home}?task=${parent}`)
    const doc = page.ownerDocument
    const field = doc.querySelector<HTMLInputElement>('input[aria-label="+ Subtask"]')
    expect(field).not.toBeNull()
    await type(field, 'Hedge')
    await submit(field!.closest('form'))
    expect(reminder(server, 'Hedge').data.assignees).toEqual([alex])
    const subtasks = doc.querySelector('[data-testid="subtasks"]')!
    expect(subtasks.querySelectorAll('[data-testid="people-button"]').length).toBeGreaterThan(0)
  })

  it('gives a subtask in a space of one\'s own nobody', async () => {
    const { server, privateList, robin } = smallWorld()
    const parent = server.addReminder(privateList, 'Trip', { assignees: [robin] })
    const page = await mount(server, `/lists/${privateList}?task=${parent}`)
    const field = page.ownerDocument.querySelector<HTMLInputElement>('input[aria-label="+ Subtask"]')
    await type(field, 'Pack')
    await submit(field!.closest('form'))
    expect(reminder(server, 'Pack').data.assignees ?? []).toEqual([])
  })

  it('offers nobody in the detail of a space nobody else has joined', async () => {
    const { server, robin } = smallWorld()
    const solo = server.addSpace('Solo', robin)
    const list = server.addList(solo, 'Errands')
    const task = server.addReminder(list, 'Post office')
    const page = await mount(server, `/lists/${list}?task=${task}`)
    expect(page.ownerDocument.querySelector('[role="group"][aria-label="Assigned to"]')).toBeNull()
    expect(page.ownerDocument.querySelector('[data-testid="people-button"]')).toBeNull()
  })
})
