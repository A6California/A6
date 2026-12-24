import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

test.use({ deviceScaleFactor: 2 })

async function openProjectBoard(page, title = `C26 proof ${Date.now().toString(36)}`) {
  const res = await page.request.post('/api/canvas/create', { data: { title } })
  const data = await res.json()
  const slug = data.board?.id || data.id
  await page.goto(`/project/${slug}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]')
  await page.waitForSelector('[data-board-ready="true"]')
  return { slug, title }
}

async function stitchProofSheet(page, panels) {
  const dataUrl = await page.evaluate(async (items) => {
    const pad = 28
    const gap = 22
    const labelH = 30
    const loaded = await Promise.all(items.map(async (item) => {
      const img = new Image()
      await new Promise((resolve, reject) => {
        img.onload = resolve
        img.onerror = reject
        img.src = `data:image/png;base64,${item.base64}`
      })
      return { ...item, img }
    }))
    const maxW = Math.max(...loaded.map((p) => p.img.naturalWidth))
    const totalH = pad * 2 + loaded.reduce((sum, p, idx) => sum + labelH + p.img.naturalHeight + (idx > 0 ? gap : 0), 0)
    const canvas = document.createElement('canvas')
    canvas.width = maxW + pad * 2
    canvas.height = totalH
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#f5f3f0'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    let y = pad
    for (const p of loaded) {
      ctx.fillStyle = '#1a1a1a'
      ctx.font = '600 24px Inter, -apple-system, sans-serif'
      ctx.fillText(p.label, pad, y + 20)
      y += labelH
      ctx.strokeStyle = 'rgba(0,0,0,0.12)'
      ctx.lineWidth = 2
      ctx.strokeRect(pad - 1, y - 1, p.img.naturalWidth + 2, p.img.naturalHeight + 2)
      ctx.drawImage(p.img, pad, y)
      y += p.img.naturalHeight + gap
    }
    return canvas.toDataURL('image/png')
  }, panels)
  return Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64')
}

test.describe('UX-142..UX-148: scroll chrome, settings retries, board title, and notes controls', () => {
  test('verifies fixes and captures 2x proof sheet', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const { title } = await openProjectBoard(page)
    const panels = []

    // 1. UX-142: DocumentScrollChrome zoom hit-test, 28px min thumb, and non-passive wheel
    const paragraphs = Array.from({ length: 60 }, (_, i) => `<p>Paragraph ${i + 1}: scroll chrome verification content.</p>`).join('')
    await page.evaluate((html) => {
      const store = window.__canvasStore()
      store.addShape({
        id: 'scroll-doc',
        type: 'document',
        x: 160,
        y: 120,
        w: 420,
        h: 360,
        pageId: store.currentPageId,
        props: { title: 'Long doc', content: html },
      })
      store.setCamera({ x: 0, y: 0, z: 0.5 })
    }, paragraphs)

    const scrollEl = page.locator('.nce-shape[data-id="scroll-doc"] .document-scroll-chrome__scroll')
    const railEl = page.locator('.nce-shape[data-id="scroll-doc"] .document-scroll-chrome__rail')
    const thumbEl = page.locator('.nce-shape[data-id="scroll-doc"] .document-scroll-chrome__thumb')
    await expect(railEl).toBeVisible()
    const thumbMinH = await thumbEl.evaluate((el) => parseFloat(getComputedStyle(el).minHeight))
    expect(thumbMinH).toBeGreaterThanOrEqual(28)

    const railBox = await railEl.boundingBox()
    const beforeScroll = await scrollEl.evaluate((el) => el.scrollTop)
    await page.mouse.click(railBox.x + railBox.width / 2, railBox.y + railBox.height - 8)
    await expect.poll(() => scrollEl.evaluate((el) => el.scrollTop)).toBeGreaterThan(beforeScroll)

    const zoomBefore = await page.evaluate(() => window.__canvasStore().camera.z)
    const scrollAfterJump = await scrollEl.evaluate((el) => el.scrollTop)
    await page.mouse.move(railBox.x + railBox.width / 2, railBox.y + railBox.height - 20)
    await page.mouse.wheel(0, -120)
    await expect.poll(() => scrollEl.evaluate((el) => el.scrollTop)).toBeLessThan(scrollAfterJump)
    expect(await page.evaluate(() => window.__canvasStore().camera.z)).toBe(zoomBefore)

    // 2. UX-145: HeaderBoardTitle role, Escape cancel + focus restore, Enter error toast + single POST
    const headerTitle = page.getByTestId('canvas-place')
    await expect(headerTitle).toHaveAttribute('role', 'button')
    await expect(headerTitle).toHaveAttribute('aria-label', `${title}, rename board`)

    let renamePosts = 0
    await page.route('**/api/canvas/rename', async (route) => {
      renamePosts += 1
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Disk busy' }) })
    })

    await headerTitle.dblclick()
    const titleInput = page.getByTestId('canvas-place-input')
    await expect(titleInput).toBeFocused()
    await titleInput.fill('Should cancel')
    await titleInput.press('Escape')
    await expect(headerTitle).toBeFocused()
    expect(renamePosts).toBe(0)

    await headerTitle.dblclick()
    await page.getByTestId('canvas-place-input').fill('Will fail')
    await page.getByTestId('canvas-place-input').press('Enter')
    await expect(headerTitle).toBeFocused()
    await expect(page.getByTestId('a6-toast').first()).toContainText('Could not rename board.')
    await expect(page.getByTestId('a6-toast').first()).toContainText('Disk busy')
    expect(renamePosts).toBe(1)

    const headerClip = await page.screenshot({ clip: { x: 0, y: 0, width: 880, height: 112 } })
    panels.push({ label: 'UX-145 · HeaderBoardTitle focus restore & rename error toast', base64: headerClip.toString('base64') })
    await page.unroute('**/api/canvas/rename')

    // 3. UX-148: NotesToolbar mono label/state, cycling, and roving arrow-key navigation
    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.addShape({
        id: 'mono-doc',
        type: 'document',
        x: 700,
        y: 120,
        w: 360,
        h: 320,
        pageId: store.currentPageId,
        props: { title: 'Mono note', content: '<p>const ok = true</p>', fontFamily: 'mono' },
      })
      store.setSelection(['mono-doc'])
    })
    await page.keyboard.press('Control+j')
    const toolbar = page.getByTestId('notes-toolbar')
    const fontBtn = page.getByTestId('notes-tool-font')
    await expect(fontBtn).toHaveAttribute('data-font', 'mono')
    await expect(fontBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(fontBtn).toHaveAttribute('title', 'Mono (click for Sans)')
    await expect(fontBtn).toHaveAttribute('aria-label', 'Font: Mono (click for Sans)')

    await fontBtn.focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.getByTestId('notes-tool-h1')).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(fontBtn).toBeFocused()

    const toolbarBox = await toolbar.boundingBox()
    const toolbarClip = await page.screenshot({
      clip: {
        x: Math.max(0, toolbarBox.x - 4),
        y: Math.max(0, toolbarBox.y - 4),
        width: toolbarBox.width + 8,
        height: toolbarBox.height + 54,
      },
    })
    panels.push({ label: 'UX-148 · NotesToolbar Mono label/state & roving focus ring', base64: toolbarClip.toString('base64') })

    await fontBtn.click()
    await expect(fontBtn).toHaveAttribute('data-font', 'sans')
    await fontBtn.click()
    await expect(fontBtn).toHaveAttribute('data-font', 'serif')
    await fontBtn.click()
    await expect(fontBtn).toHaveAttribute('data-font', 'mono')

    // 4. UX-143: ExperimentalSettings initial error + Retry recovery
    let failStatus = true
    await page.route('**/api/muse/status', async (route) => {
      if (failStatus) {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Runtime unavailable' }) })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          muse: 'ready',
          hasOpenRouter: true,
          dreaming: false,
          editions: false,
          capturePages: false,
          resolvedConversationModel: 'google/gemini-3.8-flash',
          resolvedVisionModel: 'google/gemini-3.8-flash',
        }),
      })
    })
    await page.getByTestId('settings-toggle').click()
    await page.getByTestId('settings-nav-experimental').click()
    await expect(page.getByTestId('settings-experimental-error')).toContainText('Runtime unavailable')
    await expect(page.getByTestId('settings-experimental-retry')).toBeVisible()
    await expect(page.getByTestId('experimental-dreaming')).toBeDisabled()

    const expClip = await page.getByTestId('settings-experimental').screenshot()
    panels.push({ label: 'UX-143 · ExperimentalSettings error + Retry (switches disabled)', base64: expClip.toString('base64') })

    failStatus = false
    await page.getByTestId('settings-experimental-retry').click()
    await expect(page.getByTestId('settings-experimental-error')).toHaveCount(0)
    await expect(page.getByTestId('experimental-dreaming')).toBeEnabled()

    // 5. UX-144: EmBoardAsk initial load error ("Could not load.") + Retry recovery
    let failBoardAsk = true
    await page.route('**/api/muse/board-ask*', async (route) => {
      if (failBoardAsk) {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({}) })
        return
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choice: 'several' }) })
    })
    await page.getByTestId('settings-nav-em').click()
    await expect(page.getByTestId('em-board-ask-error')).toHaveText('Could not load.')
    await expect(page.getByTestId('em-board-ask-retry')).toBeVisible()
    await expect(page.getByTestId('em-board-ask')).toBeDisabled()

    const askClip = await page.locator('[data-setting-id="em.boardAsk"]').screenshot()
    panels.push({ label: 'UX-144 · EmBoardAsk "Could not load." + Retry', base64: askClip.toString('base64') })

    failBoardAsk = false
    await page.getByTestId('em-board-ask-retry').click()
    await expect(page.getByTestId('em-board-ask-error')).toHaveCount(0)
    await expect(page.getByTestId('em-board-ask')).toBeEnabled()

    // 6. UX-147: SecretField Escape & Cancel return focus to Replace
    const replaceBtn = page.getByTestId('settings-keys').getByRole('button', { name: 'Replace' })
    await replaceBtn.click()
    await expect(page.getByTestId('em-openrouter-key')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(replaceBtn).toBeFocused()
    await replaceBtn.click()
    await page.getByTestId('settings-keys').getByRole('button', { name: 'Cancel' }).click()
    await expect(replaceBtn).toBeFocused()

    const stitched = await stitchProofSheet(page, panels)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(proofPath('ux-scroll-chrome-and-controls-after.png'), stitched)
  })
})
