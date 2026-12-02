// @vitest-environment jsdom
/**
 * "Aus Immich" in a task's details (the shared module immich, plan "Immich – Modul", B26): the button stands beside
 * "Attach a file" only while the account's Immich is connected, never on a task still being written; the dialog takes
 * several at once, each becomes an attachment of the task the way of an upload (the server's `take` keeps it as
 * `/files` does) and shows in the list at once; what the server refused is said in the details in nextasks' words.
 * The cards: "Immich" under My account › Connections after the other nex apps, and under Server › Connections.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { FakeServer, smallWorld } from '../test/fakeServer'
import { click, mount, settle, unmount } from '../test/harness'
import { forgetImmich } from './api'

const PHOTO = { id: 'a1', kind: 'image' as const, name: 'IMG_1234.HEIC', size: 2_000_000, taken_at: '2026-11-20T10:00:00+00:00', duration_ms: null }
const VIDEO = { id: 'a2', kind: 'video' as const, name: 'IMG_1235.MOV', size: 9_000_000, taken_at: '2026-11-20T10:05:00+00:00', duration_ms: 12_500 }
const HUGE = { id: 'a3', kind: 'video' as const, name: 'IMG_1236.MOV', size: 80 * 1024 * 1024, taken_at: '2026-11-20T10:10:00+00:00', duration_ms: 99_000 }

beforeEach(forgetImmich)
afterEach(unmount)

function world(state: string | null = 'connected') {
  const w = smallWorld()
  if (state) w.server.immich = { state, assets: [PHOTO, VIDEO, HUGE], refuse: {} }
  const task = w.server.addReminder(w.home, 'Garden')
  return { ...w, task }
}

const byTest = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null

async function openPicker(server: FakeServer, home: string, task: string): Promise<HTMLElement> {
  const page = await mount(server, `/lists/${home}?reminder=${task}`)
  await click(page.querySelector('[data-testid="immich-from"]'))
  await settle()
  expect(byTest('immich-picker')).not.toBeNull()
  return page
}

function attachmentsOf(server: FakeServer, task: string) {
  return [...server.rows.values()].filter((r) => r.kind === 'attachment' && r.data.reminder_id === task)
}

describe('"Aus Immich" in the details of a task', () => {
  it('stands beside "Attach a file" only with the account\'s Immich connected', async () => {
    for (const state of [null, 'none', 'off', 'unreachable']) {
      forgetImmich()
      const { server, home, task } = world(state)
      const page = await mount(server, `/lists/${home}?reminder=${task}`)
      expect(page.textContent).toContain('Attach a file')
      expect(page.querySelector('[data-testid="immich-from"]')).toBeNull()
      await unmount()
    }
    forgetImmich()
    const { server, home, task } = world()
    const page = await mount(server, `/lists/${home}?reminder=${task}`)
    const from = page.querySelector('[data-testid="immich-from"]')
    expect(from?.textContent).toBe('From Immich')
    // Beside "Attach a file", in the same row of the attachments.
    expect(from?.parentElement?.textContent).toContain('Attach a file')
  })

  it('takes several at once, each an attachment of the task under Immich\'s name, shown at once', async () => {
    const { server, home, task } = world()
    const page = await openPicker(server, home, task)
    // Larger than the server's limit per attachment (50 MB): greyed out, it cannot be chosen.
    expect(byTest(`immich-asset-${HUGE.id}`)?.hasAttribute('disabled')).toBe(true)
    await click(byTest(`immich-asset-${PHOTO.id}`))
    await click(byTest(`immich-asset-${VIDEO.id}`))
    await click(byTest('immich-take'))
    await settle()
    expect(byTest('immich-picker')).toBeNull()
    const kept = attachmentsOf(server, task)
    expect(kept.map((r) => r.data.name).sort()).toEqual(['IMG_1234.HEIC', 'IMG_1235.MOV'])
    // Each with an id of its own, made by the page as for an upload.
    expect(new Set(kept.map((r) => r.id)).size).toBe(2)
    const takes = server.requests.filter((r) => r.method === 'POST' && r.path.startsWith('/api/immich/assets/'))
    expect(takes.map((r) => (r.body as { target: { reminder_id: string } }).target.reminder_id)).toEqual([task, task])
    expect(takes.map((r) => (r.body as { form: string }).form)).toEqual(['original', 'original'])
    const list = page.querySelector('[data-testid="attachments"]')?.textContent ?? ''
    expect(list).toContain('IMG_1234.HEIC')
    expect(list).toContain('IMG_1235.MOV')
  })

  it('says in the details what the server refused, in nextasks\' words, and keeps what came', async () => {
    const { server, home, task } = world()
    server.immich!.refuse[VIDEO.id] = [410, 'gone']
    const page = await openPicker(server, home, task)
    await click(byTest(`immich-asset-${PHOTO.id}`))
    await click(byTest(`immich-asset-${VIDEO.id}`))
    await click(byTest('immich-take'))
    await settle()
    expect(attachmentsOf(server, task).map((r) => r.data.name)).toEqual(['IMG_1234.HEIC'])
    const problem = page.querySelector('[role="alert"]')?.textContent ?? ''
    expect(problem).toContain('“IMG_1235.MOV” did not come from Immich')
    expect(problem).toContain('deleted for good')
  })

  it('says the module\'s words for a refusal of Immich itself', async () => {
    const { server, home, task } = world()
    server.immich!.refuse[PHOTO.id] = [502, 'immich_unreachable']
    const page = await openPicker(server, home, task)
    await click(byTest(`immich-asset-${PHOTO.id}`))
    await click(byTest('immich-take'))
    await settle()
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('The server cannot reach Immich.')
  })

  it('leaves Escape to the dialog: the details stay open behind it', async () => {
    const { server, home, task } = world()
    await openPicker(server, home, task)
    await click(byTest('immich-cancel'))
    await settle()
    expect(byTest('immich-picker')).toBeNull()
    expect(byTest('detail')).not.toBeNull()
  })
})

describe('the cards of Immich in the settings', () => {
  it('stand under My account › Connections after the other nex apps, and under Server › Connections', async () => {
    const { server } = world()
    const page = await mount(server, '/settings/connections')
    expect(page.querySelector('[data-testid="immich-card"]')).not.toBeNull()
    await unmount()
    forgetImmich()
    const again = await mount(server, '/settings/server-connections')
    expect(again.querySelector('[data-testid="immich-operator"]')).not.toBeNull()
  })
})
