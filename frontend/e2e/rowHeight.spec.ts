/**
 * A task's row keeps its height when the pointer is over it (issue #2): the small buttons that show then (date, who,
 * mark) are higher than a row of one line and must not push it open. Measured in a plain list, where a row without a
 * date has a single line, at desktop width, where the buttons show.
 */
import { expect, test } from '@playwright/test'

test('a row of one line keeps its height under the pointer', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.goto('/')
  await page.getByRole('link', { name: /^Tasks/ }).click()
  const entry = page.locator('[data-testid="quick-entry"]').first()
  await entry.fill('Short task')
  await entry.press('Enter')
  const row = page.locator('[data-row]').first()
  await expect(row).toBeVisible()
  await page.mouse.move(5, 5)
  const before = (await row.boundingBox())!.height
  await row.hover()
  await expect(row.getByTestId('row-actions')).toBeVisible()
  const after = (await row.boundingBox())!.height
  expect(after).toBe(before)
})
