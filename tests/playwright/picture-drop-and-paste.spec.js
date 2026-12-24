/**
 * Getting things in: a picture you drop on the board, or paste from the
 * clipboard, lands on the board, shows, and is kept in your folder.
 *
 * "In the folder" is checked two ways: the board's file names the picture
 * and the picture's own file is in the folder's assets, and a second browser
 * that remembers nothing opens the board and shows the picture.
 *
 * Limits of what a test browser can drive:
 * - The drop is a real drop event with a real picture file, sent to the
 *   board's drop target. Dragging a file in from the Finder is the operating
 *   system's part and cannot be driven here.
 * - The paste puts a real picture on the browser's clipboard and presses
 *   Cmd/Ctrl+V on the board. Copying it from another app is not driven.
 *
 * Route: /project/<board> (the real app board, saved to the test folder).
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

const VAULT = process.env.A6_TEST_VAULT || './tmp-vault'
const boardFile = (slug) => `${VAULT}/canvases/projects/${slug}.json`

const ready = (page) => page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

async function openBoard(page, slug) {
  await page.addInitScript(giveThePageAPicture)
  await page.goto(`/project/${slug}`)
  await ready(page)
  await page.waitForFunction(() => Boolean(window.__canvasStore))
}

/** Lets the page draw a test picture: a coloured field with a dark band, `w` by `h`. */
function giveThePageAPicture() {
  window.__drawTestPicture = ({ w, h, colour }) => {
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const g = canvas.getContext('2d')
    g.fillStyle = colour
    g.fillRect(0, 0, w, h)
    g.fillStyle = '#1d1d1f'
    g.fillRect(0, Math.round(h / 3), w, Math.round(h / 6))
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  }
}

const imagesOn = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes)
  .filter((shape) => shape.type === 'image')
  .map((shape) => ({ id: shape.id, src: shape.props.src, naturalW: shape.props.naturalW, naturalH: shape.props.naturalH })))

/** The picture shows: its element has painted, from a bitmap of the right size. */
async function expectPictureShows(page, id, w, h) {
  const face = page.locator(`[data-id="${id}"] .nce-image[data-nce-image-ready="1"]`)
  await expect(face).toBeVisible({ timeout: 15_000 })
  const painted = await face.locator('img').first().evaluate((img) => ({ w: img.naturalWidth, h: img.naturalHeight }))
  expect(painted).toEqual({ w, h })
}

/**
 * The board's file in the folder names one picture, and that picture's own
 * file is in the folder's assets. Returns the picture's hash.
 */
async function expectInTheFolder(slug) {
  let hash = null
  await expect.poll(async () => {
    try {
      const board = JSON.parse(await readFile(boardFile(slug), 'utf8'))
      const pictures = Object.values(board.shapes || {}).filter((s) => s.type === 'image')
      const src = pictures.length === 1 ? pictures[0].props?.src : null
      hash = typeof src === 'string' && src.startsWith('a6-asset://') ? src.slice('a6-asset://'.length) : null
      return hash
    } catch {
      return null
    }
  }, { message: "the board's file names the picture's file in the folder", timeout: 20_000 }).not.toBeNull()
  const names = (await readdir(`${VAULT}/assets`)).filter((n) => n.startsWith(`${hash}.`))
  expect(names, "the picture's file is in the folder's assets").toHaveLength(1)
  expect((await stat(`${VAULT}/assets/${names[0]}`)).size).toBeGreaterThan(0)
  return hash
}

/** A second browser with empty storage opens the board and the picture shows. */
async function expectShownInAFreshBrowser(browser, slug, hash, w, h) {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await openBoard(page, slug)
    const pictures = await imagesOn(page)
    expect(pictures).toHaveLength(1)
    expect(pictures[0].src).toContain(hash)
    expect([pictures[0].naturalW, pictures[0].naturalH]).toEqual([w, h])
    await expectPictureShows(page, pictures[0].id, w, h)
  } finally {
    await context.close()
  }
}

test('A picture dropped on the board lands, shows, and is in the folder', async ({ page, browser }) => {
  test.setTimeout(120_000)
  const slug = `picture-drop-${Date.now()}`
  await openBoard(page, slug)
  expect(await imagesOn(page)).toEqual([])

  // Drop a 240 by 160 picture file on the board.
  await page.evaluate(async () => {
    const blob = await window.__drawTestPicture({ w: 240, h: 160, colour: '#f0a020' })
    const data = new DataTransfer()
    data.items.add(new File([blob], 'Poster sketch.png', { type: 'image/png' }))
    const target = document.querySelector('.nce-view')
    const rect = target.getBoundingClientRect()
    const at = { clientX: rect.left + 400, clientY: rect.top + 300 }
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data, ...at }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data, ...at }))
  })

  // It lands: one picture, at its own size.
  await expect.poll(async () => (await imagesOn(page)).length, { timeout: 10_000 }).toBe(1)
  const [dropped] = await imagesOn(page)
  expect([dropped.naturalW, dropped.naturalH]).toEqual([240, 160])

  // It shows.
  await expectPictureShows(page, dropped.id, 240, 160)
  await page.screenshot({ path: 'test-results/picture-drop.png' })

  // It is in the folder.
  const hash = await expectInTheFolder(slug)
  await expectShownInAFreshBrowser(browser, slug, hash, 240, 160)
})

test('A picture pasted from the clipboard lands, shows, and is in the folder', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL })
  const slug = `picture-paste-${Date.now()}`
  await openBoard(page, slug)
  expect(await imagesOn(page)).toEqual([])

  // Put a 200 by 120 picture on the clipboard, as copying it from another app would.
  await page.evaluate(async () => {
    const blob = await window.__drawTestPicture({ w: 200, h: 120, colour: '#2a9d8f' })
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
  })

  // Paste it on the board.
  const view = page.locator('.nce-view')
  const box = await view.boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.keyboard.press('ControlOrMeta+v')

  // It lands: one picture, at its own size.
  await expect.poll(async () => (await imagesOn(page)).length, { timeout: 10_000 }).toBe(1)
  const [pasted] = await imagesOn(page)
  expect([pasted.naturalW, pasted.naturalH]).toEqual([200, 120])

  // It shows.
  await expectPictureShows(page, pasted.id, 200, 120)
  await page.screenshot({ path: 'test-results/picture-paste.png' })

  // It is in the folder.
  const hash = await expectInTheFolder(slug)
  await expectShownInAFreshBrowser(browser, slug, hash, 200, 120)
})
