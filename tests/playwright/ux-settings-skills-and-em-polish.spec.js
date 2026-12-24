import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

test.use({ deviceScaleFactor: 2 })

async function openHomeReady(page) {
  await page.goto('/home')
  await page.locator('.nce-root[data-canvas-ready="true"]').waitFor()
}

async function openSettings(page) {
  await page.getByTestId('settings-toggle').click()
  const modal = page.getByTestId('settings-modal')
  await expect(modal).toBeVisible()
  return modal
}

async function waitFrames(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function cleanupSkills(page, slugs) {
  for (const slug of slugs) {
    await page.request.delete(`/api/skills/${encodeURIComponent(slug)}`).catch(() => {})
  }
}

test.describe('Cluster 10-Settings: Skills and Em polish', () => {
  test('UX-61 & UX-65: filter pills use aria-pressed, auto-reset when empty, Escape stays in modal, and Clear restores focus', async ({ page }) => {
    const health = await page.request.get('/health').then((r) => r.json())
    const brokenFile = join(health.vault, 'skills', 'broken-skill.md')
    const slugs = ['alpha-notes', 'beta-notes', 'broken-skill']
    await cleanupSkills(page, slugs)
    await rm(brokenFile, { force: true }).catch(() => {})

    await page.request.post('/api/skills', {
      data: { name: 'alpha-notes', description: 'Enabled test skill', body: '## Steps\nFollow alpha.' },
    })
    await page.request.post('/api/skills', {
      data: { name: 'beta-notes', description: 'Paused test skill', body: '## Steps\nFollow beta.' },
    })
    await page.request.patch('/api/skills/beta-notes', { data: { enabled: false, kind: 'user' } })
    await writeFile(brokenFile, '---\nname: broken-skill\ndescription: Missing body\n---\n')

    try {
      await openHomeReady(page)
      const modal = await openSettings(page)
      await page.getByTestId('settings-nav-skills').click()
      await expect(page.getByTestId('settings-skills-page')).toBeVisible()

      const offPill = page.getByTestId('skills-filter-off')
      const invalidPill = page.getByTestId('skills-filter-invalid')
      await expect(offPill).toHaveAttribute('aria-pressed', 'false')
      await expect(invalidPill).toHaveAttribute('aria-pressed', 'false')

      await offPill.click()
      await expect(offPill).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('[data-testid^="skill-row-"]')).toHaveCount(1)
      await expect(page.getByTestId('skill-row-beta-notes')).toBeVisible()

      await page.screenshot({ path: proofPath('ux-settings-skills-em-after.png') })

      // Re-enabling the last paused skill resets the filter instead of trapping on "No skills match".
      await page.getByTestId('skill-toggle-beta-notes').click()
      await expect(offPill).toHaveCount(0)
      await expect(page.getByTestId('skills-no-match')).toHaveCount(0)
      await expect(page.getByTestId('skill-row-alpha-notes')).toBeVisible()
      await expect(page.getByTestId('skill-row-beta-notes')).toBeVisible()

      // Deleting the last invalid skill resets the invalid filter cleanly.
      await invalidPill.click()
      await expect(invalidPill).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('[data-testid^="skill-row-"]')).toHaveCount(1)
      await expect(page.getByTestId('skill-row-broken-skill')).toBeVisible()

      await page.getByTestId('skill-row-broken-skill').locator('.skill-row__body').click()
      await page.getByTestId('skill-delete-broken-skill').click()
      await page.getByTestId('skill-delete-confirm-broken-skill').click()
      await expect(invalidPill).toHaveCount(0)
      await expect(page.getByTestId('skills-no-match')).toHaveCount(0)
      await expect(page.getByTestId('skill-row-alpha-notes')).toBeVisible()
      await expect(page.getByTestId('skill-row-beta-notes')).toBeVisible()

      // Escape inside non-empty filter clears query and keeps Settings open.
      const filterInput = page.getByTestId('skills-filter-input')
      await filterInput.fill('alpha')
      await filterInput.press('Escape')
      await expect(filterInput).toHaveValue('')
      await expect(modal).toBeVisible()

      // Clear filter button returns focus to the filter input.
      await filterInput.fill('beta')
      await page.getByRole('button', { name: 'Clear filter' }).click()
      await expect(filterInput).toHaveValue('')
      await expect(filterInput).toBeFocused()

      // Escape inside New skill form closes only the form, not Settings.
      await page.getByTestId('skills-new-btn').click()
      await expect(page.getByTestId('skills-create-form')).toBeVisible()
      await expect(page.getByTestId('skills-create-name')).toBeFocused()
      await page.getByTestId('skills-create-name').press('Escape')
      await expect(page.getByTestId('skills-create-form')).toHaveCount(0)
      await expect(modal).toBeVisible()
    } finally {
      await rm(brokenFile, { force: true }).catch(() => {})
      await cleanupSkills(page, slugs)
    }
  })

  test('UX-66: Em key error clears on edit and Local model Set up… focuses URL input', async ({ page }) => {
    await openHomeReady(page)
    await openSettings(page)
    await page.getByTestId('settings-nav-em').click()
    await expect(page.getByTestId('settings-em-connect')).toBeVisible()

    const keyInput = page.getByTestId('em-api-key')
    await keyInput.fill('not-a-key')
    await page.getByTestId('em-api-key-save').click()
    await expect(page.getByTestId('settings-save-error')).toBeVisible()

    await keyInput.fill('sk-or-v1-')
    await expect(page.getByTestId('settings-save-error')).toHaveCount(0)

    await page.getByTestId('em-local-setup').click()
    const baseUrlInput = page.getByTestId('em-base-url')
    await expect(baseUrlInput).toBeVisible()
    await expect(baseUrlInput).toBeFocused()
  })

  test('UX-67: open Custom model field survives unrelated saves on OpenAI', async ({ page }) => {
    let state = {
      muse: 'ready',
      provider: 'openai',
      providerChoice: 'openai',
      providers: { openai: true },
      hasOpenAi: true,
      hasOpenRouter: false,
      hasBaseUrl: false,
      baseUrl: '',
      openAiModels: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol'],
      conversationModel: '',
      deepModel: '',
      visionModel: '',
      resolvedConversationModel: 'gpt-6.1-terra',
      resolvedDeepModel: 'gpt-6.2-sol',
      resolvedVisionModel: 'gpt-6-luna',
      editions: false,
    }
    const cloneState = () => ({ ...state, openAiModels: [...state.openAiModels] })

    await page.route('**/api/muse/status', (route) => route.fulfill({ json: cloneState() }))
    await page.route('**/api/muse/keys', (route) => {
      const patch = route.request().postDataJSON() || {}
      if (patch.preferredModel !== undefined) state = { ...state, conversationModel: patch.preferredModel }
      if (patch.deepModel !== undefined) state = { ...state, deepModel: patch.deepModel }
      if (patch.visionModel !== undefined) state = { ...state, visionModel: patch.visionModel }
      return route.fulfill({ json: cloneState() })
    })

    await openHomeReady(page)
    await openSettings(page)
    await page.getByTestId('settings-nav-em').click()
    await expect(page.getByTestId('settings-em-ready')).toBeVisible()

    await page.getByTestId('em-deep-model').selectOption('__custom__')
    await expect(page.getByTestId('em-deep-model-custom')).toBeVisible()

    await page.getByTestId('em-preferred-model').selectOption('gpt-6.1-terra')
    await expect(page.getByTestId('em-preferred-model-using')).toHaveText('Using gpt-6.1-terra.')
    await expect(page.getByTestId('em-deep-model-custom')).toBeVisible()

    await page.getByTestId('em-preferred-model').selectOption('__custom__')
    await expect(page.getByTestId('em-preferred-model-custom')).toBeVisible()

    await page.getByTestId('em-vision-model').selectOption('gpt-6-luna')
    await expect(page.getByTestId('em-vision-model-using')).toHaveText('Using gpt-6-luna.')
    await expect(page.getByTestId('em-preferred-model-custom')).toBeVisible()
  })

  test('UX-62: closing Settings restores focus without popping tooltip, while keyboard Tab shows tooltips', async ({ page }) => {
    await openHomeReady(page)
    const toggle = page.getByTestId('settings-toggle')
    const emToggle = page.getByTestId('em-toggle')
    const tooltip = page.locator('.hx-tooltip-content')

    // Dismiss via Close button.
    let modal = await openSettings(page)
    await page.getByRole('button', { name: 'Close Settings' }).click()
    await expect(modal).toHaveCount(0)
    await expect(toggle).toBeFocused()
    await waitFrames(page)
    await expect(tooltip).toHaveCount(0)

    // Dismiss via scrim click.
    modal = await openSettings(page)
    await page.mouse.click(24, 200)
    await expect(modal).toHaveCount(0)
    await expect(toggle).toBeFocused()
    await waitFrames(page)
    await expect(tooltip).toHaveCount(0)

    // Dismiss via Escape.
    modal = await openSettings(page)
    await page.mouse.move(24, 200)
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
    await expect(toggle).toBeFocused()
    await waitFrames(page)
    await expect(tooltip).toHaveCount(0)

    // Keyboard Tab navigation still opens focus-visible tooltips.
    await page.keyboard.press('Tab')
    await expect(emToggle).toBeFocused()
    await expect(tooltip).toBeVisible()
    await expect(tooltip).toContainText(/Show Em|Hide Em/)

    await page.keyboard.press('Shift+Tab')
    await expect(toggle).toBeFocused()
    await expect(tooltip).toBeVisible()
    await expect(tooltip).toContainText('Settings')
  })
})
