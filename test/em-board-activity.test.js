import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import {
  __resetBoardActivityForTests,
  applyBoardActivityEvent,
  boardSurfaceId,
  buildBoardActivityMap,
  clearBoardAttention,
  desktopTurnNotification,
  getBoardAttentionSnapshot,
  getRunningJobsSnapshot,
  hasOtherBoardAttention,
  inAppTurnNotice,
  markBoardViewed,
  noteBoardAttention,
  noteRunningJob,
  surfaceIdFromPath,
} from '../src/services/emBoardActivity.js'
import {
  __resetThreadTurnsForTests,
  activeTurnBoardsSummary,
  beginThreadTurn,
  boardTask,
  endThreadTurn,
  setBoardTask,
  setThreadQueue,
  setThreadTurnApproval,
  setThreadTurnWaiting,
  threadQueue,
} from '../src/services/emTurnThreads.js'
import { desktopJobNotification } from '../src/desktop/job-notify.js'
import { rmTempRoot, tempCtx } from './helpers.js'

describe('unified board activity state (emBoardActivity)', () => {
  beforeEach(() => {
    __resetBoardActivityForTests()
    __resetThreadTurnsForTests()
  })

  it('normalizes pin threads and route paths to board surfaceIds', () => {
    expect(boardSurfaceId('project-q4.pin-abc')).toBe('project-q4')
    expect(boardSurfaceId('home')).toBe('home')
    expect(surfaceIdFromPath('/home')).toBe('home')
    expect(surfaceIdFromPath('/canvas/2026-12-03')).toBe('daily-2026-12-03')
    expect(surfaceIdFromPath('/project/q4')).toBe('project-q4')
    expect(surfaceIdFromPath('/')).toBeNull()
  })

  it('prioritizes attention over working, rolls up pin threads, and clears unread done on view', () => {
    const turn = beginThreadTurn('project-a.pin-1', { rows: [] })
    expect(activeTurnBoardsSummary()).toEqual({
      'project-a': { busy: true, waitingForBoard: false, hasApproval: false },
    })

    let map = buildBoardActivityMap({ activeTurns: activeTurnBoardsSummary() })
    expect(map.byBoard['project-a']).toMatchObject({ state: 'working', reason: 'working' })
    expect(map.attentionMap).toEqual({})

    setThreadTurnWaiting('project-a.pin-1', true)
    map = buildBoardActivityMap({ activeTurns: activeTurnBoardsSummary() })
    expect(map.byBoard['project-a']).toMatchObject({ state: 'attention', reason: 'board_wait' })
    expect(map.attentionMap).toEqual({ 'project-a': 1 })
    expect(hasOtherBoardAttention(map.byBoard, 'project-b')).toBe(true)
    expect(hasOtherBoardAttention(map.byBoard, 'project-a')).toBe(false)

    setThreadTurnWaiting('project-a.pin-1', false)
    setThreadTurnApproval('project-a.pin-1', { approvalId: 'ap-1' })
    map = buildBoardActivityMap({ activeTurns: activeTurnBoardsSummary() })
    expect(map.byBoard['project-a']).toMatchObject({ state: 'attention', reason: 'approval' })

    endThreadTurn('project-a.pin-1', turn)
    noteBoardAttention('project-a', { reason: 'done', boardTitle: 'Alpha' })
    map = buildBoardActivityMap({
      activeTurns: activeTurnBoardsSummary(),
      attention: getBoardAttentionSnapshot(),
    })
    expect(map.byBoard['project-a']).toMatchObject({ state: 'attention', reason: 'done' })

    // Viewing the board clears unread done.
    markBoardViewed('project-a')
    map = buildBoardActivityMap({
      activeTurns: activeTurnBoardsSummary(),
      attention: getBoardAttentionSnapshot(),
    })
    expect(map.byBoard['project-a']).toBeUndefined()
  })

  it('tracks running jobs and runtime SSE events without leaving stale state', () => {
    applyBoardActivityEvent({ type: 'job_progress', surfaceId: 'home', jobId: 'j1', status: 'running' })
    let map = buildBoardActivityMap({ runningJobs: getRunningJobsSnapshot(), attention: getBoardAttentionSnapshot() })
    expect(map.byBoard.home).toMatchObject({ state: 'working' })

    applyBoardActivityEvent({ type: 'job_ready', surfaceId: 'home', jobId: 'j1', status: 'done' })
    map = buildBoardActivityMap({
      readyBoards: [{ surfaceId: 'home', count: 1 }],
      runningJobs: getRunningJobsSnapshot(),
      attention: getBoardAttentionSnapshot(),
    })
    expect(map.byBoard.home).toMatchObject({ state: 'attention', reason: 'job_ready', count: 1 })

    // Turn done while on another board marks attention; turn done on open board stays quiet.
    applyBoardActivityEvent({ type: 'turn_done', surfaceId: 'project-x', boardTitle: 'X' }, { openBoard: 'home' })
    expect(getBoardAttentionSnapshot().get('project-x')?.reason).toBe('done')
    applyBoardActivityEvent({ type: 'turn_done', surfaceId: 'home', boardTitle: 'Inbox' }, { openBoard: 'home' })
    expect(getBoardAttentionSnapshot().has('home')).toBe(false)

    // Explicit clear works by reason or all.
    noteRunningJob('project-y', 'j2', true)
    noteRunningJob('project-y', 'j2', false)
    clearBoardAttention('project-x')
    expect(getBoardAttentionSnapshot().has('project-x')).toBe(false)
  })

  it('keeps thread queues and board tasks intact across board switches', () => {
    setThreadQueue('project-a', [{ id: 'q1', text: 'also check pricing' }])
    setBoardTask('project-a', { taskId: 't1', title: 'Organize', steps: [] })
    expect(threadQueue('project-a')).toEqual([{ id: 'q1', text: 'also check pricing' }])
    expect(threadQueue('project-b')).toEqual([])
    expect(boardTask('project-a')?.taskId).toBe('t1')
    expect(boardTask('project-b')).toBeNull()
  })

  it('formats in-app and Mac notifications for board_wait, approval, and turn_done', () => {
    const waitEvent = { type: 'turn_attention', reason: 'board_wait', surfaceId: 'project-q4', boardTitle: 'Q4 Plan', href: '/project/q4' }
    expect(inAppTurnNotice(waitEvent, { onBoard: false, hidden: false })).toMatchObject({
      title: 'Changes ready on Q4 Plan',
      route: '/project/q4',
    })
    expect(inAppTurnNotice(waitEvent, { onBoard: true, hidden: false })).toBeNull()
    expect(inAppTurnNotice(waitEvent, { onBoard: false, hidden: true })).toBeNull()

    expect(desktopTurnNotification(waitEvent, { focused: false })).toMatchObject({
      title: 'Changes ready on Q4 Plan',
      route: '/project/q4',
    })
    expect(desktopTurnNotification(waitEvent, { focused: true })).toBeNull()
    expect(desktopJobNotification(waitEvent, { focused: false })).toMatchObject({
      title: 'Changes ready on Q4 Plan',
      route: '/project/q4',
      jobId: null,
    })

    const doneEvent = { type: 'turn_done', surfaceId: 'home', boardTitle: 'Inbox', href: '/home', landed: false }
    expect(desktopJobNotification(doneEvent, { focused: false })).toMatchObject({
      title: 'Em finished on Inbox',
      body: 'Reply is ready in chat.',
      route: '/home',
    })
  })
})

describe('runtime emits turn_attention and turn_done on /api/muse/events', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  it('emits board_wait attention on board-away and turn_done on completion', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)

    let calls = 0
    const started = await startServer(t.vault, {
      ...t.ctx,
      skipVite: true,
      port: 0,
      emActionTimeoutMs: 500,
      emBatchTimeoutMs: 500,
      jevFetch: async () => { throw new Error('offline') },
      llm: async () => {
        calls += 1
        if (calls === 1) {
          return { content: '', toolCalls: [{ id: 'c1', name: 'change_board', arguments: { changes: [{ op: 'create', type: 'note', text: 'Venus' }] } }] }
        }
        return { content: 'Added Venus.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())

    const emitted = []
    const unsubscribe = started.events.subscribe((event) => emitted.push(event))
    clean.push(unsubscribe)

    const post = (path, body) => fetch(`http://127.0.0.1:${started.port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then((res) => res.json())

    const res = await fetch(`http://127.0.0.1:${started.port}/api/muse/v2`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userMessage: 'add a Venus note', surfaceId: 'project-alpha', canvasContext: { shapes: [] } }),
    })
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let held = false
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let end
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const line = buffer.slice(0, end).trim()
        buffer = buffer.slice(end + 2)
        if (!line.startsWith('data: ') || line === 'data: [DONE]') continue
        const event = JSON.parse(line.slice(6))
        if (event.type === 'action_request') {
          if (event.actionType === 'batch' && !held) {
            held = true
            await post('/api/muse/board-away', { surfaceId: 'project-alpha', away: true })
            await post('/api/muse/board-away', { surfaceId: 'project-alpha', away: false })
          }
          const ops = event.params?.batch?.operations
          const result = ops
            ? { success: true, applied: ops.length, createdIds: ops.map((op) => op.params.config.id), operationResults: ops.map(() => ({ success: true })) }
            : { id: 'real-1', success: true }
          await post('/api/muse/action-result', { actionId: event.actionId, result })
        }
      }
    }

    expect(emitted.some((e) => e.type === 'turn_attention' && e.reason === 'board_wait' && e.surfaceId === 'project-alpha')).toBe(true)
    expect(emitted.some((e) => e.type === 'turn_attention_cleared' && e.reason === 'board_wait' && e.surfaceId === 'project-alpha')).toBe(true)
    expect(emitted.some((e) => e.type === 'turn_done' && e.surfaceId === 'project-alpha')).toBe(true)
  }, 20_000)
})
