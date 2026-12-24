import { describe, expect, it } from 'vitest'
import { snapshotToText } from '../routes/api/utils/snapshotToText.js'

describe('a board as text, for the background watcher', () => {
  it('reads the words on a native board, top to bottom, and counts what is there', () => {
    const text = snapshotToText({
      shapes: {
        b: { id: 'b', type: 'note', x: 0, y: 200, props: { content: 'Book the venue' } },
        a: { id: 'a', type: 'text', x: 0, y: 0, props: { text: 'Launch plan' } },
        d: { id: 'd', type: 'document', x: 300, y: 200, props: { html: '<h1>Notes</h1><p>Blue&nbsp;on cream</p>' } },
        i: { id: 'i', type: 'image', x: 0, y: 400, props: { src: 'https://example.com/poster.png' } },
        p: { id: 'p', type: 'image', x: 0, y: 500, props: { src: 'data:image/png;base64,AAAA' } },
      },
    })
    expect(text.items.map((item) => item.text)).toEqual(['Launch plan', 'Book the venue', 'Notes Blue on cream'])
    expect(text.summary).toBe('- Launch plan\n- Book the venue\n- Notes Blue on cream')
    expect(text.totalShapes).toBe(5)
    expect(text.counts).toEqual({ text: 2, notes: 1, images: 2 })
    expect(text.imageUrls).toEqual(['https://example.com/poster.png'])
    expect(text.isEmpty).toBe(false)
  })

  it('reads a tldraw store, and an empty board reads as empty', () => {
    const text = snapshotToText({
      store: {
        'shape:1': { id: 'shape:1', type: 'geo', x: 0, y: 0, props: { richText: { content: [{ text: 'Ideas' }] } } },
        'page:1': { id: 'page:1', name: 'Page 1' },
      },
    })
    expect(text.items).toEqual([{ id: 'shape:1', type: 'geo', text: 'Ideas' }])
    expect(text.counts).toEqual({ shapes: 1 })
    expect(snapshotToText({ shapes: {} })).toMatchObject({ summary: '', items: [], totalShapes: 0, isEmpty: true })
    expect(snapshotToText(undefined).isEmpty).toBe(true)
  })

  it('keeps to the limits it is given', () => {
    const shapes = Object.fromEntries(Array.from({ length: 5 }, (_, n) => [`n${n}`, { id: `n${n}`, type: 'note', x: 0, y: n, props: { text: 'x'.repeat(50) } }]))
    const text = snapshotToText({ shapes }, { maxItems: 3, maxTextLen: 10 })
    expect(text.items).toHaveLength(3)
    expect(text.items[0].text).toHaveLength(10)
    expect(text.totalShapes).toBe(5)
  })
})
