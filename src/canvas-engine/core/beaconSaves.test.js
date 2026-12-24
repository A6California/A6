import { describe, expect, it } from 'vitest'
import { beaconRecord, isOwnBeacon, mayBeOwnBeacon, rememberBeacon } from './beaconSaves.js'

const board = (text) => ({
  version: 2,
  shapes: { a: { id: 'a', type: 'note', props: { content: text } } },
  pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
})

/** The vault file as /api/canvas/load returns it: the same content after a JSON round trip, plus its own fields. */
const onDisk = (snapshot, rev) => ({ ...JSON.parse(JSON.stringify(snapshot)), rev, contentRev: rev, title: null })

describe('beacon saves (A6-629)', () => {
  it('knows the next rev is its own hidden-window save', () => {
    const sent = rememberBeacon([], beaconRecord(board('mine'), '46'))
    expect(mayBeOwnBeacon(sent, '47', '46')).toBe(true)
    expect(isOwnBeacon(sent, '47', '46', onDisk(board('mine'), 47))).toBe(true)
  })

  it('treats a different board at the next rev as another window', () => {
    const sent = rememberBeacon([], beaconRecord(board('mine'), '46'))
    expect(isOwnBeacon(sent, '47', '46', onDisk(board('theirs'), 47))).toBe(false)
  })

  it('treats a rev more than one ahead as another window', () => {
    const sent = rememberBeacon([], beaconRecord(board('mine'), '46'))
    expect(mayBeOwnBeacon(sent, '48', '46')).toBe(false)
    expect(isOwnBeacon(sent, '48', '46', onDisk(board('mine'), 48))).toBe(false)
  })

  it('does nothing without a beacon from that rev', () => {
    expect(mayBeOwnBeacon([], '47', '46')).toBe(false)
    const older = rememberBeacon([], beaconRecord(board('mine'), '45'))
    expect(mayBeOwnBeacon(older, '47', '46')).toBe(false)
  })

  it('matches any of several beacons sent from the same rev', () => {
    let sent = rememberBeacon([], beaconRecord(board('first'), '46'))
    sent = rememberBeacon(sent, beaconRecord(board('second'), '46'))
    expect(isOwnBeacon(sent, '47', '46', onDisk(board('first'), 47))).toBe(true)
  })

  it('forgets beacons from an older rev once a newer base is used', () => {
    let sent = rememberBeacon([], beaconRecord(board('old'), '45'))
    sent = rememberBeacon(sent, beaconRecord(board('new'), '46'))
    expect(sent).toHaveLength(1)
    expect(sent[0].base).toBe(46)
  })

  it('knows its own first save on a board that had no file yet', () => {
    const sent = rememberBeacon([], beaconRecord(board('mine'), null))
    expect(isOwnBeacon(sent, '1', null, onDisk(board('mine'), 1))).toBe(true)
    expect(isOwnBeacon(sent, '1', null, onDisk(board('theirs'), 1))).toBe(false)
    expect(isOwnBeacon(sent, '1', '', onDisk(board('mine'), 1))).toBe(true)
  })

  it('records nothing without a snapshot', () => {
    expect(beaconRecord(null, '4')).toBe(null)
    expect(rememberBeacon([], null)).toEqual([])
  })
})
