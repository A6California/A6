// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { generateHTML, generateJSON } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { history } from '../src/canvas-engine/core/history.js'
import { canvasClipboard } from '../src/canvas-engine/rendering/NativeContextMenu.jsx'
import {
  applyPastedTextOrShapes,
  copySelectedShapes,
  pasteShapes,
  runClipboardPaste,
} from '../src/canvas-engine/rendering/canvasClipboard.js'
import { stripHtmlToPlain, textContentPropsFromConfig } from '../src/canvas-engine/core/richTextContent.js'
import { isEditablePasteTarget, useMeetingNotesPaste } from '../src/hooks/useMeetingNotesPaste.js'
import { NotesEditor, buildNotesExtensions } from '../src/components/NotesEditor.jsx'

const DIMENSIONS = { w: 1280, h: 800 }
const LONG_TRANSCRIPT = Array.from(
  { length: 12 },
  (_, i) => `00:0${i % 10} ${i % 2 === 0 ? 'Ana' : 'Ben'}: Reviewing milestone ${i + 1} deliverables and launch timeline notes for the team.`,
).join('\n')

function flushAsync() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function makeShapeClipboardMock() {
  let storedText = ''
  const api = {
    read: vi.fn(async () => [{
      types: ['text/plain'],
      getType: async () => ({ text: async () => storedText }),
    }]),
    readText: vi.fn(async () => storedText),
    writeText: vi.fn(async (text) => { storedText = text }),
  }
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: api })
  return { api, getText: () => storedText, setText: (text) => { storedText = text } }
}

describe('UX-28 repeated shape paste staircasing', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    history.clear()
    canvasClipboard.shapes = []
    window.requestAnimationFrame = (cb) => { cb(); return 0 }
  })

  it('staircases repeated Cmd+V pastes at +24, +48, +72 when system clipboard matches copied payload', async () => {
    const clip = makeShapeClipboardMock()
    const store = useCanvasStore.getState()
    store.addShape({ id: 'src', type: 'note', x: 100, y: 120, w: 140, h: 90, props: { content: 'Original' } })
    store.setSelection(['src'])

    const clipboardRef = { current: [] }
    const pasteOffsetRef = { current: 0 }
    copySelectedShapes({ clipboardRef, pasteOffsetRef, gs: useCanvasStore.getState })
    expect(clip.getText()).toContain('__a6_shapes__')

    for (let i = 0; i < 3; i += 1) {
      runClipboardPaste({ clipboardRef, pasteOffsetRef, dimensions: DIMENSIONS, gs: useCanvasStore.getState })
      await flushAsync()
    }

    const positions = Object.values(useCanvasStore.getState().shapes)
      .map((s) => [s.x, s.y])
      .sort((a, b) => a[0] - b[0])
    expect(positions).toEqual([
      [100, 120],
      [124, 144],
      [148, 168],
      [172, 192],
    ])
  })

  it('preserves cross-page re-anchoring when pasting repeatedly with the original system clipboard payload', () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'p1-note', type: 'note', pageId: 'page-1', x: 80, y: 80, w: 140, h: 90, props: { content: 'Move me' } })
    store.setSelection(['p1-note'])

    const clipboardRef = { current: [] }
    const pasteOffsetRef = { current: 0 }
    const copied = [structuredClone(useCanvasStore.getState().shapes['p1-note'])]
    clipboardRef.current = structuredClone(copied)
    const payload = JSON.stringify({ __a6_shapes__: copied })

    useCanvasStore.setState({ currentPageId: 'page-2' })
    applyPastedTextOrShapes(payload, '', { clipboardRef, pasteOffsetRef, dimensions: DIMENSIONS })
    // Cross-page paste re-anchors clipboardRef.current in place (+24) and resets offset to 0.
    expect(clipboardRef.current[0].pageId).toBe('page-2')
    expect(clipboardRef.current[0].x).toBe(104)

    applyPastedTextOrShapes(payload, '', { clipboardRef, pasteOffsetRef, dimensions: DIMENSIONS })
    applyPastedTextOrShapes(payload, '', { clipboardRef, pasteOffsetRef, dimensions: DIMENSIONS })

    const page2Positions = Object.values(useCanvasStore.getState().shapes)
      .filter((s) => s.pageId === 'page-2')
      .map((s) => [s.x, s.y])
      .sort((a, b) => a[0] - b[0])
    expect(page2Positions).toEqual([
      [104, 104],
      [128, 128],
      [152, 152],
    ])
  })

  it('resets offset on a new shape payload and clears shape clipboard on text paste', () => {
    const clipboardRef = { current: [] }
    const pasteOffsetRef = { current: 0 }
    const payloadA = JSON.stringify({ __a6_shapes__: [{ id: 'a', type: 'note', x: 10, y: 10, w: 100, h: 80, props: { content: 'A' } }] })
    const payloadB = JSON.stringify({ __a6_shapes__: [{ id: 'b', type: 'note', x: 200, y: 200, w: 100, h: 80, props: { content: 'B' } }] })

    applyPastedTextOrShapes(payloadA, '', { clipboardRef, pasteOffsetRef, dimensions: DIMENSIONS })
    applyPastedTextOrShapes(payloadA, '', { clipboardRef, pasteOffsetRef, dimensions: DIMENSIONS })
    expect(pasteOffsetRef.current).toBe(48)

    applyPastedTextOrShapes(payloadB, '', { clipboardRef, pasteOffsetRef, dimensions: DIMENSIONS })
    expect(pasteOffsetRef.current).toBe(24)
    const bShape = Object.values(useCanvasStore.getState().shapes).find((s) => s.props?.content === 'B')
    expect([bShape.x, bShape.y]).toEqual([224, 224])

    applyPastedTextOrShapes('Plain text paste', '', { clipboardRef, pasteOffsetRef, dimensions: DIMENSIONS })
    expect(clipboardRef.current).toEqual([])
    expect(canvasClipboard.shapes).toEqual([])
    expect(pasteOffsetRef.current).toBe(0)
  })
})

describe('large-selection copy toast feedback', () => {
  const clearToasts = () => {
    document.querySelectorAll('.nce-export-toast').forEach((el) => el.remove())
  }

  function makeDeferredClipboard() {
    const pending = []
    const writeText = vi.fn(() => {
      let resolve
      let reject
      const promise = new Promise((res, rej) => { resolve = res; reject = rej })
      pending.push({ promise, resolve, reject })
      return promise
    })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    return { writeText, pending }
  }

  function seedNotes(count, contentLen = 10) {
    const store = useCanvasStore.getState()
    const ids = []
    const text = 'x'.repeat(contentLen)
    for (let i = 0; i < count; i += 1) {
      const id = `n-${i}`
      store.addShape({ id, type: 'note', x: i * 40, y: 20, w: 120, h: 80, props: { content: `${text}-${i}` } })
      ids.push(id)
    }
    store.setSelection(ids)
    return ids
  }

  beforeEach(() => {
    vi.useFakeTimers()
    useCanvasStore.getState().reset()
    history.clear()
    canvasClipboard.shapes = []
    window.requestAnimationFrame = (cb) => { cb(); return 0 }
    clearToasts()
  })

  afterEach(() => {
    clearToasts()
    vi.useRealTimers()
  })

  it('stays silent for a small fast copy (1-4 light shapes)', async () => {
    const clip = makeDeferredClipboard()
    seedNotes(4)
    copySelectedShapes({ clipboardRef: { current: [] }, pasteOffsetRef: { current: 0 }, gs: useCanvasStore.getState })
    expect(clip.writeText).toHaveBeenCalledTimes(1)
    clip.pending[0].resolve()
    await vi.runAllTimersAsync()
    expect(document.querySelector('.nce-export-toast')).toBeNull()
  })

  it('shows Copied 5 items once writeText resolves for >= 5 shapes (not before)', async () => {
    const clip = makeDeferredClipboard()
    seedNotes(5)
    copySelectedShapes({ clipboardRef: { current: [] }, pasteOffsetRef: { current: 0 }, gs: useCanvasStore.getState })
    expect(document.querySelector('.nce-export-toast')).toBeNull()
    clip.pending[0].resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(document.querySelector('.nce-export-toast')?.textContent).toBe('Copied 5 items')
  })

  it('shows Copied to clipboard once writeText resolves for a heavy single shape (>= 64 KB)', async () => {
    const clip = makeDeferredClipboard()
    seedNotes(1, 66 * 1024)
    copySelectedShapes({ clipboardRef: { current: [] }, pasteOffsetRef: { current: 0 }, gs: useCanvasStore.getState })
    expect(document.querySelector('.nce-export-toast')).toBeNull()
    clip.pending[0].resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(document.querySelector('.nce-export-toast')?.textContent).toBe('Copied to clipboard')
  })

  it('shows Copying… while a slow writeText is pending (>= 250ms), then swaps to Copied…', async () => {
    const clip = makeDeferredClipboard()
    seedNotes(5)
    copySelectedShapes({ clipboardRef: { current: [] }, pasteOffsetRef: { current: 0 }, gs: useCanvasStore.getState })
    await vi.advanceTimersByTimeAsync(249)
    expect(document.querySelector('.nce-export-toast')).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(document.querySelector('.nce-export-toast')?.textContent).toBe('Copying 5 items…')
    clip.pending[0].resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(document.querySelector('.nce-export-toast')?.textContent).toBe('Copied 5 items')
  })

  it('dismisses Copying… and never shows Copied when writeText rejects', async () => {
    const clip = makeDeferredClipboard()
    seedNotes(5)
    copySelectedShapes({ clipboardRef: { current: [] }, pasteOffsetRef: { current: 0 }, gs: useCanvasStore.getState })
    await vi.advanceTimersByTimeAsync(250)
    expect(document.querySelector('.nce-export-toast')?.textContent).toBe('Copying 5 items…')
    clip.pending[0].reject(new Error('denied'))
    await Promise.resolve()
    await Promise.resolve()
    expect(document.querySelector('.nce-export-toast')).toBeNull()
  })

  it('invalidates an earlier in-flight copy toast when superseded by a newer copy or pasteShapes', async () => {
    const clip = makeDeferredClipboard()
    seedNotes(5)
    const clipboardRef = { current: [] }
    const pasteOffsetRef = { current: 0 }
    copySelectedShapes({ clipboardRef, pasteOffsetRef, gs: useCanvasStore.getState })
    await vi.advanceTimersByTimeAsync(250)
    expect(document.querySelector('.nce-export-toast')?.textContent).toBe('Copying 5 items…')

    // Paste supersedes the earlier copy toast.
    pasteShapes(clipboardRef.current.slice(0, 1), 24, { dimensions: DIMENSIONS, pasteOffsetRef })
    clearToasts()
    clip.pending[0].resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(document.querySelector('.nce-export-toast')).toBeNull()

    // Second copy supersedes a slower first copy.
    useCanvasStore.getState().setSelection(['n-0', 'n-1', 'n-2', 'n-3', 'n-4'])
    copySelectedShapes({ clipboardRef, pasteOffsetRef, gs: useCanvasStore.getState })
    copySelectedShapes({ clipboardRef, pasteOffsetRef, gs: useCanvasStore.getState })
    clip.pending[1].resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(document.querySelector('.nce-export-toast')).toBeNull()
    clip.pending[2].resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(document.querySelector('.nce-export-toast')?.textContent).toBe('Copied 5 items')
  })
})

describe('UX-32 richTextContent entity decoding and Markdown block rules', () => {
  it('decodes apostrophes and ampersands in props.content for Markdown cards', () => {
    const props = textContentPropsFromConfig({ content: "**It's** R&D", variant: 'card' })
    expect(props.content).toBe("It's R&D")
    expect(props.content).not.toContain('&#39;')
    expect(props.content).not.toContain('&amp;')
    expect(props.htmlContent).toContain('<strong>It&#39;s</strong> R&amp;D')
  })

  it('inserts block newlines and decodes basic entities without double-decoding', () => {
    const html = '<h4>Team&#39;s Q&amp;A</h4><ul><li>First&#x27;s &apos;item&apos;</li><li>&quot;A&nbsp;&lt;B&gt;&quot; &amp;lt;stay&amp;gt;</li></ul><blockquote><p>Quoted</p></blockquote><table><tr><th>H1</th><th>H2</th></tr><tr><td>C1</td><td>C2</td></tr></table>'
    expect(stripHtmlToPlain(html)).toBe([
      "Team's Q&A",
      "First's 'item'",
      '"A <B>" &lt;stay&gt;',
      'Quoted',
      '',
      'H1\tH2',
      'C1\tC2',
    ].join('\n'))
  })

  it('renders fenced code blocks, horizontal rules, strikethrough, and H4 through textContentPropsFromConfig', () => {
    const props = textContentPropsFromConfig({
      content: '#### Notes\n\n~~Old~~ plan\n\n---\n\n```js\n  const a = 1\n```',
      variant: 'card',
    })
    expect(props.htmlContent).toContain('<h4>Notes</h4>')
    expect(props.htmlContent).toContain('<s>Old</s>')
    expect(props.htmlContent).toContain('<hr>')
    expect(props.htmlContent).toContain('<pre><code>  const a = 1</code></pre>')
    expect(props.content).toContain('const a = 1')
  })
})

describe('UX-33 useMeetingNotesPaste editable target guard', () => {
  let savedActEnv
  let root
  let host

  beforeEach(() => {
    savedActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    globalThis.IS_REACT_ACT_ENVIRONMENT = savedActEnv
  })

  it('classifies editable controls accurately', () => {
    const input = document.createElement('input')
    const textarea = document.createElement('textarea')
    const select = document.createElement('select')
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    const child = document.createElement('p')
    editable.appendChild(child)
    const emptyEditable = document.createElement('div')
    emptyEditable.setAttribute('contenteditable', '')
    const nonEditable = document.createElement('div')
    nonEditable.setAttribute('contenteditable', 'false')

    expect(isEditablePasteTarget(input)).toBe(true)
    expect(isEditablePasteTarget(textarea)).toBe(true)
    expect(isEditablePasteTarget(select)).toBe(true)
    expect(isEditablePasteTarget(editable)).toBe(true)
    expect(isEditablePasteTarget(child)).toBe(true)
    expect(isEditablePasteTarget(emptyEditable)).toBe(true)
    expect(isEditablePasteTarget(nonEditable)).toBe(false)
    expect(isEditablePasteTarget(document.body)).toBe(false)
    expect(isEditablePasteTarget(null)).toBe(false)
  })

  it('ignores transcript pastes inside inputs, textareas, selects, and contenteditable editors', () => {
    const onDetected = vi.fn()
    function Harness() {
      useMeetingNotesPaste({ onDetected })
      return createElement('div', null,
        createElement('textarea', { id: 'em-box' }),
        createElement('input', { id: 'search-box' }),
        createElement('select', { id: 'sel-box' }),
        createElement('div', { id: 'notes-box', contentEditable: true, suppressContentEditableWarning: true },
          createElement('p', { id: 'notes-p' }, 'Edit me'),
        ),
      )
    }
    act(() => root.render(createElement(Harness)))

    const dispatchPaste = (target) => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      event.clipboardData = { getData: (type) => (type === 'text/plain' ? LONG_TRANSCRIPT : '') }
      target.dispatchEvent(event)
    }

    dispatchPaste(host.querySelector('#em-box'))
    dispatchPaste(host.querySelector('#search-box'))
    dispatchPaste(host.querySelector('#sel-box'))
    dispatchPaste(host.querySelector('#notes-p'))
    expect(onDetected).not.toHaveBeenCalled()

    dispatchPaste(document.body)
    expect(onDetected).toHaveBeenCalledTimes(1)
    expect(onDetected).toHaveBeenCalledWith(LONG_TRANSCRIPT)
  })
})

describe('UX-39 NotesEditor multicolor highlights and text color preservation', () => {
  let savedActEnv
  let host
  let root

  beforeEach(() => {
    savedActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    useCanvasStore.getState().reset()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    globalThis.IS_REACT_ACT_ENVIRONMENT = savedActEnv
  })

  it('round-trips tinted highlights, dark ink reversal, bare mark, and colored spans while dropping legacy white', () => {
    const html = [
      '<p>',
      '<mark data-color="#cfe8ff" style="background-color: #cfe8ff; color: #1a1a1a">blue tint</mark> ',
      '<mark data-color="#18181b" style="background-color: #18181b; color: #ffffff">dark tint</mark> ',
      '<mark>bare mark</mark> ',
      '<mark data-color="#ffffff" style="background-color: #ffffff">legacy white</mark> ',
      '<span style="color: #c2410c">terracotta</span>',
      '</p>',
    ].join('')

    const extensions = buildNotesExtensions()
    const out = generateHTML(generateJSON(html, extensions), extensions)
    expect(out).toContain('data-color="#cfe8ff"')
    expect(out).toContain('data-color="#18181b"')
    expect(out).toMatch(/color:\s*(?:#ffffff|rgb\(255,\s*255,\s*255\))/i)
    expect(out).toContain('<mark>bare mark</mark>')
    expect(out).not.toContain('data-color="#ffffff"')
    expect(out).toMatch(/style="color:\s*(?:#c2410c|rgb\(194,\s*65,\s*12\));?"/i)
  })

  it('mounts NotesEditor with multicolor highlights and colored spans preserved in the DOM', () => {
    const html = '<p><mark data-color="#f6d45a" style="background-color: #f6d45a; color: #1a1a1a">Yellow</mark> <mark data-color="#cfe8ff" style="background-color: #cfe8ff; color: #1a1a1a">Blue</mark> <span style="color: #2563eb">Cobalt</span></p>'
    useCanvasStore.getState().addShape({ id: 'doc-rich', type: 'document', x: 0, y: 0, w: 400, h: 300, props: { title: 'Rich', content: html } })

    act(() => {
      root.render(createElement(NotesEditor, { id: 'doc-rich', html }))
    })

    const editorEl = host.querySelector('[data-testid="notes-editor"]')
    expect(editorEl).not.toBeNull()
    const marks = [...editorEl.querySelectorAll('mark')]
    expect(marks.map((m) => m.getAttribute('data-color'))).toEqual(['#f6d45a', '#cfe8ff'])
    expect(editorEl.querySelector('span[style*="color"]')?.textContent).toBe('Cobalt')
  })
})
