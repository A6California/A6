import { describe, expect, it } from 'vitest'
import { matchedLine, PINNED_LIMIT, RECENT_LIMIT, shortAgo, sidebarLists, switcherResults } from '../src/lib/sidebar-lists.js'

const board = (id, editedAt, extra = {}) => ({ id, kind: 'project', title: id, canvasId: `project-${id}`, editedAt, createdAt: 1000 - editedAt, ...extra })

describe('sidebar lists', () => {
  it('orders Recent by last edit, not creation, and caps it', () => {
    const boards = Array.from({ length: 30 }, (_, i) => board(`b${i}`, i))
    const { recent, total, transient } = sidebarLists(boards)
    expect(recent).toHaveLength(RECENT_LIMIT)
    expect(recent[0].id).toBe('b29')
    expect(recent.at(-1).id).toBe(`b${30 - RECENT_LIMIT}`)
    expect(total).toBe(30)
    expect(transient).toBeNull()
  })

  it('keeps pins out of Recent, caps them, and counts the rest', () => {
    const pins = Array.from({ length: 8 }, (_, i) => board(`p${i}`, 100 + i, { starred: true }))
    const { pinned, morePins, recent } = sidebarLists([...pins, board('r', 5)])
    expect(pinned).toHaveLength(PINNED_LIMIT)
    expect(morePins).toBe(8 - PINNED_LIMIT)
    expect(recent.map((b) => b.id)).toEqual(['r'])
    expect(sidebarLists(pins, { showAllPins: true }).pinned).toHaveLength(8)
  })

  it('shows an open pin past the cap in Pinned, not as a loose row', () => {
    const pins = Array.from({ length: 8 }, (_, i) => board(`p${i}`, 100 + i, { starred: true }))
    const { pinned, transient } = sidebarLists(pins, { activeId: 'p0' })
    expect(pinned.at(-1).id).toBe('p0')
    expect(transient).toBeNull()
  })

  it('gives an old or archived open board a temporary row', () => {
    const boards = [...Array.from({ length: 20 }, (_, i) => board(`b${i}`, 100 + i)), board('old', 1), board('gone', 2, { archived: true })]
    expect(sidebarLists(boards, { activeId: 'old' }).transient.id).toBe('old')
    const archived = sidebarLists(boards, { activeId: 'gone' })
    expect(archived.transient.id).toBe('gone')
    expect(archived.archivedCount).toBe(1)
    expect(archived.recent.some((b) => b.archived)).toBe(false)
    expect(sidebarLists(boards, { activeId: 'b19' }).transient).toBeNull()
  })

  it('lifts a board with a waiting result to the top of Recent, as Pick up does', () => {
    const boards = [...Array.from({ length: 20 }, (_, i) => board(`b${i}`, 100 + i)), { id: 'home', kind: 'home', title: 'Inbox', canvasId: 'home', editedAt: 1 }]
    const { recent } = sidebarLists(boards, { ready: { home: 2 } })
    expect(recent[0].id).toBe('home')
  })
})

describe('short ages', () => {
  const now = Date.UTC(2026, 9, 11, 12)
  it('reads like 1m, 2h, 3d, 4mo, 1y', () => {
    expect(shortAgo(now - 20_000, now)).toBe('now')
    expect(shortAgo(now - 60_000, now)).toBe('1m')
    expect(shortAgo(now - 2 * 3600_000, now)).toBe('2h')
    expect(shortAgo(now - 3 * 86400_000, now)).toBe('3d')
    expect(shortAgo(now - 125 * 86400_000, now)).toBe('4mo')
    expect(shortAgo(now - 400 * 86400_000, now)).toBe('1y')
    expect(shortAgo(null, now)).toBe('')
  })
})

describe('board switcher', () => {
  const boards = [
    board('nordlys', 5, { title: 'Client — Nordlys', lines: ['Fjord palette'] }),
    board('tromso', 9, { title: 'Café trip', words: 'northern lights itinerary' }),
    board('pin', 1, { title: 'Pricing', starred: true }),
    board('gone', 20, { title: 'Tromsø old', archived: true }),
  ]
  it('leads with the newest edits, then pinned, then older, when empty', () => {
    expect(switcherResults(boards, '').map((b) => [b.id, b.group])).toEqual([['tromso', 'Recent'], ['nordlys', 'Recent'], ['pin', 'Pinned']])
    const many = Array.from({ length: 8 }, (_, i) => board(`b${i}`, 100 - i))
    expect(switcherResults([...many, boards[2]], '').map((b) => b.group)).toEqual([...Array(5).fill('Recent'), 'Pinned', 'Older', 'Older', 'Older'])
  })
  it('uses the Desk matcher: accents, case, and words on the board', () => {
    expect(switcherResults(boards, 'CAFE').map((b) => b.id)).toEqual(['tromso'])
    expect(switcherResults(boards, 'LIGHTS').map((b) => b.id)).toEqual(['tromso'])
    expect(switcherResults(boards, 'fjord').map((b) => b.id)).toEqual(['nordlys'])
  })
  it('shows the matching line only when the name does not match', () => {
    expect(matchedLine(boards[0], 'fjord')).toBe('Fjord palette')
    expect(matchedLine(boards[0], 'nordlys')).toBe('')
  })
})
