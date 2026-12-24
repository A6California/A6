// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyWorkspaceView,
  describeAppLocation,
  findAppPlaces,
  getAppNavigator,
  navigateAppTo,
  parseNaturalDate,
  registerAppNavigator,
} from '../src/services/appNavigator.js'
import { notesPane, useNotesPane } from '../src/services/notesPane.js'
import { todayDateKey } from '../src/utils/dateUtils.js'

const SAMPLE_BOARDS = [
  {
    id: 'launch-plan',
    surfaceId: 'project-launch-plan',
    kind: 'project',
    title: 'Launch Plan',
    href: '/project/launch-plan',
    lines: ['Press kit and demo'],
    words: 240,
  },
  {
    id: 'q1-design',
    surfaceId: 'project-q1-design',
    kind: 'project',
    title: 'Q1 Design System',
    href: '/project/q1-design',
    lines: ['Tokens and spacing'],
    words: 120,
  },
  {
    id: 'q2-design',
    surfaceId: 'project-q2-design',
    kind: 'project',
    title: 'Q2 Design Spec',
    href: '/project/q2-design',
    lines: ['Layout grids'],
    words: 90,
  },
]

function mockFetchFor({ boards = SAMPLE_BOARDS, days = [] } = {}) {
  return vi.fn(async (url) => {
    if (String(url).startsWith('/api/boards/index')) {
      return { ok: true, json: async () => ({ boards }) }
    }
    if (String(url).startsWith('/api/home')) {
      return { ok: true, json: async () => ({ days }) }
    }
    return { ok: false, json: async () => ({}) }
  })
}

describe('appNavigator', () => {
  let navControls

  beforeEach(() => {
    navControls = {
      navigate: vi.fn(),
      setEmOpen: vi.fn(),
      setSidebarVisible: vi.fn(),
      openSettings: vi.fn(),
      closeSettings: vi.fn(),
      openSwitcher: vi.fn(),
      closeSwitcher: vi.fn(),
      getState: vi.fn(() => ({ surfaceId: 'daily-2026-12-18' })),
    }
    registerAppNavigator(navControls)
    notesPane.close()
    useNotesPane.setState({ board: null, open: false, focus: false, target: 'journal' })
  })

  afterEach(() => {
    registerAppNavigator({})
    notesPane.close()
    useNotesPane.setState({ board: null, open: false, focus: false, target: 'journal' })
  })

  it('describes Desk, Inbox, Daily, Project, and unknown routes cleanly', () => {
    expect(describeAppLocation('/')).toEqual({ kind: 'desk', surfaceId: '', pathname: '/' })
    expect(describeAppLocation('/home')).toEqual({ kind: 'inbox', surfaceId: 'home', pathname: '/home' })
    expect(describeAppLocation('/canvas/2026-12-18')).toEqual({
      kind: 'daily',
      date: '2026-12-18',
      surfaceId: 'daily-2026-12-18',
      pathname: '/canvas/2026-12-18',
    })
    expect(describeAppLocation('/project/launch-plan')).toEqual({
      kind: 'project',
      id: 'launch-plan',
      surfaceId: 'project-launch-plan',
      pathname: '/project/launch-plan',
    })
    expect(describeAppLocation('/other/path')).toEqual({ kind: 'other', surfaceId: '', pathname: '/other/path' })
  })

  it('parses ISO dates, relative days, and weekday names', () => {
    // 2026-12-18 is a Friday
    const friday = new Date(2026, 11, 18, 10, 0, 0)
    expect(parseNaturalDate('2026-12-01', friday)).toBe('2026-12-01')
    expect(parseNaturalDate('2026-02-31', friday)).toBeNull()
    expect(parseNaturalDate('today', friday)).toBe('2026-12-18')
    expect(parseNaturalDate('yesterday', friday)).toBe('2026-12-17')
    expect(parseNaturalDate('tomorrow', friday)).toBe('2026-12-19')
    expect(parseNaturalDate('monday', friday)).toBe('2026-12-14')
    expect(parseNaturalDate('last friday', friday)).toBe('2026-12-11')
    expect(parseNaturalDate('friday', friday)).toBe('2026-12-18')
    expect(parseNaturalDate('not-a-date', friday)).toBeNull()
  })

  it('discovers boards, daily logs, notes, and settings via findAppPlaces', async () => {
    const fetchImpl = mockFetchFor({
      days: [
        { day: '2026-12-18', label: 'Today', hasBoard: true, note: 'Morning voice notes' },
        { day: '2026-12-17', label: 'Yesterday', hasBoard: true, note: 'Kiln test' },
      ],
    })
    const canvasContext = {
      shapes: [
        { id: 'doc-1', type: 'document', props: { title: 'Editorial Brief' } },
        { id: 'sticky-1', type: 'note', props: { text: 'Raw sticky' } },
      ],
    }

    const all = await findAppPlaces({ query: '', kind: 'all', fetchImpl, canvasContext })
    expect(all.ok).toBe(true)
    expect(all.boards.map((b) => b.id)).toEqual(['launch-plan', 'q1-design', 'q2-design'])
    expect(all.daily.map((d) => d.day)).toEqual(['2026-12-18', '2026-12-17'])
    expect(all.notes.map((n) => n.title)).toContain('Board journal')
    expect(all.notes.map((n) => n.title)).toContain('Editorial Brief')
    expect(all.settings.length).toBeGreaterThan(0)

    const voiceSettings = await findAppPlaces({ query: 'voice', kind: 'settings', fetchImpl, canvasContext })
    expect(voiceSettings.boards).toBeUndefined()
    expect(voiceSettings.settings.some((s) => s.id.includes('voice'))).toBe(true)
  })

  it('navigates across Desk, Inbox, Today, Daily, Back, and Settings', async () => {
    const fetchImpl = mockFetchFor()
    const waitForBoard = vi.fn(async () => true)
    const focusAfter = vi.fn(async () => {})

    const desk = await navigateAppTo({ target: 'desk' }, { fetchImpl, waitForBoard })
    expect(desk).toEqual({
      ok: true,
      target: 'desk',
      location: { kind: 'desk', surfaceId: '', pathname: '/' },
      ephemeral: true,
    })
    expect(navControls.closeSettings).toHaveBeenCalled()
    expect(navControls.closeSwitcher).toHaveBeenCalled()
    expect(navControls.navigate).toHaveBeenCalledWith('/')

    const inbox = await navigateAppTo({ target: 'inbox', focusQuery: 'inbox brief' }, { fetchImpl, waitForBoard, focusAfter })
    expect(inbox).toEqual({ ok: true, target: 'inbox', surfaceId: 'home', ready: true })
    expect(navControls.navigate).toHaveBeenCalledWith('/home')
    expect(waitForBoard).toHaveBeenCalledWith('home', { timeoutMs: 4000, requireTracked: true })
    expect(focusAfter).toHaveBeenCalledWith('inbox brief')

    const today = await navigateAppTo({ target: 'today' }, { fetchImpl, waitForBoard })
    const todayKey = todayDateKey()
    expect(today).toEqual({ ok: true, target: 'daily', date: todayKey, surfaceId: `daily-${todayKey}`, ready: true })
    expect(navControls.navigate).toHaveBeenCalledWith(`/canvas/${todayKey}`)

    const daily = await navigateAppTo({ target: 'daily', date: '2026-12-10' }, { fetchImpl, waitForBoard })
    expect(daily).toEqual({ ok: true, target: 'daily', date: '2026-12-10', surfaceId: 'daily-2026-12-10', ready: true })

    const badDaily = await navigateAppTo({ target: 'daily', date: 'not-a-date' }, { fetchImpl, waitForBoard })
    expect(badDaily.ok).toBe(false)

    const back = await navigateAppTo({ target: 'back' }, { fetchImpl, waitForBoard })
    expect(back).toEqual({ ok: true, target: 'back' })
    expect(navControls.navigate).toHaveBeenCalledWith(-1)

    const settings = await navigateAppTo({ target: 'settings', query: 'voice' }, { fetchImpl, waitForBoard })
    expect(settings.ok).toBe(true)
    expect(settings.target).toBe('settings')
    expect(navControls.openSettings).toHaveBeenCalled()
  })

  it('handles board navigation exact, fuzzy, ambiguous, and missing matches', async () => {
    const fetchImpl = mockFetchFor()
    const waitForBoard = vi.fn(async () => true)
    const focusAfter = vi.fn(async () => {})

    const exact = await navigateAppTo(
      { target: 'board', query: 'Launch Plan', focusQuery: 'Demo' },
      { fetchImpl, waitForBoard, focusAfter },
    )
    expect(exact).toEqual({
      ok: true,
      target: 'board',
      board: { id: 'launch-plan', surfaceId: 'project-launch-plan', title: 'Launch Plan', href: '/project/launch-plan' },
      ready: true,
    })
    expect(focusAfter).toHaveBeenCalledWith('Demo')

    const fuzzy = await navigateAppTo({ target: 'board', query: 'press kit' }, { fetchImpl, waitForBoard })
    expect(fuzzy.ok).toBe(true)
    expect(fuzzy.board.id).toBe('launch-plan')

    const ambiguous = await navigateAppTo({ target: 'board', query: 'design' }, { fetchImpl, waitForBoard })
    expect(ambiguous.ok).toBe(false)
    expect(ambiguous.ambiguous).toBe(true)
    expect(ambiguous.matches.map((m) => m.id)).toEqual(['q1-design', 'q2-design'])

    const missing = await navigateAppTo({ target: 'board', query: 'nonexistent board' }, { fetchImpl, waitForBoard })
    expect(missing).toEqual({ ok: false, error: 'No matching board found.' })
  })

  it('opens Notes journal and documents when on a board and rejects when off-board', async () => {
    const canvasContext = {
      shapes: [
        { id: 'doc-brief', type: 'document', props: { title: 'Product Strategy' } },
      ],
    }

    const journal = await navigateAppTo({ target: 'notes_journal' }, { canvasContext })
    expect(journal).toEqual({ ok: true, target: 'notes_journal' })
    expect(useNotesPane.getState().open).toBe(true)
    expect(useNotesPane.getState().target).toBe('journal')

    const doc = await navigateAppTo({ target: 'notes_doc', query: 'strategy' }, { canvasContext })
    expect(doc).toEqual({ ok: true, target: 'notes_doc', noteId: 'doc-brief', title: 'Product Strategy' })
    expect(useNotesPane.getState().open).toBe(true)
    expect(useNotesPane.getState().target).toBe('doc-brief')

    const missingDoc = await navigateAppTo({ target: 'notes_doc', query: 'nope' }, { canvasContext })
    expect(missingDoc.ok).toBe(false)

    navControls.getState.mockReturnValue({ surfaceId: '' })
    useNotesPane.setState({ board: null })
    const offBoard = await navigateAppTo({ target: 'notes_journal' }, { canvasContext })
    expect(offBoard.ok).toBe(false)
  })

  it('rejects missing note IDs, ambiguous note queries, and timed-out board loads honestly', async () => {
    const fetchImpl = mockFetchFor()
    const timeoutWait = vi.fn(async () => false)
    const timedOut = await navigateAppTo({ target: 'board', query: 'Launch Plan' }, { fetchImpl, waitForBoard: timeoutWait })
    expect(timedOut).toMatchObject({ ok: false, ready: false, loading: true })

    const canvasContext = {
      shapes: [
        { id: 'doc-a', type: 'document', props: { title: 'Design Brief Alpha' } },
        { id: 'doc-b', type: 'document', props: { title: 'Design Brief Beta' } },
      ],
    }
    expect((await navigateAppTo({ target: 'notes_doc', noteId: 'missing-id' }, { canvasContext })).ok).toBe(false)
    const ambig = await navigateAppTo({ target: 'notes_doc', query: 'design brief' }, { canvasContext })
    expect(ambig).toMatchObject({ ok: false, ambiguous: true })
    expect(ambig.matches).toHaveLength(2)
  })

  it('applies workspace views and reports errors when navigator is unregistered', async () => {
    expect(applyWorkspaceView('open_notes')).toBe(true)
    expect(useNotesPane.getState().open).toBe(true)
    expect(useNotesPane.getState().target).toBe('journal')
    expect(applyWorkspaceView('close_notes')).toBe(true)
    expect(useNotesPane.getState().open).toBe(false)
    expect(applyWorkspaceView('open_board_switcher')).toBe(true)
    expect(navControls.openSwitcher).toHaveBeenCalled()
    expect(applyWorkspaceView('close_settings')).toBe(true)
    expect(navControls.closeSettings).toHaveBeenCalled()
    expect(applyWorkspaceView('full_canvas')).toBe(true)
    expect(navControls.setEmOpen).toHaveBeenCalledWith(false)
    expect(navControls.setSidebarVisible).toHaveBeenCalledWith(false)
    expect(applyWorkspaceView('unknown_view')).toBe(false)

    registerAppNavigator({})
    expect(getAppNavigator().navigate).toBeNull()
    const failed = await navigateAppTo({ target: 'desk' })
    expect(failed.ok).toBe(false)
  })
})
