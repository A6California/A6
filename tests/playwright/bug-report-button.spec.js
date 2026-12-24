import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * "Report a bug" in the top bar: one text box, three chips, Open on GitHub.
 *
 * Submitting builds a prefilled GitHub issue URL (title, words, optional
 * severity, sanitized board kind, and version from /health — never board
 * content), opens it in a new tab, sends nothing to /api/bug-reports or a-6.org,
 * and shows a toast with an explicit fallback "Open on GitHub" action.
 */

test.use({ viewport: { width: 1280, height: 800 } })

let page

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto('/home')
  await expect(page.getByTestId('bug-report-toggle')).toBeVisible()
})

test.afterAll(async () => { await page?.close() })

test('opens from the top bar and closes with Esc', async () => {
  await page.getByTestId('bug-report-toggle').click()
  const panel = page.getByTestId('bug-report')
  await expect(panel).toBeVisible()
  await expect(page.getByTestId('bug-report-text')).toBeFocused()
  await expect(page.getByTestId('bug-report-send')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
})

test('opens a prefilled GitHub issue draft and shows confirmation toast', async () => {
  const bugReportPosts = []
  const onRequest = (req) => {
    if (req.url().includes('/api/bug-reports') && req.method() === 'POST') bugReportPosts.push(req.url())
  }
  page.on('request', onRequest)

  try {
    await page.evaluate(() => {
      window.__a6OpenedUrls = []
      window.__origOpen = window.open
      window.open = (url, target, features) => {
        window.__a6OpenedUrls.push({ url, target, features })
        return null
      }
    })

    const healthPromise = page.waitForResponse((res) => res.url().endsWith('/health') && res.status() === 200)
    await page.getByTestId('bug-report-toggle').click()
    const health = await (await healthPromise).json()
    expect(health.version).toBeTruthy()

    await page.getByTestId('bug-report-text').fill('Sticky notes jump when I drag them near the edge.')
    await page.getByTestId('bug-report-major').click()
    await expect(page.getByTestId('bug-report-major')).toHaveAttribute('aria-pressed', 'true')
    await page.screenshot({ path: proofPath('bug-report-panel.png') })

    await page.getByTestId('bug-report-send').click()

    await expect(page.getByTestId('bug-report')).toBeHidden()
    expect(bugReportPosts).toEqual([])

    const opened = await page.evaluate(() => window.__a6OpenedUrls)
    expect(opened).toHaveLength(1)
    expect(opened[0].target).toBe('_blank')
    expect(opened[0].features).toBe('noopener,noreferrer')
    const issueUrl = new URL(opened[0].url)
    expect(`${issueUrl.origin}${issueUrl.pathname}`).toBe('https://github.com/A6California/A6/issues/new')
    expect(issueUrl.searchParams.get('title')).toBe('Sticky notes jump when I drag them near the edge.')
    const body = issueUrl.searchParams.get('body')
    expect(body).toContain('Sticky notes jump when I drag them near the edge.')
    expect(body).toContain('- **Severity:** Annoying')
    expect(body).toContain('- **Board:** home')
    expect(body).toContain(`- **A6 version:** ${health.version}`)

    await expect(page.getByText('Opened GitHub issue draft')).toBeVisible()
    const fallbackBtn = page.getByTestId('bug-report-open-github')
    await expect(fallbackBtn).toHaveText('Open on GitHub')
    await page.screenshot({ path: proofPath('bug-report-toast.png') })

    await fallbackBtn.click()
    const reopened = await page.evaluate(() => window.__a6OpenedUrls)
    expect(reopened).toHaveLength(2)
    expect(reopened[1].url).toBe(opened[0].url)
  } finally {
    page.off('request', onRequest)
    await page.evaluate(() => {
      if (window.__origOpen) window.open = window.__origOpen
      delete window.__a6OpenedUrls
      delete window.__origOpen
    }).catch(() => {})
  }
})
