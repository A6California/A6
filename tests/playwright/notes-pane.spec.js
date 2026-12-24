import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { freshDailyDate } from './helpers/freshDaily.js'

const VAULT = process.env.A6_TEST_VAULT || './tmp-vault'

// A fresh daily board per test: the journal is saved with the board, and the vault is shared by the whole run.
let DATE
let BOARD

async function boardShapes(request) {
  const data = await request.get(`/api/canvas/load?canvasId=${BOARD}`).then((r) => r.json())
  return Object.values(data?.snapshot?.shapes || {})
}

// Click into a line of the editor and wait until ProseMirror has the caret there.
async function caretInto(page, line, text) {
  await line.click()
  await expect.poll(() => page.evaluate(() => document.querySelector('.notes-editor').editor.state.selection.$from.parent.textContent)).toBe(text)
  await page.keyboard.press('End')
}

async function addShapes(page, shapes) {
  await page.evaluate((list) => {
    const store = window.__canvasStore()
    for (const shape of list) store.addShape(shape)
  }, shapes)
}

const journalId = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes).find((s) => s.meta?.a6Kind === 'board-journal')?.id)

// Placed with Em's document gap from `otherId`, and inside the canvas once the camera settles.
async function expectClearAndInView(page, id, otherId) {
  const gapTo = () => page.evaluate(([a, b]) => {
    const { shapes } = window.__canvasStore()
    const [p, q] = [shapes[a], shapes[b]]
    return Math.max(q.x - (p.x + p.w), p.x - (q.x + q.w), q.y - (p.y + p.h), p.y - (q.y + q.h))
  }, [id, otherId])
  expect(await gapTo()).toBeGreaterThanOrEqual(48)
  const canvas = await page.locator('.nce-root').boundingBox()
  await expect.poll(async () => {
    const box = await page.locator(`.nce-shape[data-id="${id}"]`).boundingBox()
    return box && box.x >= canvas.x && box.y >= canvas.y && box.x + box.width <= canvas.x + canvas.width + 1 && box.y + box.height <= canvas.y + canvas.height + 1
  }).toBe(true)
}

const STICKY = { id: 'sticky-groceries', type: 'note', x: 120, y: 160, w: 200, h: 200, props: { variant: 'sticky', content: 'Groceries\n- oat milk' } }
const DOC = { id: 'doc-plan', type: 'document', x: 380, y: 140, w: 360, h: 420, props: { title: 'Launch plan', content: '<p>Ship on Friday.</p>' } }

test.describe('notes pane', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    DATE = freshDailyDate(testInfo)
    BOARD = `daily-${DATE}`
    await page.addInitScript(() => {
      if (sessionStorage.getItem('notes-spec-init')) return
      sessionStorage.setItem('notes-spec-init', '1')
      localStorage.removeItem('a6:notes-pane')
      localStorage.removeItem('a6:notes-pane-width')
    })
  })

  test('opens on the board journal, brings older notes in, and keeps it off the canvas', async ({ page, request }) => {
    await mkdir(join(VAULT, 'notes'), { recursive: true })
    await writeFile(join(VAULT, 'notes', `${BOARD}.md`), '# Trip\n- [ ] flights\n', 'utf8')
    await page.goto(`/canvas/${DATE}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]')
    await page.getByTestId('notes-toggle').click()
    await page.getByTestId('em-toggle').click()

    const pane = page.getByTestId('notes-pane')
    await expect(page.getByTestId('notes-title')).toHaveText('Board journal')
    const editor = page.getByTestId('notes-editor')
    await expect(editor.locator('h1')).toHaveText('Trip')
    await expect(editor.locator('li.task-item p')).toHaveText('flights')
    await expect(editor).toHaveCSS('font-family', 'Inter, sans-serif')

    // Docked between the canvas and Em.
    const frame = await page.locator('.app-layout').boundingBox()
    const canvas = await page.locator('.nce-root').boundingBox()
    const notes = await pane.boundingBox()
    const em = await page.getByTestId('em-panel').boundingBox()
    expect(notes.width).toBe(420)
    expect(canvas.x + canvas.width).toBeCloseTo(notes.x, 0)
    expect(notes.x + notes.width).toBeCloseTo(em.x, 0)
    expect(em.x + em.width).toBe(frame.width)

    // Markdown shortcuts, and typing never reaches canvas shortcuts (n = note…).
    await caretInto(page, editor.locator('li.task-item p'), 'flights')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('## Friday')
    await page.keyboard.press('Enter')
    await page.keyboard.type('nvt')
    await expect(editor.locator('h2')).toHaveText('Friday')
    await expect(editor.locator('p').last()).toHaveText('nvt')
    await page.keyboard.press('Enter')
    await page.keyboard.type('- [ ] call Sam')
    await expect(editor.locator('li.task-item p').last()).toHaveText('call Sam')
    await expect(editor.locator('li.task-item')).toHaveCount(2)
    expect(await page.evaluate(() => Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'note').length)).toBe(0)
    await expect(page.locator('.nce-shape')).toHaveCount(0)

    await expect.poll(async () => {
      const journal = (await boardShapes(request)).find((s) => s.meta?.a6Kind === 'board-journal')
      return journal ? `${journal.pageId} ${journal.props.content}` : ''
    }, { timeout: 15_000 }).toMatch(/^a6-hidden .*<h2>Friday<\/h2><p>nvt<\/p>/)

    await page.reload()
    await expect(page.getByTestId('notes-editor').locator('h2')).toHaveText('Friday')
  })

  test('lists the board\'s written shapes, searches and filters them, and shows one on the board', async ({ page }) => {
    await page.goto(`/canvas/${DATE}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]')
    await addShapes(page, [STICKY, DOC])
    await page.getByTestId('notes-toggle').click()
    await page.getByTestId('notes-home').click()

    const list = page.getByTestId('notes-list')
    await expect(page.getByTestId('notes-row-journal')).toBeVisible()
    await expect(list.getByTestId('notes-row')).toHaveText([/^DocLaunch planShip on Friday\.$/, /^StickyGroceries- oat milk$/])
    await page.getByTestId('notes-search').fill('friday')
    await expect(list.getByTestId('notes-row')).toHaveText([/Launch plan/])
    await page.getByTestId('notes-search').fill('')
    await page.getByTestId('notes-filter-sticky').click()
    await expect(list.getByTestId('notes-row')).toHaveText([/Groceries/])
    await expect(page.getByTestId('notes-row-journal')).toHaveCount(0)
    await page.getByTestId('notes-filter-all').click()

    const docRow = list.locator('[data-shape-id="doc-plan"]').locator('..')
    await docRow.hover()
    await docRow.getByTestId('notes-row-show').click()
    expect(await page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['doc-plan'])

    await list.locator('[data-shape-id="sticky-groceries"]').click()
    await expect(page.getByTestId('notes-title')).toHaveText('Groceries')
    const editor = page.getByTestId('notes-editor')
    await caretInto(page, editor.locator('li p'), 'oat milk')
    await page.keyboard.type(' and eggs')
    await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['sticky-groceries'].props.content)).toContain('oat milk and eggs')
    await expect(page.locator('.nce-shape[data-id="sticky-groceries"]')).toContainText('oat milk and eggs')
  })

  test('opens a shape from the right-click menu or ⌘J, never from a plain click', async ({ page }) => {
    await page.goto(`/canvas/${DATE}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]')
    await addShapes(page, [DOC])
    await page.getByTestId('notes-toggle').click()
    await expect(page.getByTestId('notes-title')).toHaveText('Board journal')

    const box = await page.locator('.nce-shape[data-id="doc-plan"]').boundingBox()
    const center = [box.x + box.width / 2, box.y + box.height / 2]
    await page.mouse.click(...center)
    expect(await page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['doc-plan'])
    await expect(page.getByTestId('notes-title')).toHaveText('Board journal')

    await page.mouse.click(...center, { button: 'right' })
    const item = page.getByTestId('nce-ctx-open-in-notes')
    await expect(item).toContainText('Open in notes')
    await expect(item).toContainText('⌘J')
    await expect(page.locator('.nce-context-menu__item').first()).toHaveAttribute('data-testid', 'nce-ctx-open-in-notes')
    await item.click()
    await expect(page.getByTestId('notes-title')).toHaveText('Launch plan')
    await expect(page.getByTestId('notes-editor')).toContainText('Ship on Friday.')

    // Right-clicking a shape outside the selection opens that shape, not the selected one.
    await addShapes(page, [STICKY])
    await page.evaluate(() => window.__canvasStore().setSelection(['doc-plan']))
    const sticky = await page.locator('.nce-shape[data-id="sticky-groceries"]').boundingBox()
    await page.mouse.click(sticky.x + sticky.width / 2, sticky.y + sticky.height / 2, { button: 'right' })
    await page.getByTestId('nce-ctx-open-in-notes').click()
    await expect(page.getByTestId('notes-title')).toHaveText('Groceries')
    expect(await page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['sticky-groceries'])

    // With the pane open, ⌘J on a newly selected shape switches in one press; on the same one it closes.
    await page.mouse.click(...center)
    await page.keyboard.press('Control+j')
    await expect(page.getByTestId('notes-title')).toHaveText('Launch plan')
    await page.keyboard.press('Control+j')
    await expect(page.getByTestId('notes-pane')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.locator('.nce-shape[data-id="sticky-groceries"]').click()
    expect(await page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['sticky-groceries'])
    await page.keyboard.press('Control+j')
    await expect(page.getByTestId('notes-title')).toHaveText('Groceries')

    // From inside the pane, ⌘J hides it.
    await page.getByTestId('notes-editor').click()
    await page.keyboard.press('Control+j')
    await expect(page.getByTestId('notes-pane')).toHaveCount(0)
    await page.evaluate(() => window.__canvasStore().setSelection([]))
    await page.mouse.click(...center)
    expect(await page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['doc-plan'])
    await page.keyboard.press('Control+j')
    await expect(page.getByTestId('notes-title')).toHaveText('Launch plan')
  })

  test('pins the journal to the board clear of other shapes, and unpins it', async ({ page }) => {
    await page.goto(`/canvas/${DATE}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]')
    await page.getByTestId('notes-toggle').click()
    await expect(page.getByTestId('notes-title')).toHaveText('Board journal')
    await expect(page.locator('.nce-shape')).toHaveCount(0)
    await page.evaluate(() => {
      const store = window.__canvasStore()
      const root = document.querySelector('.nce-root')
      const c = store.getViewportCenter(root.clientWidth, root.clientHeight)
      store.addShape({ id: 'doc-middle', type: 'document', x: c.x - 220, y: c.y - 300, w: 440, h: 600, props: { title: 'In the middle', content: '<p>x</p>' } })
    })
    await page.getByTestId('notes-more').click()
    await page.getByRole('menuitem', { name: 'Pin to board' }).click()
    await expect(page.locator('.nce-shape')).toHaveCount(2)
    await expectClearAndInView(page, await journalId(page), 'doc-middle')
    await page.getByTestId('notes-more').click()
    await page.getByRole('menuitem', { name: 'Unpin' }).click()
    await expect(page.locator('.nce-shape')).toHaveCount(1)
  })

  test('a new doc lands clear of what is in the middle of the view', async ({ page }) => {
    await page.goto(`/canvas/${DATE}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]')
    await page.evaluate(() => {
      const store = window.__canvasStore()
      const root = document.querySelector('.nce-root')
      const c = store.getViewportCenter(root.clientWidth, root.clientHeight)
      store.addShape({ id: 'doc-middle', type: 'document', x: c.x - 300, y: c.y - 250, w: 600, h: 500, props: { title: 'In the middle', content: '<p>x</p>' } })
    })
    await page.keyboard.press('Control+Shift+n')
    await expect(page.locator('.nce-shape')).toHaveCount(2)
    const id = await page.evaluate(() => [...window.__canvasStore().selectedIds][0])
    await expectClearAndInView(page, id, 'doc-middle')
  })

  test('formats from the toolbar like the canvas doc toolbar', async ({ page }) => {
    await page.goto(`/canvas/${DATE}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]')
    await addShapes(page, [DOC])
    await page.evaluate(() => window.__canvasStore().setSelection(['doc-plan']))
    await page.keyboard.press('Control+j')
    const editor = page.getByTestId('notes-editor')
    const tool = (name) => page.getByTestId(`notes-tool-${name}`)
    await expect(page.getByTestId('notes-toolbar').getByRole('button')).toHaveCount(11)

    await caretInto(page, editor.locator('p'), 'Ship on Friday.')
    await page.keyboard.press('Shift+Home')
    await tool('bold').click()
    await expect(editor.locator('strong')).toHaveText('Ship on Friday.')
    await expect(tool('bold')).toHaveAttribute('aria-pressed', 'true')
    await tool('h2').click()
    await expect(editor.locator('h2')).toHaveText('Ship on Friday.')
    await expect(tool('h2')).toHaveAttribute('aria-pressed', 'true')
    await tool('h2').click()
    await tool('bullets').click()
    await expect(editor.locator('ul:not([data-type]) li')).toHaveText('Ship on Friday.')
    await tool('todo').click()
    await expect(editor.locator('li.task-item p')).toHaveText('Ship on Friday.')
    await expect(tool('todo')).toHaveAttribute('aria-pressed', 'true')
    await expect(tool('bullets')).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['doc-plan'].props.content))
      .toContain('data-type="taskList"')
  })

  test('does not light the heading button when the caret has left the notes', async ({ page }) => {
    await page.goto(`/canvas/${DATE}`)
    await page.waitForSelector('.nce-root')
    await addShapes(page, [{ ...DOC, props: { title: 'Launch plan', content: '<h1>Launch plan</h1><p>Ship on Friday.</p>' } }])
    await page.evaluate(() => window.__canvasStore().setSelection(['doc-plan']))
    await page.keyboard.press('Control+j')
    const editor = page.getByTestId('notes-editor')
    const h1 = page.getByTestId('notes-tool-h1')
    await caretInto(page, editor.locator('h1'), 'Launch plan')
    await expect(h1).toHaveAttribute('aria-pressed', 'true')
    await page.locator('.nce-root').click({ position: { x: 5, y: 5 } })
    await expect(editor).not.toBeFocused()
    await expect(h1).toHaveAttribute('aria-pressed', 'false')
  })

  test('switches sides, goes to focus and back, and makes a new doc', async ({ page }) => {
    await page.goto(`/canvas/${DATE}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]')
    await page.getByTestId('notes-toggle').click()
    const pane = page.getByTestId('notes-pane')

    await page.keyboard.press('Control+Alt+j')
    await expect(pane).toHaveAttribute('data-side', 'left')
    const canvasBox = await page.locator('.nce-root').boundingBox()
    expect((await pane.boundingBox()).x + 420).toBeCloseTo(canvasBox.x, 0)
    await page.reload()
    await expect(page.getByTestId('notes-pane')).toHaveAttribute('data-side', 'left')
    await page.getByTestId('notes-side').click()
    await expect(pane).toHaveAttribute('data-side', 'right')

    const cameraBefore = await page.evaluate(() => JSON.stringify(window.__canvasStore().camera))
    await page.keyboard.press('Control+Shift+j')
    await expect(pane).toHaveClass(/is-focus/)
    await expect(page.locator('.nce-view')).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(pane).not.toHaveClass(/is-focus/)
    await expect(page.locator('.nce-view')).toBeVisible()
    expect(await page.evaluate(() => JSON.stringify(window.__canvasStore().camera))).toBe(cameraBefore)

    await page.getByTestId('notes-home').click()
    await page.getByTestId('notes-new-doc').click()
    await expect(page.locator('.nce-shape')).toHaveCount(1)
    const editor = page.getByTestId('notes-editor')
    await editor.click()
    await page.keyboard.type('# Draft')
    await expect(page.getByTestId('notes-title')).toHaveText('Draft')
  })

  test('a new note is sans and sets its type on the design tokens; a chosen font stays', async ({ page }) => {
    await page.goto(`/canvas/${DATE}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]')
    // Shift+Ctrl+N is ignored until the board has finished loading.
    await page.waitForSelector('[data-board-ready="true"]')
    await page.keyboard.press('Control+Shift+n')
    const editor = page.getByTestId('notes-editor')
    await editor.click()
    await page.keyboard.type('# Plan')
    await page.keyboard.press('Enter')
    await page.keyboard.type('First paragraph.')
    await page.keyboard.press('Enter')
    await page.keyboard.type('## Week')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Second paragraph.')
    const id = await page.evaluate(() => [...window.__canvasStore().selectedIds][0])
    expect(await page.evaluate((shapeId) => window.__canvasStore().shapes[shapeId].props.fontFamily, id)).toBe('sans')

    // What a token resolves to, read off a probe in the pane so calc() and var() resolve the same way.
    const token = (styles) => page.evaluate((s) => {
      const probe = document.createElement('div')
      probe.style.fontSize = 'var(--writing-size)'
      Object.assign(probe.style, s)
      document.querySelector('.notes-pane__editor').appendChild(probe)
      const cs = getComputedStyle(probe)
      const out = Object.fromEntries(Object.keys(s).map((k) => [k, cs[k]]))
      probe.remove()
      return out
    }, styles)
    const css = (locator, props) => locator.evaluate((el, p) => Object.fromEntries(p.map((k) => [k, getComputedStyle(el)[k]])), props)

    expect(await css(editor, ['fontFamily', 'fontSize', 'lineHeight', 'paddingTop', 'paddingLeft', 'maxWidth'])).toEqual(await token({
      fontFamily: 'var(--font-ui)', fontSize: 'var(--writing-size)', lineHeight: 'var(--writing-leading)',
      paddingTop: 'var(--space-5)', paddingLeft: 'var(--space-5)', maxWidth: 'calc(var(--writing-measure) + 2 * var(--space-5))',
    }))
    expect(await css(editor.locator('h1'), ['fontSize', 'lineHeight', 'fontWeight', 'marginTop', 'marginBottom'])).toEqual({
      ...(await token({ fontSize: 'var(--text-xl)', lineHeight: 'var(--leading-xl)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)' })),
      marginTop: '0px',
    })
    expect(await css(editor.locator('h2'), ['fontSize', 'lineHeight', 'marginTop'])).toEqual(
      await token({ fontSize: 'var(--text-lg)', lineHeight: 'var(--leading-lg)', marginTop: 'var(--space-6)' }))
    expect(await css(editor.locator('p').first(), ['marginTop', 'marginBottom'])).toEqual(
      await token({ marginTop: 'var(--space-3)', marginBottom: 'var(--space-3)' }))
    expect(await css(editor.locator('p').last(), ['marginBottom'])).toEqual({ marginBottom: '0px' })
    expect(await editor.locator('p').first().evaluate((el) => getComputedStyle(el, '::selection').backgroundColor))
      .toBe((await token({ backgroundColor: 'var(--selection-note-bg)' })).backgroundColor)
    // The crumb's text and the note's text share one left edge.
    const crumbText = await page.getByTestId('notes-home').evaluate((el) => el.getBoundingClientRect().x + parseFloat(getComputedStyle(el).paddingLeft))
    expect((await editor.locator('h1').boundingBox()).x).toBeCloseTo(crumbText, 0)

    // The switch sets serif on the note, in the pane and on the board.
    const font = page.getByTestId('notes-tool-font')
    await expect(font).toHaveAttribute('aria-pressed', 'false')
    await font.click()
    await expect(font).toHaveAttribute('aria-pressed', 'true')
    expect(await css(editor, ['fontFamily'])).toEqual(await token({ fontFamily: 'var(--font-content)' }))
    await expect.poll(() => page.evaluate((shapeId) => window.__canvasStore().shapes[shapeId].props.fontFamily, id)).toBe('serif')
    await expect(page.locator(`.nce-shape[data-id="${id}"] .nce-document__content`).first()).toHaveCSS('font-family', /^Georgia/)

    // Notes that already chose a font, and older journals, keep theirs.
    await addShapes(page, [
      { id: 'card-serif', type: 'note', x: 900, y: 100, w: 240, h: 160, props: { variant: 'card', fontFamily: 'serif', content: 'Chosen serif' } },
      { id: 'old-journal', type: 'document', pageId: 'a6-hidden', x: 0, y: 0, w: 440, h: 600, props: { title: 'Board journal', content: '<p>Old notes</p>' }, meta: { a6Kind: 'board-journal' } },
    ])
    await page.getByTestId('notes-home').click()
    await page.getByTestId('notes-list').locator('[data-shape-id="card-serif"]').click()
    await expect(page.getByTestId('notes-title')).toHaveText('Chosen serif')
    await expect(page.getByTestId('notes-editor')).toHaveCSS('font-family', /^Georgia/)
    await page.getByTestId('notes-home').click()
    await page.getByTestId('notes-row-journal').click()
    await expect(page.getByTestId('notes-editor')).toContainText('Old notes')
    await expect(page.getByTestId('notes-editor')).toHaveCSS('font-family', /^Georgia/)
  })

  test('resizes like a pane and remembers the width', async ({ page }) => {
    await page.goto(`/canvas/${DATE}`)
    await page.getByTestId('notes-toggle').click()
    const handle = page.getByTestId('notes-resize-handle')
    const box = await handle.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + 200)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 - 120, box.y + 200, { steps: 6 })
    await page.mouse.up()
    await expect.poll(async () => (await page.getByTestId('notes-pane').boundingBox()).width).toBe(540)
    await page.reload()
    await expect.poll(async () => (await page.getByTestId('notes-pane').boundingBox()).width).toBe(540)
    await page.getByTestId('notes-resize-handle').dblclick()
    await expect.poll(async () => (await page.getByTestId('notes-pane').boundingBox()).width).toBe(420)
  })
})
