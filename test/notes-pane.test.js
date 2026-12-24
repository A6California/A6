import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import {
  HIDDEN_PAGE_ID, JOURNAL_KIND, findJournal, markdownToWrittenHtml, shapeHtml, shapePlain, shapeTitle, writtenFont, writtenKind, writtenProps,
} from '../src/canvas-engine/utils/writtenShapes.js'
import { formatNotesPrompt, notesChangeTool, NOTES_PROMPT_CHARS } from '../src/runtime/notes-prompt.js'
import { buildSystemPromptParts } from '../src/runtime/localPrompt.js'
import { appendToBody, handler as editShapeContent } from '../server/agent-v2/tools/editShapeContent.js'
import { rmTempRoot, tempCtx } from './helpers.js'
import { propsWriteBridge } from './support/oneStepBridge.js'

// The canvas store sizes the viewport from window.
globalThis.window ??= { innerWidth: 1200, innerHeight: 800 }

const { useCanvasStore } = await import('../src/canvas-engine/core/store.js')
const { addToNotes, appendMarkdown, ensureJournal, notesForEm, notesPane, notesShortcut, useNotesPane, writeShapeHtml } = await import('../src/services/notesPane.js')

const canvas = () => useCanvasStore.getState()
const doc = (props = {}, extra = {}) => ({ id: 'doc-1', type: 'document', x: 0, y: 0, w: 400, h: 500, props: { title: 'Plan', content: '<p>Hello</p>', ...props }, ...extra })
const journal = (content) => ({ id: 'journal-1', type: 'document', pageId: HIDDEN_PAGE_ID, props: { title: 'Board journal', content }, meta: { a6Kind: JOURNAL_KIND } })
const sticky = (props = {}) => ({ id: 'sticky-1', type: 'note', x: 0, y: 600, w: 200, h: 200, props: { variant: 'sticky', content: 'Buy milk', ...props } })

describe('written shapes', () => {
  it('knows which shapes hold writing and what to call them', () => {
    expect(writtenKind(doc())).toBe('doc')
    expect(writtenKind(sticky())).toBe('sticky')
    expect(writtenKind({ type: 'note', props: { variant: 'card' } })).toBe('card')
    expect(writtenKind({ type: 'text', props: {} })).toBe('text')
    expect(writtenKind({ type: 'image', props: {} })).toBeNull()
    expect(shapeTitle(doc())).toBe('Plan')
    expect(shapeTitle(doc({ title: '', content: '<h1>Trip</h1><p>x</p>' }))).toBe('Trip')
    expect(shapeTitle(sticky({ content: '\n# Groceries\n- milk' }))).toBe('Groceries')
    expect(shapeTitle({ type: 'document', props: {}, meta: { a6Kind: JOURNAL_KIND } })).toBe('Board journal')
    expect(shapePlain(doc({ content: '<p>a &amp; b</p><ul><li>c</li></ul>' }))).toBe('a & b\nc')
  })

  it('turns markdown into editor HTML with task lists and quotes', () => {
    expect(markdownToWrittenHtml('- [ ] one\n- [x] two')).toBe(
      '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>one</p></li><li data-type="taskItem" data-checked="true"><p>two</p></li></ul>',
    )
    // A list that mixes tasks and bullets stays a bullet list.
    expect(markdownToWrittenHtml('- [ ] a\n- b')).toBe('<ul><li>[ ] a</li><li>b</li></ul>')
    expect(markdownToWrittenHtml('> said')).toBe('<blockquote><p>said</p></blockquote>')
    expect(shapeHtml(sticky({ content: '- [ ] milk' }))).toContain('data-type="taskItem"')
  })

  it('sets a note in the font it chose, else the one it has always shown', () => {
    expect(writtenFont(doc())).toBe('sans')
    expect(writtenFont(doc({ fontFamily: 'serif' }))).toBe('serif')
    expect(writtenFont({ type: 'note', props: { variant: 'card' } })).toBe('sans')
    expect(writtenFont({ type: 'note', props: { variant: 'card', fontFamily: 'mono' } })).toBe('mono')
    expect(writtenFont(sticky())).toBe('serif')
    expect(writtenFont(sticky({ fontFamily: 'sans' }))).toBe('sans')
    expect(writtenFont({ type: 'text', props: {} })).toBe('sans')
    // Older journals were only ever seen in the pane, in Georgia.
    expect(writtenFont(journal(''))).toBe('serif')
    expect(writtenFont(doc({ fontFamily: 'comic' }))).toBe('sans')
  })

  it('stores HTML the way each shape keeps its body', () => {
    expect(writtenProps(doc(), '<p>New</p>')).toEqual({ content: '<p>New</p>' })
    expect(writtenProps(doc({ htmlContent: '<p>old</p>' }), '<p>New</p>')).toEqual({ content: '<p>New</p>', htmlContent: '' })
    const card = writtenProps({ type: 'note', props: { variant: 'card' } }, '<h2>Title</h2><p>Body</p>')
    expect(card).toEqual(expect.objectContaining({ content: 'Title\nBody', htmlContent: '<h2>Title</h2><p>Body</p>' }))
    // A sticky keeps sticky richness: no headings on its face.
    expect(writtenProps(sticky(), '<h2>Title</h2><p>Body</p>').htmlContent || '').not.toContain('<h2>')
  })
})

describe('notes pane store', () => {
  beforeEach(() => {
    canvas().reset?.()
    useCanvasStore.setState({ shapes: {}, selectedIds: new Set(), currentPageId: 'page-1' })
    useNotesPane.setState({ open: false, side: 'right', focus: false, target: 'journal', board: 'project-trip' })
    globalThis.requestAnimationFrame = vi.fn()
  })

  const fakeNotes = (content) => vi.fn(async () => ({ ok: true, json: async () => ({ board: 'project-trip', content }) }))

  it('makes one hidden journal per board and brings the older notes file in', async () => {
    const fetchImpl = fakeNotes('# Trip\n- [ ] flights')
    const [a, b] = await Promise.all([ensureJournal('project-trip', { fetchImpl }), ensureJournal('project-trip', { fetchImpl })])
    expect(a).toBe(b)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const journal = canvas().shapes[a]
    expect(journal).toEqual(expect.objectContaining({ type: 'document', pageId: HIDDEN_PAGE_ID, meta: expect.objectContaining({ a6Kind: JOURNAL_KIND }) }))
    expect(journal.props.content).toContain('<h1>Trip</h1>')
    expect(journal.props.content).toContain('data-type="taskItem"')
    expect(await ensureJournal('project-trip', { fetchImpl })).toBe(a)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('does not make a journal for a board that is not open', async () => {
    expect(await ensureJournal('project-other', { fetchImpl: fakeNotes('x') })).toBeNull()
    useNotesPane.setState({ board: null })
    expect(await ensureJournal('project-trip', { fetchImpl: fakeNotes('x') })).toBeNull()
    expect(findJournal(canvas().shapes)).toBeNull()
  })

  it('pins the journal onto the page and unpins it off again', async () => {
    const id = await ensureJournal('project-trip', { fetchImpl: fakeNotes('') })
    notesPane.setPinned(id, true)
    expect(canvas().shapes[id].pageId).toBe('page-1')
    expect([...canvas().selectedIds]).toEqual([id])
    notesPane.setPinned(id, false)
    expect(canvas().shapes[id].pageId).toBe(HIDDEN_PAGE_ID)
    expect(canvas().selectedIds.size).toBe(0)
  })

  it('edits shapes in place and appends markdown', () => {
    canvas().addShape(doc())
    canvas().addShape(sticky())
    expect(writeShapeHtml('doc-1', '<p>Typed</p>')).toBe('<p>Typed</p>')
    expect(canvas().shapes['doc-1'].props.content).toBe('<p>Typed</p>')
    expect(appendMarkdown('doc-1', '- [ ] call Sam')).toBe(true)
    expect(canvas().shapes['doc-1'].props.content).toMatch(/^<p>Typed<\/p><ul data-type="taskList">/)
    writeShapeHtml('sticky-1', '<p>Buy oat milk</p>')
    expect(canvas().shapes['sticky-1'].props.content).toBe('Buy oat milk')
    expect(appendMarkdown('missing', 'x')).toBe(false)
  })

  it('adds to the open shape, else the journal, and tells Em what is open', async () => {
    canvas().addShape(doc())
    expect(notesForEm()).toEqual({ open: false, openId: null, journalId: null })
    expect(Object.keys(canvas().shapes)).toEqual(['doc-1'])
    const journalId = await ensureJournal('project-trip', { fetchImpl: fakeNotes('') })
    expect(await addToNotes('project-trip', 'From Em')).toBe(true)
    expect(canvas().shapes[journalId].props.content).toContain('From Em')
    expect(useNotesPane.getState()).toEqual(expect.objectContaining({ open: true, target: 'journal' }))

    notesPane.open('doc-1')
    await addToNotes('project-trip', 'Second')
    expect(canvas().shapes['doc-1'].props.content).toContain('Second')
    expect(notesForEm()).toEqual({ open: true, openId: 'doc-1', journalId })
    notesPane.showList()
    expect(notesForEm().openId).toBeNull()
  })

  it('⌘J opens the selected written shape, else the journal', () => {
    canvas().addShape(doc())
    canvas().setSelection(['doc-1'])
    notesPane.toggle()
    expect(useNotesPane.getState()).toEqual(expect.objectContaining({ open: true, target: 'doc-1' }))
    notesPane.toggle()
    expect(useNotesPane.getState().open).toBe(false)
    canvas().setSelection([])
    notesPane.toggle()
    expect(useNotesPane.getState().target).toBe('journal')
  })

  it('⌘J switches to a newly selected shape in one press, and closes on the same one', () => {
    canvas().addShape(doc())
    canvas().addShape(sticky())
    canvas().setSelection(['doc-1'])
    notesPane.toggle()
    canvas().setSelection(['sticky-1'])
    notesPane.toggle()
    expect(useNotesPane.getState()).toEqual(expect.objectContaining({ open: true, target: 'sticky-1' }))
    notesPane.toggle()
    expect(useNotesPane.getState().open).toBe(false)

    notesPane.open('list')
    canvas().setSelection(['doc-1'])
    notesPane.toggle()
    expect(useNotesPane.getState()).toEqual(expect.objectContaining({ open: true, target: 'doc-1' }))
    canvas().setSelection([])
    notesPane.toggle()
    expect(useNotesPane.getState().open).toBe(false)
  })

  it('opens the pinned journal as the journal, so ⌘J on it closes', async () => {
    const id = await ensureJournal('project-trip', { fetchImpl: fakeNotes('') })
    notesPane.setPinned(id, true)
    notesPane.open(id)
    expect(useNotesPane.getState().target).toBe('journal')
    notesPane.toggle()
    expect(useNotesPane.getState().open).toBe(false)
  })

  it('lands new docs and the pinned journal clear of what is already on the page', async () => {
    const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
    // A doc where the view's middle is, and one on another page that does not count.
    canvas().addShape(doc({}, { x: 300, y: 100, w: 600, h: 600, pageId: 'page-1' }))
    canvas().addShape({ ...doc({}, { x: 0, y: 0, w: 1200, h: 800, pageId: 'page-2' }), id: 'doc-other' })
    const placedId = notesPane.newDoc()
    const placed = canvas().shapes[placedId]
    expect(overlaps(placed, canvas().shapes['doc-1'])).toBe(false)
    expect(placed.x - (canvas().shapes['doc-1'].x + 600) >= 48 || canvas().shapes['doc-1'].x - (placed.x + placed.w) >= 48).toBe(true)

    const id = await ensureJournal('project-trip', { fetchImpl: fakeNotes('') })
    notesPane.setPinned(id, true)
    const pinned = canvas().shapes[id]
    expect(pinned.pageId).toBe('page-1')
    expect(overlaps(pinned, canvas().shapes['doc-1'])).toBe(false)
    expect(overlaps(pinned, placed)).toBe(false)
  })

  it('searches past a full view and eases the camera out to show where it went', () => {
    canvas().addShape(doc({}, { x: -400, y: -300, w: 2000, h: 1400, pageId: 'page-1' }))
    const big = canvas().shapes['doc-1']
    const placedId = notesPane.newDoc()
    const placed = canvas().shapes[placedId]
    expect(placed.x >= big.x + big.w || placed.y >= big.y + big.h || placed.x + placed.w <= big.x || placed.y + placed.h <= big.y).toBe(true)
    expect(requestAnimationFrame).toHaveBeenCalled()
  })

  it('leaves the camera alone when the new doc already lands in view', () => {
    const camera = canvas().camera
    notesPane.newDoc()
    expect(requestAnimationFrame).not.toHaveBeenCalled()
    expect(canvas().camera).toEqual(camera)
  })

  it('maps the shortcuts', () => {
    const key = (k, mods = {}) => notesShortcut({ key: k, code: `Key${k.toUpperCase()}`, metaKey: true, ...mods })
    expect(key('j')).toBe(notesPane.toggle)
    expect(key('∆', { altKey: true, code: 'KeyJ' })).toBe(notesPane.flipSide)
    expect(key('J', { shiftKey: true })).toBe(notesPane.toggleFocus)
    expect(key('N', { shiftKey: true })).toBe(notesPane.newDoc)
    expect(key('n')).toBeNull()
    expect(notesShortcut({ key: 'j', code: 'KeyJ' })).toBeNull()
    expect(notesShortcut({ key: 'Escape' })).toBeNull()
    useNotesPane.setState({ focus: true })
    expect(notesShortcut({ key: 'Escape' })).toBe(notesPane.toggleFocus)
  })

  it('makes a new doc in view and opens it', () => {
    const id = notesPane.newDoc()
    expect(canvas().shapes[id]).toEqual(expect.objectContaining({ type: 'document', pageId: 'page-1' }))
    expect(useNotesPane.getState()).toEqual(expect.objectContaining({ open: true, target: id }))
  })

  it('saves sans on new docs and journals, and switches a note\'s font in place', async () => {
    const docId = notesPane.newDoc()
    expect(canvas().shapes[docId].props.fontFamily).toBe('sans')
    const journalId = await ensureJournal('project-trip', { fetchImpl: fakeNotes('') })
    expect(canvas().shapes[journalId].props.fontFamily).toBe('sans')
    writeShapeHtml(docId, '<p>Kept</p>')
    notesPane.setFont(docId, 'serif')
    expect(canvas().shapes[docId].props).toEqual(expect.objectContaining({ fontFamily: 'serif', content: '<p>Kept</p>' }))
    notesPane.setFont(docId, 'comic')
    expect(canvas().shapes[docId].props.fontFamily).toBe('serif')
  })
})

describe('Em and the notes pane', () => {
  it('tells Em the journal id, its text, and what the pane has open', () => {
    const shapes = { 'journal-1': journal('<p>- flights</p>'), 'doc-1': doc() }
    expect(formatNotesPrompt({ shapes: {} })).toBe('')
    const closed = formatNotesPrompt({ shapes }, { open: false, journalId: 'journal-1' })
    expect(closed).toContain('Board journal: document id journal-1, kept off the canvas')
    expect(closed).toContain('<journal>\n- flights\n</journal>')
    expect(closed).toContain('"Notes", "my notes" and "the notepad" mean it.')
    const open = formatNotesPrompt({ shapes }, { open: true, openId: 'doc-1', journalId: 'journal-1' })
    expect(open).toContain('Open in the pane now: "Plan" (document, id doc-1)')
    expect(open).not.toContain('"the notepad" mean it')
    const long = formatNotesPrompt({ shapes: { 'journal-1': journal(`<p>${'x'.repeat(NOTES_PROMPT_CHARS + 10)}</p>`) } }, {})
    expect(long).toContain(`first ${NOTES_PROMPT_CHARS} of ${NOTES_PROMPT_CHARS + 10} characters`)
  })

  it('any journal name means the board journal, also when the journal itself is open', () => {
    const shapes = { 'journal-1': journal('<p>- flights</p>'), 'doc-1': doc() }
    const journalOpen = formatNotesPrompt({ shapes }, { open: true, openId: 'journal-1', journalId: 'journal-1' })
    expect(journalOpen).toContain('kept off the canvas, and open in the pane now')
    expect(journalOpen).toContain('the canvas journal')
    expect(journalOpen).toContain('there is no other journal to open')
    const docOpen = formatNotesPrompt({ shapes }, { open: true, openId: 'doc-1', journalId: 'journal-1' })
    expect(docOpen).toContain('the canvas journal')
  })

  it('names change_board, not edit_shape_content, on a profile without edit_shape_content', () => {
    const shapes = { 'journal-1': journal('<p>- flights</p>') }
    const lean = formatNotesPrompt({ shapes }, {}, { changeTool: 'change_board' })
    expect(lean).toContain('a `change_board` update on the shape id; `append` adds to the end')
    expect(lean).not.toContain('edit_shape_content')
    expect(formatNotesPrompt({ shapes }, {})).toContain('edit_shape_content')
    // Reading: the lean prompt swaps read_shape_content for observe_canvas on the whole block.
    const { live } = buildSystemPromptParts({ notesPrompt: lean, offersReadShapeContent: false })
    expect(live).toContain('observe_canvas (shapeIds)')
    expect(live).not.toContain('read_shape_content')
    expect(notesChangeTool(['change_board', 'observe_canvas'])).toBe('change_board')
    expect(notesChangeTool(null)).toBe('edit_shape_content')
  })

  it('edit_shape_content append adds to the end in the body\'s own format', async () => {
    expect(appendToBody('note', '- milk', '- eggs')).toBe('- milk\n\n- eggs')
    expect(appendToBody('note', '', 'first')).toBe('first')
    expect(appendToBody('document', '<p>a</p>', '## B')).toBe('<p>a</p><h2>B</h2>')
    expect(appendToBody('document', '<p>a</p>', '<p>b</p>')).toBe('<p>a</p><p>b</p>')

    const state = { shapes: { 'journal-1': journal('<p>Old</p>') } }
    const bridge = propsWriteBridge()
    const result = await editShapeContent({ shapeId: 'journal-1', append: '- [ ] call Sam' }, { getStoreState: () => state, clientBridge: bridge })
    expect(result).toEqual(expect.objectContaining({ updated: 'journal-1', mode: 'append' }))
    expect(bridge.wrote).toHaveBeenCalledWith('journal-1', { props: { content: expect.stringMatching(/^<p>Old<\/p><ul data-type="taskList">/) } })
  })
})

describe('notes pane (runtime)', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function boot({ llm } = {}) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      emActionTimeoutMs: 500,
      jevFetch: async () => { throw new Error('offline') },
      nodFetch: async () => { throw new Error('offline') },
      ...(llm ? { llm } : {}),
    })
    clean.push(() => started.close())
    return { t, base: `http://127.0.0.1:${started.port}` }
  }

  it('GET /api/notes reads an older notes file for the journal; nothing writes it', async () => {
    const { t, base } = await boot()
    await mkdir(join(t.vault, 'notes'), { recursive: true })
    await writeFile(join(t.vault, 'notes', 'project-trip.md'), '# Trip\n', 'utf8')
    const res = await fetch(`${base}/api/notes?board=project-trip`)
    expect(await res.json()).toEqual({ board: 'project-trip', content: '# Trip\n' })
    expect(await (await fetch(`${base}/api/notes?board=home`)).json()).toEqual({ board: 'home', content: '' })
    expect((await fetch(`${base}/api/notes?board=..%2Fx`)).status).toBe(400)
    const put = await fetch(`${base}/api/notes`, { method: 'PUT', body: '{}' })
    expect(put.status).not.toBe(200)
  }, 20000)

  it('an Em turn sees the hidden journal and the open shape, with no separate notes tools', async () => {
    const calls = []
    const { base } = await boot({
      llm: async ({ messages, tools }) => {
        calls.push({ system: messages[1].content, tools: tools.map((tool) => tool.function.name) })
        return { content: 'Noted.', toolCalls: [] }
      },
    })
    const res = await fetch(`${base}/api/muse/v2`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userMessage: 'what is on my list?', surfaceId: 'project-trip', canvasId: 'project-trip',
        canvasContext: { shapes: [journal('<ul><li>flights</li></ul>'), { ...doc(), pageId: 'page-1' }], currentPageId: 'page-1' },
        notes: { open: true, openId: 'doc-1', journalId: 'journal-1' },
      }),
    })
    await res.text()
    expect(calls[0].system).toContain('## Notes pane')
    expect(calls[0].system).toContain('Board journal: document id journal-1')
    expect(calls[0].system).toContain('flights')
    expect(calls[0].system).toContain('Open in the pane now: "Plan"')
    expect(calls[0].tools).not.toContain('write_notes')
    // Skills Em edits the journal through change_board, and the pane line says so.
    expect(calls[0].tools).toContain('change_board')
    expect(calls[0].tools).not.toContain('edit_shape_content')
    expect(calls[0].system).toContain('a `change_board` update on the shape id')
  }, 30000)
})
