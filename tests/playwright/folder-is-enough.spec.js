/**
 * If you have the folder and its files, you have A6.
 *
 * A6 keeps a second store beside your folder, in the operating system's
 * app-data area: an index that makes things fast. It is a convenience, never
 * the only copy. Delete it, and the next start builds it again from your
 * folder: your boards are listed, they open, and what was on them is there.
 *
 * This spec runs a runtime of its own so that it can stop it and delete its
 * app data without disturbing the other specs. Every look at the app is from
 * a browser with empty storage, so nothing can come from the window's memory.
 */
import { test, expect } from '@playwright/test'
import { readdir, rm } from 'node:fs/promises'
import { startOwnRuntime } from './helpers/ownRuntime.js'

const PORT = Number(process.env.A6_PORT || 7390) + 22

let runtime
test.beforeAll(async () => { runtime = await startOwnRuntime(PORT) })
test.afterAll(async () => { await runtime?.remove() })

const ready = (page) => page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

const notesOn = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes)
  .filter((shape) => shape.type === 'note').map((shape) => shape.props.content).sort())

/** Open a path in a browser that remembers nothing, and hand the page to `look`. */
async function inAFreshBrowser(browser, path, look) {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.goto(`${runtime.baseUrl}${path}`)
    return await look(page)
  } finally {
    await context.close()
  }
}

const notesInTheFolder = (browser, path) => inAFreshBrowser(browser, path, async (page) => {
  await ready(page)
  return notesOn(page)
})

test('With the app data deleted, A6 starts from the folder alone and your boards are there', async ({ page, browser }) => {
  test.setTimeout(180_000)
  const stamp = Date.now()
  const plan = `/project/launch-plan-${stamp}`
  const ideas = `/project/poster-ideas-${stamp}`

  // Two boards with something on each, saved the ordinary way.
  for (const [path, id, text] of [[plan, 'p1', 'Book the venue'], [ideas, 'i1', 'Blue on cream']]) {
    await page.goto(`${runtime.baseUrl}${path}`)
    await ready(page)
    await page.evaluate(({ id, text }) => {
      window.__canvasStore().addShape({ id, type: 'note', x: 120, y: 120, w: 200, h: 200, props: { content: text, variant: 'sticky', color: 'yellow' } })
    }, { id, text })
    await expect.poll(() => notesInTheFolder(browser, path), { timeout: 20_000 }).toEqual([text])
  }
  await page.close()

  // Stop A6 and delete everything it keeps outside the folder.
  await runtime.stop()
  expect((await readdir(runtime.appData)).length, 'there was app data to delete').toBeGreaterThan(0)
  await rm(runtime.appData, { recursive: true, force: true })

  // Start again. Only the folder is left.
  await runtime.start()

  // Each board opens with what was on it.
  expect(await notesInTheFolder(browser, plan)).toEqual(['Book the venue'])
  expect(await notesInTheFolder(browser, ideas)).toEqual(['Blue on cream'])

  // And the list Home draws its boards from has both, with the words that are on them.
  const res = await fetch(`${runtime.baseUrl}/api/home`)
  expect(res.status).toBe(200)
  const home = JSON.stringify(await res.json())
  expect(home).toContain('Book the venue')
  expect(home).toContain('Blue on cream')
})
