import { expect, test } from '@playwright/test'
import { contrastRatio } from '../../src/canvas-engine/utils/colorContrast.js'
import { proofPath } from './helpers/proof.js'

async function waitForCardSettled(page) {
  await page.waitForFunction(() => {
    const card = document.querySelector('[data-testid="welcome-card"]')
    if (!card) return false
    return card.getAnimations().every((anim) => anim.playState === 'finished')
  })
}

test.describe('WelcomeCard short viewport (UX-86)', () => {
  test.use({ viewport: { width: 900, height: 320 }, deviceScaleFactor: 2 })

  test('keeps the footer CTA visible, unclipped, and clickable at 900x320', async ({ page }) => {
    await page.addInitScript(() => {
      window.__a6AllowWelcomeAutoOpen = true
      localStorage.setItem('a6:desk-settled', '1')
    })
    await page.goto('/')
    await expect(page.getByTestId('home-desk')).toBeVisible()

    const card = page.getByTestId('welcome-card')
    const cta = page.getByTestId('welcome-card-cta')
    await expect(card).toBeVisible()
    await expect(cta).toBeVisible()
    await waitForCardSettled(page)

    const overflowY = await card.evaluate((el) => getComputedStyle(el).overflowY)
    expect(overflowY).toBe('auto')

    const cardBox = await card.boundingBox()
    const ctaBox = await cta.boundingBox()
    expect(cardBox.y).toBeGreaterThanOrEqual(0)
    expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(320)
    expect(ctaBox.y + ctaBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 1)
    expect(ctaBox.y + ctaBox.height).toBeLessThanOrEqual(320)

    await page.screenshot({ path: proofPath('ux-welcome-card-short-viewport-after.png') })

    await cta.click()
    await expect(card).toHaveCount(0)
  })
})

test.describe('WelcomeCard overflow, focus trap, and tokens (UX-86, UX-87, UX-88)', () => {
  test('wrapped long copy never permanently clips the footer CTA at 1280x800', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('a6:desk-settled', '1')
    })
    await page.goto('/')
    await expect(page.getByTestId('home-desk')).toBeVisible()

    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('a6:open-welcome-card', { detail: { mode: 'welcome' } }))
    })
    const card = page.getByTestId('welcome-card')
    const cta = page.getByTestId('welcome-card-cta')
    await expect(card).toBeVisible()
    await waitForCardSettled(page)

    await page.evaluate(() => {
      const lines = document.querySelectorAll('.welcome-card__item-text')
      for (const el of lines) {
        el.textContent = 'Boards, notes, and local files stay neatly organized inside your vault folder with extra wrapped copy to test vertical card expansion without clipping the footer CTA.'
      }
    })

    await cta.scrollIntoViewIfNeeded()
    await expect(cta).toBeVisible()
    const cardBox = await card.boundingBox()
    const ctaBox = await cta.boundingBox()
    expect(ctaBox.y + ctaBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 1)

    await cta.click()
    await expect(card).toHaveCount(0)
  })

  test('traps Shift+Tab and Tab immediately after opening the card', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('a6:desk-settled', '1')
    })
    await page.goto('/')
    await expect(page.getByTestId('home-desk')).toBeVisible()

    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('a6:open-welcome-card', { detail: { mode: 'welcome' } }))
    })
    const card = page.getByTestId('welcome-card')
    await expect(card).toBeVisible()
    await waitForCardSettled(page)

    await expect(page.getByTestId('welcome-card')).toBeFocused()

    await page.keyboard.press('Shift+Tab')
    await expect(page.getByTestId('welcome-card-cta')).toBeFocused()

    await page.keyboard.press('Tab')
    await expect(page.getByTestId('welcome-card-close')).toBeFocused()

    await page.keyboard.press('Shift+Tab')
    await expect(page.getByTestId('welcome-card-cta')).toBeFocused()
  })

  test('tertiary ink meets WCAG AA contrast and scrollbar end inset stays compact', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByTestId('home-desk')).toBeVisible()

    const tokens = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement)
      return {
        tertiary: style.getPropertyValue('--text-tertiary').trim(),
        surface: style.getPropertyValue('--surface').trim(),
        canvas: style.getPropertyValue('--surface-canvas').trim(),
        chrome: style.getPropertyValue('--surface-chrome').trim(),
        endInset: style.getPropertyValue('--scrollbar-end-inset').trim(),
      }
    })

    expect(contrastRatio(tokens.tertiary, tokens.surface)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(tokens.tertiary, tokens.canvas)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(tokens.tertiary, tokens.chrome)).toBeGreaterThanOrEqual(4.5)
    expect(parseFloat(tokens.endInset)).toBeLessThanOrEqual(6)
    expect(parseFloat(tokens.endInset)).toBeGreaterThanOrEqual(4)
  })
})
