import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * `/play` in Em's composer opens Tanks in the panel. It is a local game:
 * typing it must not start an Em turn.
 */
test('/play opens Tanks, you fire, Em fires back, Esc closes', async ({ page }) => {
  const turns = []
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))
  await page.route('**/api/muse/v2**', (route) => { turns.push(route.request().url()); route.abort() })

  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill('/play')
  await input.press('Enter')

  const game = page.getByTestId('em-play')
  await expect(game).toBeVisible()
  await expect(input).toHaveValue('')
  await expect(page.getByTestId('em-play-status')).toHaveText('Your shot')

  const screen = page.getByTestId('em-play-screen')
  await expect(screen).toBeFocused()
  await screen.press('Shift+ArrowUp')
  await screen.press('Space')
  // Your shell lands, Em aims and shoots back, then it is your turn again.
  await expect(page.getByTestId('em-play-status')).toHaveText(/Em/, { timeout: 10_000 })
  await expect(page.getByTestId('em-play-status')).toHaveText(/Your shot|wins|draw/, { timeout: 15_000 })
  await game.screenshot({ path: proofPath('em-play-tanks.png') })

  await screen.press('Escape')
  await expect(game).toBeHidden()
  await expect(page.getByTestId('em-panel')).toBeVisible()
  expect(turns).toEqual([])
})
