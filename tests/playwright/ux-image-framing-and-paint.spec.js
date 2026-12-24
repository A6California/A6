/**
 * UX-107..UX-112 browser verification and 2× proof capture:
 *  - Panel 1 (UX-107 / UX-108): zoomed fit="contain" image resized via
 *    scaleImageFillForResize preserves viewport-center subject, and
 *    canUseImageWorldAnchor treats rotation=-0.005 as unrotated.
 *  - Panel 2 (UX-109.1): clearing props.src resets ready/paint and drops the
 *    stale bitmap immediately.
 *  - Panel 3 (UX-109.3): a failed upgrade drops stale paint and renders the
 *    distinct .nce-image__error state with data-nce-image-error="1".
 */
import { expect, test } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

const COLUMNS = [
  {
    key: 'contain',
    x: 48,
    w: 368,
    kicker: '01 · UX-107 / UX-108  —  CONTAIN RESIZE',
    title: 'Zoomed contain frame resized 240→368px',
    note: 'Uses Math.min contain ratio so center crosshair stays locked; rotation -0.005° stays unrotated.',
  },
  {
    key: 'cleared',
    x: 456,
    w: 368,
    kicker: '02 · UX-109.1  —  CLEARED SRC',
    title: 'src cleared after successful paint',
    note: 'Resets paintSrc, pendingSrc, and errorSrc; zero stale <img> elements remain mounted.',
  },
  {
    key: 'error',
    x: 864,
    w: 368,
    kicker: '03 · UX-109.3  —  FAILED UPGRADE',
    title: 'Broken upgrade replaces stale paint',
    note: 'Exposes data-nce-image-error="1" and a distinct Brick-tinted error state with label.',
  },
]

test('verifies contain resize framing, cleared src reset, and error state on canvas', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 600 },
    deviceScaleFactor: 2,
  })
  const page = await context.newPage()

  try {
    await page.goto(`${BENCH_PATH}?test=1`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
    await page.waitForFunction(() => Boolean(window.__canvasStore))
    await page.addStyleTag({
      content: '.nce-grid-layer { display: none !important; } .nce-root { background: #FDFCFB !important; }',
    })

    // Synthesize a high-contrast 600x400 architectural grid PNG with Brick target crosshair.
    const testPng = await page.evaluate(() => {
      const c = document.createElement('canvas')
      c.width = 600
      c.height = 400
      const ctx = c.getContext('2d')
      ctx.fillStyle = '#F3EFE9'
      ctx.fillRect(0, 0, 600, 400)

      // Subtle quadrant blocks for visual crop clarity.
      ctx.fillStyle = '#E6DFD5'
      ctx.fillRect(0, 0, 300, 200)
      ctx.fillRect(300, 200, 300, 200)

      ctx.strokeStyle = '#CFC6B8'
      ctx.lineWidth = 1
      for (let x = 0; x <= 600; x += 40) {
        ctx.beginPath()
        ctx.moveTo(x + 0.5, 0)
        ctx.lineTo(x + 0.5, 400)
        ctx.stroke()
      }
      for (let y = 0; y <= 400; y += 40) {
        ctx.beginPath()
        ctx.moveTo(0, y + 0.5)
        ctx.lineTo(600, y + 0.5)
        ctx.stroke()
      }

      // Outer border and diagonal guides.
      ctx.strokeStyle = '#57534E'
      ctx.lineWidth = 3
      ctx.strokeRect(2, 2, 596, 396)

      // Quadrant labels.
      ctx.fillStyle = '#44403C'
      ctx.font = '600 18px system-ui, sans-serif'
      ctx.fillText('NW', 24, 38)
      ctx.fillText('NE', 548, 38)
      ctx.fillText('SW', 24, 378)
      ctx.fillText('SE', 548, 378)

      // Target crosshair shifted off center to make pan scaling obvious.
      const tx = 260
      const ty = 220
      ctx.strokeStyle = '#B4361C'
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.arc(tx, ty, 36, 0, Math.PI * 2)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(tx - 54, ty)
      ctx.lineTo(tx + 54, ty)
      ctx.moveTo(tx, ty - 54)
      ctx.lineTo(tx, ty + 54)
      ctx.stroke()
      ctx.fillStyle = '#B4361C'
      ctx.beginPath()
      ctx.arc(tx, ty, 6, 0, Math.PI * 2)
      ctx.fill()

      return c.toDataURL('image/png')
    })

    // Seed header text, column metadata, and the three ImageShapes in initial loaded state.
    const framingCheck = await page.evaluate(async ({ png, cols }) => {
      const {
        scaleImageFillForResize,
        imagePointAtViewportCenter,
        canUseImageWorldAnchor,
      } = await import('/src/canvas-engine/utils/imageFill.js')

      const store = window.__canvasStore()
      store.deleteShapes(Object.keys(store.shapes))
      store.setCurrentTool('select')
      store.setCamera({ x: 0, y: 0, z: 1 })
      store.setSelection([])

      store.addShape({
        id: 'proof-kicker',
        type: 'text',
        x: 48,
        y: 36,
        w: 900,
        h: 22,
        props: {
          content: 'A6 IMAGE ENGINE  ·  UX-107 .. UX-112',
          fontFamily: 'sans',
          fontSize: 11,
          fontWeight: 600,
          letterSpacing: '0.12em',
          color: '#B4361C',
        },
      })
      store.addShape({
        id: 'proof-headline',
        type: 'text',
        x: 48,
        y: 62,
        w: 1180,
        h: 40,
        props: {
          content: 'Contain crop resize, cleared src reset, and distinct load-error state',
          fontFamily: 'serif',
          fontSize: 26,
          fontWeight: 400,
          lineHeight: 1.2,
          color: '#1A1817',
        },
      })

      // Panel 1: start zoomed fit="contain" 240x240, then resize to 368x240 via scaleImageFillForResize.
      const imgY = 128
      store.addShape({
        id: 'proof-contain',
        type: 'image',
        x: cols[0].x,
        y: imgY,
        w: 240,
        h: 240,
        rotation: 0,
        props: {
          src: png,
          alt: 'contain resize proof',
          fit: 'contain',
          naturalW: 600,
          naturalH: 400,
          imageFillScale: 2,
          imagePanX: 40,
          imagePanY: -20,
          hairlineBorder: true,
        },
      })

      const before = window.__canvasStore().shapes['proof-contain']
      const centerBefore = imagePointAtViewportCenter(before)
      const fill = scaleImageFillForResize(before, cols[0].w, 240)
      store.updateShape('proof-contain', { w: cols[0].w, h: 240, props: { ...before.props, ...fill } })
      const after = window.__canvasStore().shapes['proof-contain']
      const centerAfter = imagePointAtViewportCenter(after)

      const unrotatedAnchorOk = canUseImageWorldAnchor({
        rotation: -0.005,
        props: { imageWorldW: 400, imageWorldH: 300, imageWorldCX: 200, imageWorldCY: 150 },
      })

      // Panel 2 & Panel 3 start with the valid PNG so we prove transitions from ready -> cleared / error.
      store.addShape({
        id: 'proof-cleared',
        type: 'image',
        x: cols[1].x,
        y: imgY,
        w: cols[1].w,
        h: 240,
        rotation: 0,
        props: {
          src: png,
          alt: 'cleared src proof',
          naturalW: 600,
          naturalH: 400,
          hairlineBorder: true,
        },
      })
      store.addShape({
        id: 'proof-error',
        type: 'image',
        x: cols[2].x,
        y: imgY,
        w: cols[2].w,
        h: 240,
        rotation: 0,
        props: {
          src: png,
          alt: 'error upgrade proof',
          naturalW: 600,
          naturalH: 400,
          hairlineBorder: true,
        },
      })

      for (const col of cols) {
        store.addShape({
          id: `proof-kicker-${col.key}`,
          type: 'text',
          x: col.x,
          y: imgY + 240 + 20,
          w: col.w,
          h: 20,
          props: {
            content: col.kicker,
            fontFamily: 'sans',
            fontSize: 10.5,
            fontWeight: 600,
            letterSpacing: '0.08em',
            color: '#B4361C',
          },
        })
        store.addShape({
          id: `proof-title-${col.key}`,
          type: 'text',
          x: col.x,
          y: imgY + 240 + 44,
          w: col.w,
          h: 26,
          props: {
            content: col.title,
            fontFamily: 'serif',
            fontSize: 15.5,
            fontWeight: 500,
            lineHeight: 1.3,
            color: '#1A1817',
          },
        })
        store.addShape({
          id: `proof-note-${col.key}`,
          type: 'text',
          x: col.x,
          y: imgY + 240 + 74,
          w: col.w,
          h: 48,
          props: {
            content: col.note,
            fontFamily: 'sans',
            fontSize: 12,
            fontWeight: 400,
            lineHeight: 1.45,
            color: '#57534E',
          },
        })
      }

      return { centerBefore, centerAfter, unrotatedAnchorOk }
    }, { png: testPng, cols: COLUMNS })

    expect(framingCheck.centerAfter.nx).toBeCloseTo(framingCheck.centerBefore.nx, 5)
    expect(framingCheck.centerAfter.ny).toBeCloseTo(framingCheck.centerBefore.ny, 5)
    expect(framingCheck.unrotatedAnchorOk).toBe(true)

    // Wait for all three panels to reach ready paint before mutating panels 2 & 3.
    for (const id of ['proof-contain', 'proof-cleared', 'proof-error']) {
      await expect(
        page.locator(`[data-id="${id}"] .nce-image[data-nce-image-ready="1"][data-nce-image-error="0"]`),
      ).toBeVisible({ timeout: 10_000 })
    }

    // Mutate Panel 2 (clear src) and Panel 3 (upgrade to missing local asset).
    await page.evaluate(() => {
      const store = window.__canvasStore()
      const cleared = store.shapes['proof-cleared']
      store.updateShape('proof-cleared', { props: { ...cleared.props, src: '' } })
      const errShape = store.shapes['proof-error']
      store.updateShape('proof-error', { props: { ...errShape.props, src: '/a6-asset/ux-109-missing-proof.png' } })
    })

    // Verify Panel 2 cleared state immediately drops stale bitmap.
    const clearedFace = page.locator(
      '[data-id="proof-cleared"] .nce-image[data-nce-image-src="0"][data-nce-image-ready="0"][data-nce-image-paint="none"][data-nce-image-error="0"]',
    )
    await expect(clearedFace).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-id="proof-cleared"] .nce-image img')).toHaveCount(0)

    // Verify Panel 3 failed upgrade displays distinct error view and removes stale bitmap.
    const errorFace = page.locator(
      '[data-id="proof-error"] .nce-image[data-nce-image-error="1"][data-nce-image-ready="0"][data-nce-image-paint="none"]',
    )
    await expect(errorFace).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('[data-id="proof-error"] .nce-image__error')).toContainText('Image failed to load')
    await expect(page.locator('[data-id="proof-error"] .nce-image img')).toHaveCount(0)

    // Ensure fonts and Panel 1 decoded bitmap are settled before capturing 2x proof.
    await page.evaluate(async () => {
      await document.fonts.ready
      const imgs = [...document.querySelectorAll('[data-id="proof-contain"] img')]
      await Promise.all(imgs.map((img) => img.decode().catch(() => {})))
    })
    await page.waitForFunction(() => {
      const imgs = [...document.querySelectorAll('[data-id="proof-contain"] img')]
      return imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth === 600)
    })

    await page.locator('.nce-root').screenshot({ path: proofPath('ux-image-framing-and-paint-after.png') })
  } finally {
    await context.close()
  }
})
