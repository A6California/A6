import { describe, expect, it } from 'vitest'
import {
  chooseInitialSnapshot,
  createSnapshotRecord,
  unwrapSnapshotRecord,
} from './snapshotFreshness.js'

const localSnapshot = { version: 1, shapes: { local: { id: 'local' } } }
const cloudSnapshot = { version: 1, shapes: { cloud: { id: 'cloud' } } }

describe('native canvas snapshot freshness', () => {
  it('restores cloud when legacy local data has no save timestamp', () => {
    const result = chooseInitialSnapshot({
      localRecord: { snapshot: localSnapshot, savedAt: null },
      cloudResult: {
        status: 'found',
        snapshot: cloudSnapshot,
        updatedAt: '2026-05-07T02:00:00.000Z',
      },
    })

    expect(result.source).toBe('cloud')
    expect(result.reason).toBe('local-timestamp-unknown')
    expect(result.cloudWritesEnabled).toBe(true)
    expect(result.mergedLocalShapes).toBe(1)
    expect(result.initialCloudSave).toBe(true)
    expect(Object.keys(result.snapshot.shapes).sort()).toEqual(['cloud', 'local'])
  })

  it('restores cloud when cloud updatedAt is newer than local savedAt', () => {
    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: localSnapshot,
        savedAt: '2026-05-07T01:59:00.000Z',
      },
      cloudResult: {
        status: 'found',
        snapshot: cloudSnapshot,
        updatedAt: '2026-05-07T02:00:00.000Z',
      },
    })

    expect(result.source).toBe('cloud')
    expect(result.mergedLocalShapes).toBe(1)
    expect(result.initialCloudSave).toBe(true)
    expect(Object.keys(result.snapshot.shapes).sort()).toEqual(['cloud', 'local'])
  })

  it('allows local backfill only when local is known newer than cloud', () => {
    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: localSnapshot,
        savedAt: '2026-05-07T02:05:00.000Z',
        cloudUpdatedAt: '2026-05-07T02:00:00.000Z',
      },
      cloudResult: {
        status: 'found',
        snapshot: cloudSnapshot,
        updatedAt: '2026-05-07T02:00:00.000Z',
      },
    })

    expect(result).toMatchObject({
      source: 'local',
      initialCloudSave: true,
      cloudWritesEnabled: true,
      reason: 'local-newer',
    })
  })

  it('keeps newer local when its cloud base is unknown and merges cloud-only shapes', () => {
    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: localSnapshot,
        savedAt: '2026-05-07T02:05:00.000Z',
        cloudUpdatedAt: null,
      },
      cloudResult: {
        status: 'found',
        snapshot: cloudSnapshot,
        updatedAt: '2026-05-07T02:00:00.000Z',
      },
    })

    expect(result.source).toBe('local')
    expect(result.reason).toBe('local-newer-base-unknown')
    expect(result.mergedCloudShapes).toBe(1)
    expect(result.initialCloudSave).toBe(true)
    expect(Object.keys(result.snapshot.shapes).sort()).toEqual(['cloud', 'local'])
  })

  it('keeps local edits to shared shapes when local is newer and cloudUpdatedAt is missing', () => {
    const localEdited = {
      version: 1,
      shapes: {
        note: { id: 'note', type: 'note', props: { text: 'edited' } },
      },
    }
    const staleCloud = {
      version: 1,
      shapes: {
        note: { id: 'note', type: 'note', props: { text: 'stale' } },
        other: { id: 'other', type: 'note', props: { text: 'from other device' } },
      },
    }

    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: localEdited,
        savedAt: '2026-08-26T11:05:00.000Z',
        cloudUpdatedAt: null,
      },
      cloudResult: {
        status: 'found',
        snapshot: staleCloud,
        updatedAt: '2026-08-26T10:00:00.000Z',
      },
    })

    expect(result.source).toBe('local')
    expect(result.reason).toBe('local-newer-base-unknown')
    expect(result.saveLocal).toBe(false)
    expect(result.initialCloudSave).toBe(true)
    expect(result.mergedCloudShapes).toBe(1)
    expect(result.snapshot.shapes.note.props.text).toBe('edited')
    expect(result.snapshot.shapes.other.props.text).toBe('from other device')
  })

  it('still adopts cloud when local is newer by less than the skew and the cloud base is unknown', () => {
    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: {
          version: 1,
          shapes: { note: { id: 'note', type: 'note', props: { text: 'local' } } },
        },
        savedAt: '2026-08-26T10:00:01.000Z',
        cloudUpdatedAt: null,
      },
      cloudResult: {
        status: 'found',
        snapshot: {
          version: 1,
          shapes: { note: { id: 'note', type: 'note', props: { text: 'cloud' } } },
        },
        updatedAt: '2026-08-26T10:00:00.000Z',
      },
    })

    expect(result.source).toBe('cloud')
    expect(result.reason).toBe('local-cloud-base-unknown')
    expect(result.snapshot.shapes.note.props.text).toBe('cloud')
  })

  it('restores cloud when cloud advanced beyond the local snapshot base', () => {
    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: localSnapshot,
        savedAt: '2026-05-07T02:05:00.000Z',
        cloudUpdatedAt: '2026-05-07T01:55:00.000Z',
      },
      cloudResult: {
        status: 'found',
        snapshot: cloudSnapshot,
        updatedAt: '2026-05-07T02:00:00.000Z',
      },
    })

    expect(result.source).toBe('cloud')
    expect(result.reason).toBe('cloud-newer-than-local-base')
    expect(result.mergedLocalShapes).toBe(1)
    expect(result.initialCloudSave).toBe(true)
    expect(Object.keys(result.snapshot.shapes).sort()).toEqual(['cloud', 'local'])
  })

  it('does not enable cloud writes when cloud freshness is unknown', () => {
    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: localSnapshot,
        savedAt: '2026-05-07T02:00:00.000Z',
      },
      cloudResult: { status: 'error', snapshot: null, updatedAt: null },
    })

    expect(result).toMatchObject({
      source: 'local',
      initialCloudSave: false,
      cloudWritesEnabled: false,
      reason: 'cloud-freshness-unknown',
    })
  })

  it('treats found-without-snapshot as unknown cloud freshness', () => {
    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: localSnapshot,
        savedAt: '2026-05-07T02:00:00.000Z',
      },
      cloudResult: {
        status: 'found',
        snapshot: null,
        updatedAt: '2026-05-07T02:05:00.000Z',
      },
    })

    expect(result).toMatchObject({
      source: 'local',
      initialCloudSave: false,
      cloudWritesEnabled: false,
      reason: 'cloud-freshness-unknown',
    })
  })

  it('keeps local last-good SVG when a newer source-only cloud snapshot would otherwise clobber it', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>Keep</text></svg>'
    const localSnapshot = {
      version: 1,
      shapes: {
        a: {
          id: 'a',
          type: 'computed',
          props: {
            source: 'A-->B',
            lastGoodOutput: svg,
            lastGoodOutputHash: 'fnv1a:testhash',
            lastGoodOutputStorage: 'inline',
            lastGoodRenderedAt: '2026-08-21T11:00:00.000Z',
            renderedRevision: 1,
          },
        },
      },
    }
    const cloudSnapshot = {
      version: 1,
      shapes: {
        a: {
          id: 'a',
          type: 'computed',
          props: {
            source: 'A-->B',
            lastGoodOutput: '',
            lastGoodOutputHash: 'fnv1a:testhash',
            lastGoodOutputStorage: 'source-only',
            renderedRevision: 1,
          },
        },
        note: { id: 'note', type: 'note', props: { text: 'from other device' } },
      },
    }

    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: localSnapshot,
        savedAt: '2026-08-21T11:00:00.000Z',
        cloudUpdatedAt: '2026-08-21T10:59:00.000Z',
      },
      cloudResult: {
        status: 'found',
        snapshot: cloudSnapshot,
        updatedAt: '2026-08-21T11:05:00.000Z',
      },
    })

    expect(result.source).toBe('cloud')
    expect(result.reason).toBe('cloud-newer')
    expect(result.restoredComputed).toBe(1)
    expect(result.mergedLocalShapes).toBe(0)
    expect(result.initialCloudSave).toBe(false)
    expect(result.snapshot.shapes.a.props.lastGoodOutput).toBe(svg)
    expect(result.snapshot.shapes.a.props.lastGoodOutputStorage).toBe('inline')
    expect(result.snapshot.shapes.note.props.text).toBe('from other device')
  })

  it('keeps unsynced local computed objects when a newer stale cloud snapshot omitted them', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>Keep</text></svg>'
    const localOnly = {
      version: 1,
      shapes: {
        a: {
          id: 'a',
          type: 'computed',
          props: {
            source: 'A-->B',
            lastGoodOutput: svg,
            lastGoodOutputHash: 'fnv1a:testhash',
            lastGoodOutputStorage: 'inline',
          },
        },
        localNote: { id: 'localNote', type: 'note', props: { text: 'never reached cloud' } },
      },
    }
    const staleCloud = {
      version: 1,
      shapes: {
        note: { id: 'note', type: 'note', props: { text: 'from other device' } },
      },
    }

    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: localOnly,
        savedAt: '2026-08-21T11:00:00.000Z',
        cloudUpdatedAt: '2026-08-21T10:59:00.000Z',
      },
      cloudResult: {
        status: 'found',
        snapshot: staleCloud,
        updatedAt: '2026-08-21T11:05:00.000Z',
      },
    })

    expect(result.source).toBe('cloud')
    expect(result.reason).toBe('cloud-newer')
    expect(result.mergedLocalShapes).toBe(2)
    expect(result.initialCloudSave).toBe(true)
    expect(result.snapshot.shapes.a.props.lastGoodOutput).toBe(svg)
    expect(result.snapshot.shapes.localNote.props.text).toBe('never reached cloud')
    expect(result.snapshot.shapes.note.props.text).toBe('from other device')
  })

  it('preserves compatibility with old raw IndexedDB snapshots', () => {
    expect(unwrapSnapshotRecord(localSnapshot)).toEqual({
      snapshot: localSnapshot,
      savedAt: null,
      cloudUpdatedAt: null,
    })

    const record = createSnapshotRecord(localSnapshot, '2026-05-07T02:00:00.000Z', {
      cloudUpdatedAt: '2026-05-07T01:59:00.000Z',
    })
    expect(unwrapSnapshotRecord(record)).toEqual({
      snapshot: localSnapshot,
      savedAt: '2026-05-07T02:00:00.000Z',
      cloudUpdatedAt: '2026-05-07T01:59:00.000Z',
    })
  })
})
