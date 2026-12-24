import { expect, test } from '@playwright/test'
import { PNG } from 'pngjs'
import { proofPath } from './helpers/proof.js'

/**
 * A picture from another site in an Em reply is a link, not a loaded image.
 *
 * Loading it would send a request the moment the reply shows, and its address
 * can carry board text out (a page Em read can ask for exactly that reply).
 * A picture from the vault still shows. The stream is scripted; the panel is real.
 */

const REMOTE = 'https://pictures.example/chart.png?d=text-from-the-board'
/** A plain coloured picture, big enough to see in the reply. */
function picture([r, g, b]) {
  const png = new PNG({ width: 240, height: 120 })
  for (let i = 0; i < png.data.length; i += 4) png.data.set([r, g, b, 255], i)
  return PNG.sync.write(png)
}
const REMOTE_PICTURE = picture([214, 76, 60])
const VAULT_PICTURE = picture([72, 132, 196])

async function scriptEm(page) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const realFetch = window.fetch.bind(window)
    const encoder = new TextEncoder()
    window.__emTurns = []
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/muse/v2')) return realFetch(input, init)
      let controller
      const stream = new ReadableStream({ start(c) { controller = c } })
      window.__emTurns.push({
        push(event) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)) },
        end() { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close() },
      })
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))
}

test('a picture from another site in an Em reply is a link and is never fetched', async ({ page }) => {
  const fetched = []
  await page.route('https://pictures.example/**', (route) => {
    fetched.push(route.request().url())
    return route.fulfill({ status: 200, contentType: 'image/png', body: REMOTE_PICTURE })
  })
  await scriptEm(page)
  await page.goto(`/project/reply-picture-${Date.now().toString(36)}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

  // A picture in the vault, for the half that must keep working.
  const stored = await page.request.post('/api/images/upload', { data: { fileData: `data:image/png;base64,${VAULT_PICTURE.toString('base64')}` } })
  const { hash } = await stored.json()

  if (!(await page.getByTestId('em-input').isVisible())) await page.getByTestId('em-toggle').click()
  await page.getByTestId('em-input').fill('Show me the chart')
  await page.getByTestId('em-input').press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)
  await page.evaluate(([remote, local]) => {
    const turn = window.__emTurns.at(-1)
    turn.push({ type: 'content', content: `Here is the chart:\n\n![Quarterly chart](${remote})\n\nAnd the one from your vault:\n\n![Vault picture](/a6-asset/${local})` })
    turn.push({ type: 'done', toolsUsed: [] })
    turn.end()
  }, [REMOTE, hash])

  const reply = page.getByTestId('em-message-assistant')
  await expect(reply).toContainText('Here is the chart')
  // The other site's picture is a link with its caption; clicking is the person's choice.
  const link = reply.getByRole('link', { name: 'Quarterly chart' })
  await expect(link).toHaveAttribute('href', REMOTE)
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(reply.locator(`img[src="${REMOTE}"]`)).toHaveCount(0)
  // The vault's picture still shows.
  await expect(reply.locator(`img[src="/a6-asset/${hash}"]`)).toHaveCount(1)
  await reply.screenshot({ path: proofPath('em-reply-picture-link.png') })
  expect(fetched).toEqual([])
})
