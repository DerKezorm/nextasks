// The harness keeps one test out of the next: CI 48803429803 found a dialog of an earlier page over the filter editor.
import { afterEach, describe, expect, it } from 'vitest'

import { smallWorld } from './fakeServer'
import { mount, unmount } from './harness'

afterEach(unmount)

const soon = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('the test harness', () => {
  it('never gives an answer to a page that is gone, so a late 401 asks nobody to sign in', async () => {
    const { server } = smallWorld()
    await mount(server, '/today')
    const late = globalThis.fetch
    await unmount()
    server.session = null
    let answered = false
    void late('/api/app/1/me').then(() => (answered = true))
    await soon(30)
    expect(answered).toBe(false)

    // The next page is answered as before.
    const next = smallWorld()
    await mount(next.server, '/today')
    expect((await globalThis.fetch('/api/app/1/me')).status).toBe(200)
  })

  it('starts every page on an empty body: nothing an earlier test left stands above it', async () => {
    const left = document.createElement('div')
    left.setAttribute('role', 'dialog')
    document.body.appendChild(left)
    await mount(smallWorld().server, '/today')
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0)
  })
})
