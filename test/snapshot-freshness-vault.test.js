import { describe, expect, it } from 'vitest'
import {
  casBaseUpdatedAt,
  chooseInitialSnapshot,
  keepLiveShapesOverEmptyLoad,
} from '../src/canvas-engine/core/snapshotFreshness.js'
import { productProjectSlug } from '../src/lib/canvas-id.js'

const vaultBoard = {
  version: 1,
  shapes: {
    paper: { id: 'paper', type: 'document', props: { title: 'Singh et al' } },
    note: { id: 'note', type: 'note', props: { text: 'from vault' } },
  },
}

const staleCache = {
  version: 1,
  shapes: {
    leftover: { id: 'leftover', type: 'note', props: { text: 'old indexeddb' } },
  },
}

describe('vault-authoritative snapshot load', () => {
  it('loads the vault board when IndexedDB is stamped at the same rev', () => {
    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: staleCache,
        savedAt: '2026-09-09T12:00:00.000Z',
        cloudUpdatedAt: '12',
      },
      cloudResult: {
        status: 'found',
        snapshot: vaultBoard,
        updatedAt: '12',
      },
    })

    expect(result.source).toBe('cloud')
    expect(result.reason).toBe('rev-equivalent-vault')
    expect(result.snapshot.shapes.paper.props.title).toBe('Singh et al')
    expect(result.snapshot.shapes.leftover).toBeUndefined()
    expect(casBaseUpdatedAt({
      localRecord: { cloudUpdatedAt: '12' },
      cloudResult: { status: 'found', snapshot: vaultBoard, updatedAt: '12' },
    })).toBe('12')
  })

  it('uses the disk rev as CAS base even when IndexedDB has no stamp', () => {
    expect(casBaseUpdatedAt({
      localRecord: { snapshot: staleCache, cloudUpdatedAt: null },
      cloudResult: { status: 'found', snapshot: vaultBoard, updatedAt: '4' },
    })).toBe('4')
  })

  it('keeps IndexedDB only when the vault file is empty', () => {
    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: staleCache,
        cloudUpdatedAt: '3',
      },
      cloudResult: {
        status: 'found',
        snapshot: { version: 1, shapes: {} },
        updatedAt: '3',
      },
    })

    expect(result.source).toBe('local')
    expect(result.reason).toBe('vault-empty-keep-local')
    expect(result.initialCloudSave).toBe(true)
    expect(result.snapshot.shapes.leftover.props.text).toBe('old indexeddb')
    expect(casBaseUpdatedAt({
      localRecord: { cloudUpdatedAt: '99' },
      cloudResult: { status: 'found', snapshot: { version: 1, shapes: {} }, updatedAt: '3' },
    })).toBe('3')
  })

  it('loads a newer empty vault instead of writing IndexedDB back over a clear', () => {
    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: staleCache,
        cloudUpdatedAt: '3',
      },
      cloudResult: {
        status: 'found',
        snapshot: { version: 1, shapes: {} },
        updatedAt: '5',
      },
    })

    expect(result.source).toBe('cloud')
    expect(result.reason).toBe('cloud-newer-than-local-base')
    expect(result.snapshot.shapes).toEqual({})
    expect(result.initialCloudSave).toBe(false)
  })

  it('imports a TLDraw vault store instead of treating missing shapes as empty', () => {
    const tldrawVault = { store: { 'shape:note': { id: 'shape:note', typeName: 'shape' } } }
    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: staleCache,
        cloudUpdatedAt: '3',
      },
      cloudResult: {
        status: 'found',
        snapshot: tldrawVault,
        updatedAt: '3',
      },
    })

    expect(result.source).toBe('cloud')
    expect(result.reason).toBe('rev-equivalent-vault')
    expect(result.snapshot.store['shape:note'].id).toBe('shape:note')
  })
})

describe('keepLiveShapesOverEmptyLoad', () => {
  const emptyBoard = { version: 2, shapes: {} }

  it('keeps live shapes when the in-flight load is an empty native board', () => {
    expect(keepLiveShapesOverEmptyLoad(32, emptyBoard)).toBe(true)
  })

  it('applies a populated snapshot over live shapes', () => {
    expect(keepLiveShapesOverEmptyLoad(32, { version: 2, shapes: { a: { id: 'a' } } })).toBe(false)
  })

  it('applies an empty board when the live store is empty', () => {
    expect(keepLiveShapesOverEmptyLoad(0, emptyBoard)).toBe(false)
  })

  it('does not treat a missing snapshot as an empty wipe', () => {
    expect(keepLiveShapesOverEmptyLoad(4, null)).toBe(false)
  })

  it('does not treat a TLDraw store as an empty native board', () => {
    expect(keepLiveShapesOverEmptyLoad(4, { store: { 'shape:1': { id: 'shape:1' } } })).toBe(false)
  })
})

describe('productProjectSlug', () => {
  it('maps title-case and spaced routes onto one slug', () => {
    expect(productProjectSlug('Creativity')).toBe('creativity')
    expect(productProjectSlug('creativity')).toBe('creativity')
    expect(productProjectSlug('My Board')).toBe('my-board')
  })
})
