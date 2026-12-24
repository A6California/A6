import { describe, expect, it, vi } from 'vitest'
import { executeVoiceTool, inferBoardWorkKind } from '../src/services/emVoiceTools.js'

const SAMPLE_SHAPES = [
  { id: 's1', type: 'note', x: 100, y: 100, w: 200, h: 160, props: { content: 'Harbor photo sequence notes' } },
  { id: 's2', type: 'document', x: 500, y: 200, w: 320, h: 400, props: { title: 'Editorial Brief', content: 'Lead with quiet ocean spread.' } },
  { id: 's3', type: 'image', x: 1600, y: 900, w: 400, h: 300, props: { alt: 'Dawn boats' }, meta: { visualSummary: 'Small fishing boat at dawn' } },
]

function mockCollect(selectedIds = ['s1']) {
  const selectedSet = new Set(selectedIds)
  return () => ({
    shapes: SAMPLE_SHAPES,
    selectedIds,
    selectedShapes: SAMPLE_SHAPES.filter((s) => selectedSet.has(s.id)),
    viewport: { x: 0, y: 0, width: 1000, height: 800 },
    camera: { x: 0, y: 0, z: 1 },
  })
}

describe('emVoiceTools', () => {
  it('focuses and highlights items by ID or text query while respecting cameraFollow lock', async () => {
    const navCalls = []
    const noteEmCameraMove = vi.fn()
    const navigate = vi.fn((_editor, params) => {
      navCalls.push(params)
      return { success: true, camera: { x: -50, y: -50, z: 1.1 } }
    })

    const res = await executeVoiceTool({
      name: 'focus_on_items',
      args: { query: 'editorial', label: 'Brief' },
      context: {
        editor: {},
        cameraFollow: true,
        noteEmCameraMove,
        collect: mockCollect(),
        navigate,
      },
    })
    expect(res).toEqual({ ok: true, focused: 1, cameraMoved: true })
    expect(noteEmCameraMove).toHaveBeenCalledTimes(1)
    expect(navCalls).toEqual([
      { operation: 'highlight_group', shape_ids: ['s2'], label: 'Brief', ttlMs: 8000 },
      { operation: 'focus', shape_ids: ['s2'] },
    ])

    navCalls.length = 0
    const locked = await executeVoiceTool({
      name: 'focus_on_items',
      args: { shapeIds: ['s1'] },
      context: {
        editor: {},
        cameraFollow: false,
        noteEmCameraMove,
        collect: mockCollect(),
        navigate,
      },
    })
    expect(locked).toEqual({ ok: true, highlighted: 1, cameraMoved: false, reason: 'camera_locked' })
    expect(navCalls).toEqual([
      { operation: 'highlight_group', shape_ids: ['s1'], label: undefined, ttlMs: 8000 },
    ])
  })

  it('adjusts view, highlights, tours items, and switches canvas layout', async () => {
    const navigate = vi.fn((_editor, params) => ({
      success: true,
      camera: { x: 0, y: 0, z: params.level || 1.25 },
      highlighted: params.shape_ids?.length || 0,
      narrated: params.shape_ids?.length || 0,
    }))
    const setCanvasLayout = vi.fn(() => true)
    const noteEmCameraMove = vi.fn()

    expect(await executeVoiceTool({
      name: 'adjust_view',
      args: { action: 'zoom_in' },
      context: { editor: {}, cameraFollow: true, noteEmCameraMove, navigate },
    })).toMatchObject({ ok: true, action: 'zoom_in' })
    expect(navigate).toHaveBeenLastCalledWith({}, { operation: 'zoom_in' })

    expect(await executeVoiceTool({
      name: 'adjust_view',
      args: { action: 'fit_board' },
      context: { editor: {}, cameraFollow: false, navigate },
    })).toMatchObject({ ok: false, reason: 'camera_locked' })

    expect(await executeVoiceTool({
      name: 'tour_items',
      args: { shapeIds: ['s1', 's2'], holdMs: 900 },
      context: { editor: {}, cameraFollow: true, noteEmCameraMove, navigate },
    })).toEqual({ ok: true, visited: 2 })

    expect(await executeVoiceTool({
      name: 'set_canvas_layout',
      args: { view: 'full_canvas' },
      context: { setCanvasLayout },
    })).toEqual({ ok: true, view: 'full_canvas' })
    expect(setCanvasLayout).toHaveBeenCalledWith('full_canvas')
  })

  it('reads board items across selection, viewport, and queries, and captures board images', async () => {
    const readSel = await executeVoiceTool({
      name: 'read_board_items',
      args: { scope: 'selection' },
      context: { editor: {}, collect: mockCollect(['s2']) },
    })
    expect(readSel).toMatchObject({ ok: true, count: 1 })
    expect(readSel.items[0]).toMatchObject({ id: 's2', type: 'document' })
    expect(readSel.items[0].text).toContain('Editorial Brief')

    const readVp = await executeVoiceTool({
      name: 'read_board_items',
      args: { scope: 'viewport' },
      context: { editor: {}, collect: mockCollect([]) },
    })
    expect(readVp.items.map((i) => i.id)).toEqual(['s1', 's2'])

    const sendImage = vi.fn()
    const lookRes = await executeVoiceTool({
      name: 'look_at_board',
      args: { target: 'view' },
      context: {
        editor: {},
        sendImage,
        captureGlance: vi.fn(async () => ({
          ok: true,
          dataUrl: 'data:image/jpeg;base64,abc',
          legend: '[Glance: the view]',
          shapeCount: 2,
        })),
      },
    })
    expect(lookRes).toEqual({ ok: true, target: 'view', legend: '[Glance: the view]', shapeCount: 2 })
    expect(sendImage).toHaveBeenCalledWith('data:image/jpeg;base64,abc', '[Glance: the view]')
  })

  it('classifies work_on_board kind cleanly and delegates board work fast or in background', async () => {
    expect(inferBoardWorkKind('Anything at all', 'research')).toBe('research')
    expect(inferBoardWorkKind('Move the sticky note closer to the doc')).toBe('quick_edit')
    expect(inferBoardWorkKind('Research recent AI interaction papers on arXiv')).toBe('research')
    expect(inferBoardWorkKind('Create a full timeline diagram comparing Q1-Q4 releases')).toBe('build')

    const startSpy = vi.fn(async () => ({ ok: true, summary: 'Added one sticky.' }))
    const fast = await executeVoiceTool({
      name: 'work_on_board',
      args: { instruction: 'Add a yellow sticky for shipping.' },
      context: { startBoardWork: startSpy },
    })
    expect(startSpy).toHaveBeenCalledWith('Add a yellow sticky for shipping.', { kind: 'quick_edit' })
    expect(fast).toEqual({ ok: true, completed: true, kind: 'quick_edit', summary: 'Added one sticky.' })

    vi.useFakeTimers()
    const slowPromise = executeVoiceTool({
      name: 'work_on_board',
      args: { instruction: 'Research solar kiln efficiency and build a layout.' },
      context: {
        startBoardWork: () => new Promise(() => {}),
      },
    })
    await vi.advanceTimersByTimeAsync(100)
    const slow = await slowPromise
    vi.useRealTimers()
    expect(slow).toMatchObject({
      ok: true,
      status: 'running_in_background',
      completed: false,
      landedOnBoard: false,
      started: true,
      runningInBackground: true,
      kind: 'research',
    })
    expect(slow.note).toContain('NOT DONE YET')

    const answerBoardApproval = vi.fn(() => true)
    expect(await executeVoiceTool({
      name: 'answer_board_approval',
      args: { approved: true },
      context: { answerBoardApproval },
    })).toEqual({ ok: true, approved: true })
    expect(answerBoardApproval).toHaveBeenCalledWith(true)

    const stopBoardWork = vi.fn(() => true)
    expect(await executeVoiceTool({
      name: 'stop_board_work',
      args: {},
      context: { stopBoardWork },
    })).toEqual({ ok: true, stopped: true })
  })

  it('attaches live boardWorkInProgress to read_board_items and look_at_board when background work is running', async () => {
    const runningStatus = { running: true, kind: 'build', elapsedSec: 7, activity: 'Rewriting brief…', boardSurfaceId: 'home' }

    const readRunning = await executeVoiceTool({
      name: 'read_board_items',
      args: { scope: 'selection' },
      context: {
        editor: {},
        collect: mockCollect(['s2']),
        getBoardWorkStatus: () => runningStatus,
      },
    })
    expect(readRunning.boardWorkInProgress).toEqual(runningStatus)

    const readIdle = await executeVoiceTool({
      name: 'read_board_items',
      args: { scope: 'selection' },
      context: {
        editor: {},
        collect: mockCollect(['s2']),
        getBoardWorkStatus: () => null,
      },
    })
    expect(readIdle.boardWorkInProgress).toBeUndefined()

    const lookRunning = await executeVoiceTool({
      name: 'look_at_board',
      args: { target: 'view' },
      context: {
        editor: {},
        getBoardWorkStatus: () => runningStatus,
        sendImage: vi.fn(),
        captureGlance: vi.fn(async () => ({
          ok: true,
          dataUrl: 'data:image/jpeg;base64,abc',
          legend: '[Glance]',
          shapeCount: 1,
        })),
      },
    })
    expect(lookRunning.boardWorkInProgress).toEqual(runningStatus)
  })

  it('routes find_places, go_to (with focusAfter), and expanded set_canvas_layout views', async () => {
    const findPlaces = vi.fn(async (args) => ({ ok: true, boards: [{ id: 'launch-plan', title: 'Launch Plan' }], echo: args.query }))
    const found = await executeVoiceTool({
      name: 'find_places',
      args: { query: 'launch', kind: 'boards' },
      context: { editor: {}, collect: mockCollect([]), findPlaces },
    })
    expect(found.ok).toBe(true)
    expect(findPlaces).toHaveBeenCalledWith(expect.objectContaining({ query: 'launch', kind: 'boards' }))

    const navigate = vi.fn(() => ({ success: true, camera: { x: 0, y: 0, z: 1 } }))
    const navigateAppTo = vi.fn(async (_args, opts) => {
      await opts.focusAfter?.('Editorial')
      return { ok: true, target: 'board', ready: true }
    })
    const navRes = await executeVoiceTool({
      name: 'go_to',
      args: { target: 'board', query: 'Launch Plan', focusQuery: 'Editorial' },
      context: {
        editor: {},
        cameraFollow: true,
        collect: mockCollect([]),
        navigate,
        navigateAppTo,
      },
    })
    expect(navRes).toEqual({ ok: true, target: 'board', ready: true })
    expect(navigate).toHaveBeenCalledWith({}, { operation: 'focus', shape_ids: ['s2'] })

    const setCanvasLayout = vi.fn(() => true)
    for (const view of ['open_notes', 'close_notes', 'notes_focus', 'close_settings', 'open_board_switcher']) {
      expect(await executeVoiceTool({
        name: 'set_canvas_layout',
        args: { view },
        context: { setCanvasLayout },
      })).toEqual({ ok: true, view })
      expect(setCanvasLayout).toHaveBeenLastCalledWith(view)
    }
  })

  it('enforces literal boolean approvals, off-board guards, locked metadata, strict filters, and honest failures', async () => {
    const answerBoardApproval = vi.fn(async () => ({ ok: true }))
    const badBool = await executeVoiceTool({
      name: 'answer_board_approval',
      args: { approved: 'false' },
      context: { answerBoardApproval },
    })
    expect(badBool.ok).toBe(false)
    expect(answerBoardApproval).not.toHaveBeenCalled()

    const offBoard = await executeVoiceTool({
      name: 'read_board_items',
      args: { scope: 'all' },
      context: { surfaceId: '', editor: {}, collect: mockCollect([]) },
    })
    expect(offBoard.ok).toBe(false)

    const collectWithLock = () => ({
      shapes: [{ id: 'l1', type: 'note', x: 10, y: 20, w: 200, h: 100, locked: true, props: { content: 'Pinned' } }],
      selectedShapes: [],
      viewport: { x: 0, y: 0, width: 1000, height: 800 },
    })
    const lockedRead = await executeVoiceTool({
      name: 'read_board_items',
      args: { scope: 'all' },
      context: { editor: {}, collect: collectWithLock },
    })
    expect(lockedRead.items[0].isLocked).toBe(true)

    const missingFilter = await executeVoiceTool({
      name: 'read_board_items',
      args: { query: 'does-not-exist' },
      context: { editor: {}, collect: collectWithLock },
    })
    expect(missingFilter.items).toEqual([])

    const failedWork = await executeVoiceTool({
      name: 'work_on_board',
      args: { instruction: 'Edit note' },
      context: { surfaceId: 'home', startBoardWork: async () => ({ ok: false, summary: 'Board busy.' }) },
    })
    expect(failedWork).toMatchObject({ ok: false, completed: false, error: 'Board busy.' })
  })
})
