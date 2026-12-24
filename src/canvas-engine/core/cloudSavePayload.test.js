import { describe, expect, it } from 'vitest'
import { hydrateIncomingCloudSnapshot, keepUnsavedShapesOnPull } from './cloudSavePayload.js'

const vault = {
  version: 2,
  currentPageId: 'page-1',
  pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
  shapes: {
    note: { id: 'note', type: 'note', pageId: 'page-1', parentId: null, props: { content: 'vault' } },
  },
}

const local = {
  version: 2,
  currentPageId: 'page-1',
  pages: {
    'page-1': { id: 'page-1', name: 'Idea', index: 0 },
    'page-2': { id: 'page-2', name: 'Two', index: 1 },
  },
  shapes: {
    note: { id: 'note', type: 'note', pageId: 'page-1', parentId: null, props: { content: 'local edit' } },
    doc: { id: 'doc', type: 'document', pageId: 'page-1', parentId: null, props: { title: 'Who You Are' } },
    label: { id: 'label', type: 'text', pageId: 'page-2', parentId: 'frame-gone', props: { content: 'label' } },
  },
}

describe('keepUnsavedShapesOnPull (A6-629)', () => {
  it('keeps shapes only this window has, and the vault wins shapes both have', () => {
    const { snapshot, kept } = keepUnsavedShapesOnPull(vault, local)
    expect(kept).toBe(2)
    expect(Object.keys(snapshot.shapes).sort()).toEqual(['doc', 'label', 'note'])
    expect(snapshot.shapes.note.props.content).toBe('vault')
    expect(snapshot.shapes.doc.props.title).toBe('Who You Are')
  })

  it('brings the page a kept shape sits on, and un-parents it when its parent is gone', () => {
    const { snapshot } = keepUnsavedShapesOnPull(vault, local)
    expect(snapshot.pages['page-2'].name).toBe('Two')
    expect(snapshot.shapes.label.parentId).toBeNull()
  })

  it('does not change its inputs', () => {
    const before = JSON.stringify([vault, local])
    keepUnsavedShapesOnPull(vault, local)
    expect(JSON.stringify([vault, local])).toBe(before)
  })

  it('returns the vault copy as it is when nothing is unsaved', () => {
    expect(keepUnsavedShapesOnPull(vault, vault)).toEqual({ snapshot: vault, kept: 0 })
    expect(keepUnsavedShapesOnPull(vault, null)).toEqual({ snapshot: vault, kept: 0 })
  })

  it('leaves a TLDraw store alone', () => {
    const tldraw = { store: { 'shape:a': { id: 'shape:a' } } }
    expect(keepUnsavedShapesOnPull(tldraw, local)).toEqual({ snapshot: tldraw, kept: 0 })
  })

  it('leaves opening a board as it was: the vault copy only', () => {
    expect(hydrateIncomingCloudSnapshot(vault, local).snapshot).toBe(vault)
  })
})
