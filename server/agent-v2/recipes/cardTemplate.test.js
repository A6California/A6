import { describe, expect, it } from 'vitest'
import { buildBriefingHtml, buildDailyUpdateCard } from './cardTemplate.js'

describe('buildDailyUpdateCard', () => {
  it('creates document-only frame stack by default', () => {
    const ops = buildDailyUpdateCard({
      recipeId: 'user-test',
      title: 'Test briefing',
      bullets: ['[Core77](https://core77.com/post)'],
      sourceUrls: ['https://example.com/story'],
    })
    expect(ops.every((op) => op.actionType === 'create')).toBe(true)
    expect(ops.some((op) => op.params.type === 'frame')).toBe(true)
    expect(ops.some((op) => op.params.type === 'document')).toBe(true)
    expect(ops.some((op) => op.params.type === 'text' && op.params.config.content?.includes('[Core77]'))).toBe(false)
    const doc = ops.find((op) => op.params.type === 'document')
    expect(doc.params.config.content).toContain('core77.com')
  })

  it('updates in place when artifact exists', () => {
    const ops = buildDailyUpdateCard({
      recipeId: 'user-test',
      existingArtifact: { frameId: 'frame-1', documentId: 'doc-1', x: 10, y: 20 },
      title: 'Updated',
      bullets: ['Signal one'],
    })
    expect(ops.every((op) => op.actionType === 'update')).toBe(true)
    expect(ops.find((op) => op.params.id === 'doc-1')).toBeTruthy()
  })

  it('renders markdown links in html bullets', () => {
    const html = buildBriefingHtml({
      title: 'T',
      bullets: ['[Core77](https://core77.com/post/1)'],
    })
    expect(html).toContain('<a href="https://core77.com/post/1">')
    expect(html).not.toContain('[Core77]')
  })
})
const byType = (ops, type) => ops.filter((op) => op.params.type === type)

describe('buildDailyUpdateCard appearance (A6-634)', () => {
  it('delivers one document at the asked size, colour and shadow when frame is off', () => {
    const ops = buildDailyUpdateCard({
      recipeId: 'user-arxiv',
      title: 'Morning arXiv',
      bullets: ['Signal'],
      appearance: { w: 720, h: 900, background: '#FAE4E0', shadow: false, frame: false },
      x: 100,
      y: 200,
    })
    expect(byType(ops, 'frame')).toHaveLength(0)
    const docs = byType(ops, 'document')
    expect(docs).toHaveLength(1)
    const doc = docs[0].params.config
    expect(doc).toMatchObject({ x: 100, y: 200, w: 720, h: 900, background: '#FAE4E0', shadow: false })
    expect(doc.parentId).toBeUndefined()
    expect(ops.every((op) => op.params.type === 'document')).toBe(true)
  })

  it('drops the image too when only one document is asked for', () => {
    const ops = buildDailyUpdateCard({
      recipeId: 'user-arxiv',
      title: 'Morning arXiv',
      imageUrl: 'https://example.com/a.jpg',
      imageCitation: 'https://example.com',
      appearance: { frame: false },
    })
    expect(ops).toHaveLength(1)
    expect(ops[0].params.type).toBe('document')
  })

  it('sizes the frame and colours the document when frame stays on', () => {
    const ops = buildDailyUpdateCard({
      recipeId: 'user-arxiv',
      title: 'Morning arXiv',
      appearance: { w: 600, h: 500, background: '#FAE4E0', shadow: false },
    })
    const frame = byType(ops, 'frame')[0].params.config
    expect(frame).toMatchObject({ w: 600, h: 500 })
    const doc = byType(ops, 'document')[0].params.config
    expect(doc).toMatchObject({ w: 552, h: 452, background: '#FAE4E0', shadow: false })
  })

  it('keeps the asked look when it updates the card in place', () => {
    const ops = buildDailyUpdateCard({
      recipeId: 'user-arxiv',
      existingArtifact: { frameId: 'frame-1', documentId: 'doc-1', x: 10, y: 20 },
      title: 'Morning arXiv',
      appearance: { background: '#FAE4E0', shadow: false },
    })
    const doc = ops.find((op) => op.params.id === 'doc-1').params.config
    expect(doc.background).toBe('#FAE4E0')
    expect(doc.shadow).toBe(false)
  })

  it('does not reset a colour the person chose when the recipe asks for none', () => {
    const ops = buildDailyUpdateCard({
      recipeId: 'user-arxiv',
      existingArtifact: { frameId: 'frame-1', documentId: 'doc-1', x: 10, y: 20 },
      title: 'Morning arXiv',
    })
    const doc = ops.find((op) => op.params.id === 'doc-1').params.config
    expect(doc.background).toBeUndefined()
  })

  it('updates a lone document in place without touching a frame', () => {
    const ops = buildDailyUpdateCard({
      recipeId: 'user-arxiv',
      existingArtifact: { documentId: 'doc-1', x: 10, y: 20 },
      title: 'Morning arXiv',
      appearance: { w: 720, h: 900, frame: false },
    })
    expect(ops.every((op) => op.actionType === 'update')).toBe(true)
    expect(byType(ops, 'frame')).toHaveLength(0)
    expect(ops[0].params).toMatchObject({ type: 'document', id: 'doc-1' })
    expect(ops[0].params.config).toMatchObject({ w: 720, h: 900 })
  })
  it('turns an existing framed card into one document when the recipe says frame: false', () => {
    const ops = buildDailyUpdateCard({
      recipeId: 'user-arxiv',
      existingArtifact: { frameId: 'frame-1', documentId: 'doc-1', imageId: 'img-1', x: 10, y: 20 },
      title: 'Morning arXiv',
      appearance: { w: 720, h: 900, background: '#FAE4E0', shadow: false, frame: false },
    })
    const created = ops.filter((op) => op.actionType === 'create')
    expect(created).toHaveLength(1)
    expect(created[0].params.type).toBe('document')
    expect(created[0].params.config).toMatchObject({ x: 10, y: 20, w: 720, h: 900, background: '#FAE4E0', shadow: false })
    const removal = ops.find((op) => op.params?.operation === 'delete')
    expect(removal.params.targets).toEqual(['frame-1', 'doc-1', 'img-1'])
    expect(byType(ops, 'frame')).toHaveLength(0)
  })
})
