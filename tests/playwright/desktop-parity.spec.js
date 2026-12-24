import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'
import { openNav } from './helpers/nav.js'

test('panel dividers support drag, keyboard, persistence and reset without editing the canvas', async ({ page }) => {
  await page.goto('/home')
  await page.locator('.nce-root[data-canvas-ready="true"]').waitFor()
  await openNav(page)
  await page.getByTestId('em-toggle').click()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'resize-proof', type: 'note', x: 40, y: 50, w: 180, h: 180, props: { content: 'Keep my position' } })
    store.setSelection(['resize-proof'])
  })
  const navDivider = page.getByRole('separator', { name: 'Resize navigation' })
  await navDivider.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await page.getByTestId('persistent-sidebar').boundingBox()).width).toBe(228)
  const emDivider = page.getByRole('separator', { name: 'Resize Em' })
  const bounds = await emDivider.boundingBox()
  await page.mouse.move(bounds.x + 3, bounds.y + 120)
  await page.mouse.down()
  await page.mouse.move(bounds.x - 37, bounds.y + 120, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => (await page.getByTestId('em-panel').boundingBox()).width).toBe(400)
  expect(await page.evaluate(() => {
    const note = window.__canvasStore().shapes['resize-proof']
    return { x: note.x, y: note.y }
  })).toEqual({ x: 40, y: 50 })
  await page.reload()
  await expect.poll(async () => (await page.getByTestId('persistent-sidebar').boundingBox()).width).toBe(228)
  await expect.poll(async () => (await page.getByTestId('em-panel').boundingBox()).width).toBe(400)
  await navDivider.focus()
  await page.keyboard.press('Enter')
  await emDivider.dblclick()
  await expect.poll(async () => (await page.getByTestId('persistent-sidebar').boundingBox()).width).toBe(220)
  await expect.poll(async () => (await page.getByTestId('em-panel').boundingBox()).width).toBe(360)
})

test('calendar distinguishes today, selected day and saved content like Beta', async ({ page }) => {
  await page.addInitScript(() => {
    const now = new Date()
    // Mark a day that is not today: on the 1st of a month, day 01 is today.
    const day = now.getDate() === 1 ? 2 : 1
    const key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    localStorage.setItem(`a6:has-content:local:${key}`, 'true')
  })
  await page.goto('/home')
  await openNav(page)
  const today = page.locator('.persistent-sidebar__calendar-day.today')
  await expect(today).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(today).toHaveAttribute('aria-current', 'date')
  // Dates are interface: Inter tabular numerals.
  const dayNumber = today.locator('.persistent-sidebar__day-number')
  await expect(dayNumber).toHaveCSS('font-family', 'Inter, sans-serif')
  await expect(dayNumber).toHaveCSS('font-size', '12px')
  await expect(dayNumber).toHaveCSS('font-variant-numeric', 'tabular-nums')
  await expect(page.locator('.persistent-sidebar__calendar-day.has-note .persistent-sidebar__day-number').first()).toHaveCSS('text-decoration-line', 'underline')
  // Saved content is an underline, not a fill.
  await expect(page.locator('.persistent-sidebar__calendar-day.has-note:not(.today)').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  const otherDay = page.locator('.persistent-sidebar__calendar-day:not(.today):not(.empty)').first()
  await otherDay.click()
  await expect(page.locator('.persistent-sidebar__calendar-day.is-selected')).toHaveCSS('background-color', 'rgb(245, 202, 73)')
  await expect(page.locator('.persistent-sidebar__calendar-day.is-selected')).toHaveAttribute('aria-current', 'page')
  await expect(today).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await today.click()
  await expect(today).toHaveClass(/is-selected/)
  await expect(today).toHaveCSS('background-color', 'rgb(245, 202, 73)')
})

test('Em reading and composition retain Beta typography without horizontal overflow', async ({ page }) => {
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.addInitScript(() => {
    localStorage.setItem('a6:muse-greeted', '1')
    localStorage.setItem('a6:muse-conversation:home', JSON.stringify([
      { role: 'user', content: 'Help me think through a quieter workspace.' },
      { role: 'assistant', content: '### A little room to think\n\nKeep the board in the center.\n\n- Ideas stay on the canvas.\n- Local files stay close.\n\nA long path still wraps: /Documents/A6/' + 'a-long-project-name-'.repeat(14) },
    ]))
  })
  await page.goto('/home')
  await openNav(page)
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toHaveCSS('font-family', 'Georgia, "Times New Roman", serif')
  await expect(input).toHaveCSS('font-size', '16px')
  await expect(input).toHaveCSS('height', '33px')
  await expect(page.locator('.chat-message.assistant .chat-markdown p').first()).toHaveCSS('font-size', '16px')
  await expect(page.locator('.chat-message.assistant .chat-markdown h3').first()).toHaveCSS('font-size', '18px')
  await expect(page.locator('.chat-message.assistant .chat-markdown h3').first()).toHaveCSS('font-weight', '400')
  await expect(page.locator('.chat-message.user .chat-message-content').first()).toHaveCSS('border-radius', '12px 12px 6px')
  await expect(page.locator('.em-panel__title')).toHaveCSS('font-family', 'Inter, sans-serif')
  await expect(page.locator('.em-panel__title')).toHaveCSS('font-size', '13px')
  await input.fill('A first thought\n\nAnd enough room for the next one.')
  await expect.poll(async () => (await input.boundingBox()).height).toBeGreaterThan(42)
  const overflow = await page.getByTestId('em-panel').evaluate((panel) => panel.scrollWidth > panel.clientWidth)
  expect(overflow).toBe(false)
  await page.screenshot({ path: proofPath('beta-desktop-muse-reading.png') })
})
