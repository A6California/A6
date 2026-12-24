import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'

/**
 * Settings: a wide modal with a searchable nav on the left and one page of
 * rows on the right. Toggles and menus save as you change them.
 * Screenshots land in SETTINGS_PROOF_DIR (default test-results/settings).
 */

const OUT = process.env.SETTINGS_PROOF_DIR || 'test-results/settings'
mkdirSync(OUT, { recursive: true })

// Em's model rows show once Em is connected: answer status and saves as connected, keep the rest real.
async function emConnected(page) {
  const connected = async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), muse: 'ready' } })
  await page.route('**/api/muse/status', connected)
  await page.route('**/api/muse/keys', connected)
}

async function openSettings(page) {
  await page.getByTestId('settings-toggle').click()
  const modal = page.getByRole('dialog', { name: 'Settings', exact: true })
  await expect(modal).toBeVisible()
  return modal
}

test.describe('settings shell', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/home')
    await page.locator('.nce-root').waitFor()
  })

  test('is a wide two-pane modal with a grey selected page', async ({ page }) => {
    const modal = await openSettings(page)
    const box = await modal.boundingBox()
    expect(box.width).toBe(1180)
    expect(box.height).toBe(736) // 820 tall, less the 32px margins in an 800px window
    const nav = await page.locator('.settings-nav').boundingBox()
    expect(nav.width).toBe(260)
    await expect(page.getByRole('button', { name: 'Close Settings' })).toBeFocused()

    for (const id of ['general', 'canvas', 'em', 'skills', 'experimental']) await expect(page.getByTestId(`settings-nav-${id}`)).toBeVisible()
    for (const id of ['backup', 'privacy', 'builds', 'editions']) await expect(page.getByTestId(`settings-nav-${id}`)).toHaveCount(0)

    const general = page.getByTestId('settings-nav-general')
    await expect(general).toHaveAttribute('aria-current', 'page')
    await expect(general).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.06)')
    await expect(page.getByRole('heading', { name: 'General', level: 2 })).toHaveCSS('font-size', '28px')
    await expect(page.getByTestId('settings-version')).toContainText(/A6 \d+\.\d+\.\d+ · Browser/)
  })

  test('a dark scrim covers the app; clicking it closes Settings and nothing behind reacts', async ({ page }) => {
    const modal = await openSettings(page)
    const backdrop = await modal.evaluate((dialog) => {
      const style = getComputedStyle(dialog, '::backdrop')
      return { color: style.backgroundColor, filter: style.backdropFilter }
    })
    expect(backdrop).toEqual({ color: 'rgba(0, 0, 0, 0.45)', filter: 'blur(2px)' })

    // The sidebar sits under the top-left corner of the scrim: hits land on the dialog, not the app.
    const url = page.url()
    const hit = await page.evaluate(() => {
      const el = document.elementFromPoint(24, 200)
      return { tag: el.tagName, insideApp: !!el.closest('.app-shell, .app-layout, .nce-root, nav:not(.settings-nav)') }
    })
    expect(hit).toEqual({ tag: 'DIALOG', insideApp: false })
    const behind = await page.evaluate(() => [...document.querySelectorAll('body *')]
      .filter((el) => !el.closest('dialog') && el.matches('button, a[href], input'))
      .some((el) => { el.focus(); return document.activeElement === el }))
    expect(behind).toBe(false)

    // A drag that starts inside the modal and ends on the scrim keeps it open.
    const box = await modal.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + 40)
    await page.mouse.down()
    await page.mouse.move(12, 12)
    await page.mouse.up()
    await expect(modal).toBeVisible()

    await page.mouse.click(24, 200)
    await expect(modal).toHaveCount(0)
    expect(page.url()).toBe(url)
    await expect(page.getByTestId('settings-toggle')).toBeFocused()
  })

  test('every page renders as rows; screenshots for the PR', async ({ page }) => {
    await openSettings(page)
    const pages = [
      ['general', 'General'],
      ['canvas', 'Canvas'],
      ['em', 'Em'],
    ]
    for (const [id, title] of pages) {
      await page.getByTestId(`settings-nav-${id}`).click()
      await expect(page.getByRole('heading', { name: title, level: 2 })).toBeVisible()
      await expect(page.locator('.settings-row').first()).toBeVisible()
      await page.waitForTimeout(150)
      await page.screenshot({ path: `${OUT}/settings-${id}.png` })
    }
  })

  test('switches save at once', async ({ page }) => {
    try {
      await openSettings(page)
      await page.getByTestId('settings-nav-experimental').click()
      const captureSwitch = page.getByTestId('experimental-capture-pages')
      await expect(captureSwitch).toHaveAttribute('aria-checked', 'false')
      const saved = page.waitForRequest((req) => req.url().endsWith('/api/muse/keys'))
      await captureSwitch.click()
      expect((await saved).postDataJSON()).toEqual({ capturePages: true })
      await expect(captureSwitch).toHaveAttribute('aria-checked', 'true')
    } finally {
      await page.request.post('/api/muse/keys', { data: { capturePages: false } })
    }
  })

  test('model menus and text fields save without a Save button', async ({ page }) => {
    await emConnected(page)
    await openSettings(page)
    await page.getByTestId('settings-nav-em').click()
    await expect(page.getByTestId('settings-em-ready')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save keys' })).toHaveCount(0)

    await expect(page.getByText(/^These models run on your /)).toBeVisible()
    await page.getByTestId('em-preferred-model').selectOption('anthropic/claude-sonnet-5.5')
    await expect(page.getByTestId('em-preferred-model-using')).toHaveText('Using anthropic/claude-sonnet-5.5.')
    let status = await page.request.get('/api/muse/status').then((r) => r.json())
    expect(status.conversationModel).toBe('anthropic/claude-sonnet-5.5')

    await page.getByTestId('em-preferred-model').selectOption('__custom__')
    await page.getByTestId('em-preferred-model-custom').fill('qwen/qwen3-max')
    await page.getByTestId('em-preferred-model-custom').press('Enter')
    await expect(page.getByTestId('em-preferred-model-using')).toHaveText('Using qwen/qwen3-max.')
    status = await page.request.get('/api/muse/status').then((r) => r.json())
    expect(status.conversationModel).toBe('qwen/qwen3-max')

    await page.getByTestId('em-preferred-model').selectOption('')
    await expect(page.getByTestId('em-preferred-model-using')).toContainText('Empty uses')

    await page.getByTestId('settings-nav-general').click()
    await page.getByTestId('settings-display-name').fill('Espen')
    await page.getByTestId('settings-display-name').press('Enter')
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
    const profile = await page.request.get('/api/profile').then((r) => r.json())
    expect(profile.name).toBe('Espen')
    await page.request.post('/api/profile', { data: { name: '' } })
  })

  test('a pasted OpenRouter key connects Em, then shows Saved + Replace', async ({ page }) => {
    await page.route('**/api/muse/keys', (route) => route.fulfill({ json: {
      muse: 'ready', hasOpenRouter: true, hasBaseUrl: false, baseUrl: '', conversationModel: '', visionModel: '',
      resolvedConversationModel: 'google/gemini-3.8-flash', resolvedVisionModel: 'google/gemini-3.8-flash',
    } }))
    await openSettings(page)
    await page.getByTestId('settings-nav-em').click()
    await expect(page.getByTestId('settings-em-connect')).toBeVisible()
    await page.getByTestId('em-api-key').fill('sk-or-v1-test')
    const saved = page.waitForRequest((req) => req.url().endsWith('/api/muse/keys'))
    await page.getByTestId('em-api-key-save').click()
    expect((await saved).postDataJSON()).toEqual({ openrouter: 'sk-or-v1-test' })
    await expect(page.getByTestId('settings-em-ready')).toContainText('Em is ready. Thinking with Gemini 3.8 Flash through OpenRouter.')
    await expect(page.getByTestId('em-openrouter-key')).toHaveCount(0)
    await page.getByTestId('settings-keys').getByRole('button', { name: 'Replace' }).click()
    await expect(page.getByTestId('em-openrouter-key')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('em-openrouter-key')).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible()
  })

  test('search finds a setting, Enter opens it, Escape clears then closes', async ({ page }) => {
    const modal = await openSettings(page)
    await page.keyboard.press('Meta+f')
    const search = page.getByTestId('settings-search')
    await expect(search).toBeFocused()
    await search.fill('ollama')
    await expect(page.getByTestId('settings-search-results')).toBeVisible()
    await expect(page.getByTestId('settings-result-em.baseUrl')).toContainText('Em · Model key')
    await page.waitForTimeout(250)
    await page.screenshot({ path: `${OUT}/settings-search.png` })
    await search.press('Enter')
    await expect(page.getByTestId('settings-nav-em')).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('[data-setting-id="em.baseUrl"]')).toHaveClass(/settings-row--flash/)

    await search.fill('zzz')
    await expect(page.getByTestId('settings-search-empty')).toHaveText('No settings match “zzz”.')
    await search.press('Escape')
    await expect(search).toHaveValue('')
    await expect(modal).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
  })

  test('arrow keys move through the nav', async ({ page }) => {
    await openSettings(page)
    await page.getByTestId('settings-nav-general').focus()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByTestId('settings-nav-canvas')).toBeFocused()
    await expect(page.getByTestId('settings-nav-canvas')).toHaveAttribute('aria-current', 'page')
    await page.keyboard.press('ArrowUp')
    await expect(page.getByTestId('settings-nav-general')).toHaveAttribute('aria-current', 'page')
  })

  test('Em’s “model on this Mac” link and /settings/<id> open the exact row', async ({ page }) => {
    await page.getByTestId('em-toggle').click()
    await page.getByTestId('em-connect-local').click()
    await expect(page.getByTestId('settings-nav-em')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('em-base-url')).toBeFocused()
    await page.getByRole('button', { name: 'Close Settings' }).click()

    await page.goto('/settings/canvas')
    await expect(page.getByTestId('settings-nav-canvas')).toHaveAttribute('aria-current', 'page')
    await expect(page).toHaveURL(/:\d+\/$/)

    await page.goto('/settings/experimental')
    await expect(page.getByTestId('settings-nav-experimental')).toHaveAttribute('aria-current', 'page')
    await expect(page).toHaveURL(/:\d+\/$/)
  })

  test('reopens on the last page', async ({ page }) => {
    await openSettings(page)
    await page.getByTestId('settings-nav-canvas').click()
    await page.getByRole('button', { name: 'Close Settings' }).click()
    await openSettings(page)
    await expect(page.getByTestId('settings-nav-canvas')).toHaveAttribute('aria-current', 'page')
  })

  test('fits the smallest Mac window', async ({ page }) => {
    await page.setViewportSize({ width: 880, height: 560 })
    await emConnected(page)
    const modal = await openSettings(page)
    await page.getByTestId('settings-nav-em').click()
    const box = await modal.boundingBox()
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(880)
    expect(box.y + box.height).toBeLessThanOrEqual(560)
    await expect(page.getByRole('button', { name: 'Close Settings' })).toBeInViewport()
    await page.getByTestId('em-vision-model').scrollIntoViewIfNeeded()
    await expect(page.getByTestId('em-vision-model')).toBeInViewport()
    await page.screenshot({ path: `${OUT}/settings-em-880x560.png` })
  })

  test('Experimental toggles start off, show/hide Editions in the nav, and save to app-data', async ({ page }) => {
    try {
      await openSettings(page)
      await expect(page.getByTestId('settings-nav-experimental')).toBeVisible()
      await expect(page.getByTestId('settings-nav-editions')).toHaveCount(0)

      await page.getByTestId('settings-nav-experimental').click()
      await expect(page.getByTestId('settings-experimental')).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Beta features', level: 2 })).toBeVisible()

      const dreaming = page.getByTestId('experimental-dreaming')
      const editions = page.getByTestId('experimental-editions')
      const capturePages = page.getByTestId('experimental-capture-pages')
      await expect(dreaming).toHaveAttribute('aria-checked', 'false')
      await expect(editions).toHaveAttribute('aria-checked', 'false')
      await expect(capturePages).toHaveAttribute('aria-checked', 'false')

      await editions.click()
      await expect(editions).toHaveAttribute('aria-checked', 'true')
      await expect(page.getByTestId('settings-nav-editions')).toBeVisible()
      await expect.poll(async () => (await page.request.get('/api/muse/status').then((r) => r.json())).editions).toBe(true)

      await dreaming.click()
      await expect(dreaming).toHaveAttribute('aria-checked', 'true')
      await capturePages.click()
      await expect(capturePages).toHaveAttribute('aria-checked', 'true')
      await expect.poll(async () => page.request.get('/api/muse/status').then((r) => r.json())).toMatchObject({
        dreaming: true,
        editions: true,
        capturePages: true,
      })

      await editions.click()
      await expect(editions).toHaveAttribute('aria-checked', 'false')
      await expect(page.getByTestId('settings-nav-editions')).toHaveCount(0)
    } finally {
      await page.request.post('/api/muse/keys', { data: { dreaming: false, editions: false, capturePages: false } })
    }
  })
})
