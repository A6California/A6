import { expect, test } from '@playwright/test'

const LIVE = Boolean(process.env.A6_LIVE_MUSE)

test.describe('live Em sidebar', () => {
  test.skip(!LIVE, 'Set A6_LIVE_MUSE=1 to call OpenRouter')

  test('reads a selected sticky and adds another', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.goto('/home')
    await page.waitForSelector('.nce-root', { timeout: 20_000 })
    await page.waitForFunction(() => Boolean(window.__canvasStore))
    await page.locator('[data-testid="em-toggle"]').click()
    await expect(page.locator('[data-testid="em-needs-key"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="em-input"]')).toBeEnabled()

    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.reset()
      store.setCurrentTool('select')
      store.setCamera({ x: 0, y: 0, z: 1 })
      store.addShape({
        id: 'sel-note',
        type: 'note',
        x: 80,
        y: 80,
        w: 240,
        h: 240,
        props: {
          variant: 'sticky',
          color: 'yellow',
          content: 'Saturday Memory',
          fontSize: 36,
        },
      })
      store.setSelection(['sel-note'])
    })
    await expect(page.locator('[data-testid="em-selection-hint"]')).toContainText('Saturday Memory')

    const input = page.locator('[data-testid="em-input"]')
    await input.fill('Read the selected sticky. Then add one yellow sticky next to it that says Em was here.')
    await input.press('Enter')

    await expect.poll(async () => page.evaluate(() => {
      const notes = Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'note')
      return notes.some((s) => s.id !== 'sel-note' && /Em was here/i.test(String(s.props?.content || s.props?.htmlContent || '')))
    }), { timeout: 90_000 }).toBe(true)

    await expect(page.locator('.chat-message.assistant .chat-markdown')).not.toHaveText(/I ran into an issue/)
  })

  test('edits the selected sticky', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.goto('/home')
    await page.waitForSelector('.nce-root', { timeout: 20_000 })
    await page.waitForFunction(() => Boolean(window.__canvasStore))
    await page.locator('[data-testid="em-toggle"]').click()
    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.reset()
      store.setCurrentTool('select')
      store.setCamera({ x: 0, y: 0, z: 1 })
      store.addShape({
        id: 'edit-note',
        type: 'note',
        x: 80,
        y: 80,
        w: 240,
        h: 240,
        props: {
          variant: 'sticky',
          color: 'yellow',
          content: 'Original copy',
          fontSize: 36,
        },
      })
      store.setSelection(['edit-note'])
    })
    await expect(page.locator('[data-testid="em-selection-hint"]')).toContainText('Original copy')

    const input = page.locator('[data-testid="em-input"]')
    await input.fill('Change the selected sticky text to Edited by Em. Do not add new notes.')
    await input.press('Enter')

    await expect.poll(async () => page.evaluate(() => {
      const shape = window.__canvasStore().shapes['edit-note']
      return String(shape?.props?.content || '')
    }), { timeout: 90_000 }).toMatch(/Edited by Em/i)
  })
})
