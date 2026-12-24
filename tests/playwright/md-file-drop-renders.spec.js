/**
 * A dropped .md file shows as a formatted document: headings as headings,
 * paragraphs kept apart, editor comments hidden. It used to land as one
 * run-on block of "#" signs and "<!-- -->" notes.
 *
 * Route: /canvas-bench (native canvas).
 */
import { expect, test } from '@playwright/test'

const MARKDOWN = [
  '# Who you are',
  '',
  'You are a thinking partner.',
  '',
  '<!-- 2 · NOTE for editors only -->',
  '',
  '## How you talk',
  '',
  '- Warm',
  '- Direct',
].join('\n')

test('a dropped .md file becomes a formatted document', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
  await page.goto(`/canvas-bench?test=1&canvasId=md-drop-${Date.now()}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20000 })
  await page.waitForFunction(() => window.__canvasStore)

  await page.evaluate((text) => {
    const target = document.querySelector('.nce-view')
    const data = new DataTransfer()
    data.items.add(new File([text], 'Em soul.md', { type: 'text/markdown' }))
    const rect = target.getBoundingClientRect()
    target.dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, dataTransfer: data,
      clientX: rect.left + 200, clientY: rect.top + 200,
    }))
  }, MARKDOWN)

  const doc = await page.waitForFunction(() => Object.values(window.__canvasStore().shapes)
    .find((s) => s.type === 'document') || null)
  const props = (await doc.jsonValue()).props
  expect(props.title).toBe('Em soul')
  expect(props.content).toContain('<h1>Who you are</h1>')
  expect(props.content).toContain('<h2>How you talk</h2>')
  expect(props.content).toMatch(/<li>(<p>)?Warm/)
  expect(props.content).not.toContain('NOTE for editors')

  const face = page.locator('.nce-root').getByText('How you talk').first()
  await expect(face).toBeVisible()
  await expect(page.locator('.nce-root').getByText('# Who you are')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/md-file-drop-renders.png' })
})
