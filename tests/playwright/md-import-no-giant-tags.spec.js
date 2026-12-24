/**
 * A dropped .md file with entity-escaped comments (&lt;!-- ... &#39; ... --&gt;)
 * or multiple "#" characters must not turn the bottom of the document into
 * giant uneditable tag pills that squeeze out the scrollable body.
 *
 * Also covers legacy persisted documents that already carry corrupted props.tags.
 *
 * Route: /canvas-bench (native canvas).
 */
import { expect, test } from '@playwright/test'

const ESCAPED_COMMENT_MD = [
  '&lt;!--',
  'EM PROMPT · v2.1 draft · 2026-11-21 · owner Espen',
  '- Each section&#39;s note says: its job, the policy principle it serves (docs/EM_POLICY.md).',
  '- Marked NEW: a rule that isn&#39;t in today&#39;s prompt.',
  '- House rules: one name for the person (&quot;they&quot;).',
  '--&gt;',
  '## Who you are',
  '',
  'You are {{name}}, A6\'s thinking partner. See #357 and #359 for history.',
  '',
  'You move their thinking forward through talk, and you change the board when they want that.',
  '',
  '- **The studio manager**, when they are running the work.',
  '- **The creative partner**, when they are exploring or making something.',
].join('\n')

test('dropped .md with entity-escaped comments stays scrollable with no giant tag footer', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
  await page.goto(`/canvas-bench?test=1&canvasId=md-no-giant-tags-${Date.now()}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20000 })
  await page.waitForFunction(() => window.__canvasStore)

  await page.evaluate((text) => {
    const target = document.querySelector('.nce-view')
    const data = new DataTransfer()
    data.items.add(new File([text], 'em_prompt_v2_1_draft (1).md', { type: 'text/markdown' }))
    const rect = target.getBoundingClientRect()
    target.dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, dataTransfer: data,
      clientX: rect.left + 220, clientY: rect.top + 180,
    }))
  }, ESCAPED_COMMENT_MD)

  const docHandle = await page.waitForFunction(() => Object.values(window.__canvasStore().shapes)
    .find((s) => s.type === 'document' && s.props?.title === 'em_prompt_v2_1_draft (1)') || null)
  const docShape = await docHandle.jsonValue()
  expect(docShape.props.content).toContain('<h2>Who you are</h2>')
  expect(docShape.props.content).not.toContain('EM PROMPT')
  expect(docShape.props.content).not.toContain('#39;')

  // Enter edit mode and make an edit so TipTap onUpdate runs extractDocumentTags.
  await page.evaluate((id) => window.__canvasStore().setEditingId(id), docShape.id)
  const editor = page.locator(`.nce-shape[data-id="${docShape.id}"] .ProseMirror`)
  await expect(editor).toHaveAttribute('contenteditable', 'true')
  await editor.click()
  await page.keyboard.type(' ')

  const docEl = page.locator(`.nce-shape[data-id="${docShape.id}"] .nce-document`)
  await expect(docEl.locator('.nce-document__tag')).toHaveCount(0)

  const heights = await docEl.evaluate((el) => {
    const scrollWrap = el.querySelector('.nce-document__scroll-wrap')
    return {
      docHeight: el.getBoundingClientRect().height,
      scrollHeight: scrollWrap?.getBoundingClientRect().height || 0,
    }
  })
  expect(heights.scrollHeight).toBeGreaterThanOrEqual(heights.docHeight - 4)
})

test('legacy document with corrupted props.tags hides garbage pills and keeps full scroll height', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
  await page.goto(`/canvas-bench?test=1&canvasId=legacy-corrupt-tags-${Date.now()}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20000 })
  await page.waitForFunction(() => window.__canvasStore)

  const shapeId = await page.evaluate(() => {
    return window.__canvasStore().addShape({
      type: 'document',
      x: 200,
      y: 120,
      w: 440,
      h: 520,
      props: {
        title: 'Legacy Doc',
        content: '<h2>Who you are</h2><p>Body paragraph with real content.</p>',
        tags: [
          '39;s note says: its job, the policy principle it serves (docs/EM_POLICY.md),and why any non-obvious rule is there',
          '39;t in today&',
          '39;s prompt says, in fewer and plainer words.The lines cut or merged, and why, are listed at the very end.',
        ],
      },
    })
  })

  const docEl = page.locator(`.nce-shape[data-id="${shapeId}"] .nce-document`)
  await expect(docEl).toBeVisible()
  await expect(docEl.locator('.nce-document__tag')).toHaveCount(0)
  await expect(docEl.locator('.nce-document__tags')).toHaveCount(0)

  const heights = await docEl.evaluate((el) => {
    const scrollWrap = el.querySelector('.nce-document__scroll-wrap')
    return {
      docHeight: el.getBoundingClientRect().height,
      scrollHeight: scrollWrap?.getBoundingClientRect().height || 0,
    }
  })
  expect(heights.scrollHeight).toBeGreaterThanOrEqual(heights.docHeight - 4)
})
