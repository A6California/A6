import { describe, expect, it } from 'vitest'
import {
  appendAutomaticTaskResume,
  appendEmRequestTurn,
  appendSurfaceTurn,
  carryRowExtras,
  filterMilestonesFromAgentHistory,
  mergeConversationForPersist,
  mergeConversationOnSave,
  reconcileClientChatHistory,
  shouldEmitConversationSync,
} from './museConversationAppend.js'

describe('appendSurfaceTurn', () => {
  it('appends user then assistant after prior history', () => {
    const hist = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]
    const out = appendSurfaceTurn(hist, 'next', 'reply')
    expect(out).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: 'next' },
      { role: 'assistant', content: 'reply' },
    ])
  })

  it('defaults assistant to empty string (tool-only / error-path turns)', () => {
    const out = appendSurfaceTurn([], 'please fix', '')
    expect(out[1]).toEqual({ role: 'assistant', content: '' })
  })

  it('persists ordered milestone chapters before the closing assistant (A6-304)', () => {
    const out = appendSurfaceTurn([], 'recover cluster', 'All done.', {
      milestones: [
        { id: 'ms-1', sequence: 1, text: 'Added a note to the canvas.', toolName: 'create_shape' },
        { id: 'ms-2', sequence: 2, text: 'Applied a canvas update.', toolName: 'execute_canvas_program' },
      ],
    })
    expect(out).toEqual([
      { role: 'user', content: 'recover cluster' },
      {
        role: 'assistant',
        content: 'Added a note to the canvas.',
        kind: 'milestone',
        milestoneId: 'ms-1',
        sequence: 1,
        toolName: 'create_shape',
      },
      {
        role: 'assistant',
        content: 'Applied a canvas update.',
        kind: 'milestone',
        milestoneId: 'ms-2',
        sequence: 2,
        toolName: 'execute_canvas_program',
      },
      { role: 'assistant', content: 'All done.' },
    ])
  })
})

describe('appendAutomaticTaskResume', () => {
  it('persists the assistant result without fabricating a human turn', () => {
    const prior = [{ role: 'user', content: 'Build the full layout.' }]
    expect(appendAutomaticTaskResume(prior, 'I used the landed image in a new page.')).toEqual([
      ...prior,
      {
        role: 'assistant',
        content: 'I used the landed image in a new page.',
        kind: 'task_resume',
      },
    ])
  })

  it('never persists rejected automatic-resume control text as a human turn', () => {
    const prior = [{ role: 'user', content: 'Build the full layout.' }]
    const out = appendEmRequestTurn(
      prior,
      'Internal: continue after job job-123.',
      'The saved task no longer matches this job.',
      { taskResume: true },
    )
    expect(out).toEqual([
      ...prior,
      {
        role: 'assistant',
        content: 'The saved task no longer matches this job.',
        kind: 'task_resume',
      },
    ])
    expect(out.some(message => message.content.includes('Internal: continue'))).toBe(false)
  })
})

describe('filterMilestonesFromAgentHistory', () => {
  it('keeps conversational turns and drops milestone chapters', () => {
    const history = [
      { role: 'user', content: 'go' },
      { role: 'assistant', kind: 'milestone', content: 'Added shapes.', milestoneId: 'ms-1' },
      { role: 'assistant', content: 'Done.' },
    ]
    expect(filterMilestonesFromAgentHistory(history)).toEqual([
      { role: 'user', content: 'go' },
      { role: 'assistant', content: 'Done.' },
    ])
  })
})

describe('reconcileClientChatHistory', () => {
  it('returns KV when client window is empty', () => {
    const kv = [{ role: 'user', content: 'saved turn' }]
    expect(reconcileClientChatHistory([], kv)).toEqual(kv)
  })

  it('returns merged history for agent context when KV is ahead of client', () => {
    const kv = [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'user', content: 'c' },
      { role: 'assistant', content: 'd' },
    ]
    const client = kv.slice(0, 2)
    expect(reconcileClientChatHistory(client, kv)).toEqual(kv)
  })
})

describe('shouldEmitConversationSync', () => {
  it('emits when KV is longer than the client window', () => {
    const kv = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]
    const client = [{ role: 'user', content: 'a' }]
    expect(shouldEmitConversationSync(client, kv)).toBe(true)
  })

  it('does not emit when histories already match', () => {
    const history = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]
    expect(shouldEmitConversationSync(history, history)).toBe(false)
  })

  it('does not emit for the routine token-capped window (first message + recent tail)', () => {
    // The client sends [greeting, ...last N] once the thread exceeds its cap.
    // The head gap vs KV is expected — the client already displays everything.
    const kv = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 ? 'assistant' : 'user',
      content: `m${i}`,
    }))
    const client = [kv[0], ...kv.slice(-14)]
    expect(shouldEmitConversationSync(client, kv)).toBe(false)
  })

  it('emits for a trimmed window whose tail is behind KV (stale tab)', () => {
    const kv = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 ? 'assistant' : 'user',
      content: `m${i}`,
    }))
    // Stale tab: window ends two turns before KV's latest.
    const client = [kv[0], ...kv.slice(4, 18)]
    expect(shouldEmitConversationSync(client, kv)).toBe(true)
  })

  it('does not emit when the client is ahead of KV (KV persistence lagged)', () => {
    const kv = [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
    ]
    const client = [...kv, { role: 'user', content: 'c' }, { role: 'assistant', content: 'd' }]
    const reconciled = reconcileClientChatHistory(client, kv)
    expect(shouldEmitConversationSync(client, reconciled)).toBe(false)
  })
})

describe('mergeConversationForPersist', () => {
  it('returns KV when it is strictly longer than the client window', () => {
    const kv = Array.from({ length: 40 }, (_, i) => ({ role: 'user', content: `m${i}` }))
    const client = kv.slice(-15)
    expect(mergeConversationForPersist(kv, client)).toBe(kv)
  })

  it('returns client when it is longer than KV (client ahead)', () => {
    const client = [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
    ]
    const kv = [{ role: 'user', content: 'a' }]
    expect(mergeConversationForPersist(kv, client)).toBe(client)
  })

  it('returns empty KV when client window is empty', () => {
    const kv = [{ role: 'user', content: 'x' }]
    expect(mergeConversationForPersist(kv, [])).toEqual(kv)
  })

  it('returns client when KV is empty', () => {
    const client = [{ role: 'user', content: 'y' }]
    expect(mergeConversationForPersist([], client)).toEqual(client)
  })

  it('on equal length with divergent content prefers KV (stale client tab)', () => {
    const kv = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'from tab A' },
    ]
    const client = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'stale tab B' },
    ]
    expect(mergeConversationForPersist(kv, client)).toEqual(kv)
  })

  it('returns client when KV is a strict prefix of the client window', () => {
    const kv = [{ role: 'user', content: 'a' }]
    const client = [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
    ]
    expect(mergeConversationForPersist(kv, client)).toEqual(client)
  })
})

describe('mergeConversationOnSave', () => {
  it('keeps the longer sequential update', () => {
    const prior = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]
    const completedTurn = [
      ...prior,
      { role: 'user', content: 'next' },
      { role: 'assistant', content: 'reply' },
    ]
    expect(mergeConversationOnSave(prior, completedTurn)).toEqual(completedTurn)
  })

  it('concatenates divergent suffixes from concurrent tab saves', () => {
    const shared = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]
    const tabA = [
      ...shared,
      { role: 'user', content: 'from A' },
      { role: 'assistant', content: 'reply A' },
    ]
    const tabB = [
      ...shared,
      { role: 'user', content: 'from B' },
      { role: 'assistant', content: 'reply B' },
    ]
    expect(mergeConversationOnSave(tabA, tabB)).toEqual([
      ...shared,
      { role: 'user', content: 'from A' },
      { role: 'assistant', content: 'reply A' },
      { role: 'user', content: 'from B' },
      { role: 'assistant', content: 'reply B' },
    ])
  })

  it('prefers KV assistant on stale tab and keeps newer user turns', () => {
    const shared = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]
    const kv = [
      ...shared,
      { role: 'user', content: 'question' },
      { role: 'assistant', content: 'fresh reply' },
    ]
    const stale = [
      ...shared,
      { role: 'user', content: 'question' },
      { role: 'assistant', content: 'stale reply' },
      { role: 'user', content: 'follow up' },
      { role: 'assistant', content: 'new answer' },
    ]
    expect(mergeConversationOnSave(kv, stale)).toEqual([
      ...shared,
      { role: 'user', content: 'question' },
      { role: 'assistant', content: 'fresh reply' },
      { role: 'user', content: 'follow up' },
      { role: 'assistant', content: 'new answer' },
    ])
  })

  it('does not duplicate turns across reloads after a stopped turn ((Stopped.) vs empty client row)', () => {
    // Turn 1 stopped: server saved "(Stopped.)", client held "" (trace already shows Stopped).
    let kv = [
      { role: 'user', content: 'research pricing', at: 1 },
      { role: 'assistant', content: '(Stopped.)', at: 2 },
    ]
    const clientAfterStop = [
      { role: 'user', content: 'research pricing' },
      { role: 'assistant', content: '' },
    ]

    // Turn 2
    const turn2Incoming = [
      ...clientAfterStop,
      { role: 'user', content: 'summarize instead' },
      { role: 'assistant', content: 'Here is a short summary.' },
    ]
    kv = mergeConversationOnSave(kv, turn2Incoming)
    expect(kv).toEqual([
      { role: 'user', content: 'research pricing', at: 1 },
      { role: 'assistant', content: '(Stopped.)', at: 2 },
      { role: 'user', content: 'summarize instead' },
      { role: 'assistant', content: 'Here is a short summary.' },
    ])

    // Turn 3 — client still holds "" at index 1
    const turn3Incoming = [
      ...turn2Incoming,
      { role: 'user', content: 'add a bullet' },
      { role: 'assistant', content: 'Added.' },
    ]
    kv = mergeConversationOnSave(kv, turn3Incoming)
    expect(kv).toHaveLength(6)
    expect(kv.map((m) => m.content)).toEqual([
      'research pricing',
      '(Stopped.)',
      'summarize instead',
      'Here is a short summary.',
      'add a bullet',
      'Added.',
    ])
  })

  it('matches partial stopped assistant text with trailing (Stopped.)', () => {
    const kv = [
      { role: 'user', content: 'draft a plan' },
      { role: 'assistant', content: 'Half done.\n\n(Stopped.)' },
    ]
    const incoming = [
      { role: 'user', content: 'draft a plan' },
      { role: 'assistant', content: 'Half done.' },
      { role: 'user', content: 'continue' },
      { role: 'assistant', content: 'Finished.' },
    ]
    expect(mergeConversationOnSave(kv, incoming)).toEqual([
      { role: 'user', content: 'draft a plan' },
      { role: 'assistant', content: 'Half done.\n\n(Stopped.)' },
      { role: 'user', content: 'continue' },
      { role: 'assistant', content: 'Finished.' },
    ])
  })

  it('never re-appends already-saved turns when an older assistant row differs arbitrarily', () => {
    let kv = [
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'server version of a1' },
    ]
    const clientBase = [
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'client version of a1' },
    ]

    // Turn 2
    const turn2 = [...clientBase, { role: 'user', content: 'u2' }, { role: 'assistant', content: 'a2' }]
    kv = mergeConversationOnSave(kv, turn2)
    expect(kv.map((m) => m.content)).toEqual(['u1', 'server version of a1', 'u2', 'a2'])

    // Turn 3 — must NOT duplicate u2/a2
    const turn3 = [...turn2, { role: 'user', content: 'u3' }, { role: 'assistant', content: 'a3' }]
    kv = mergeConversationOnSave(kv, turn3)
    expect(kv.map((m) => m.content)).toEqual(['u1', 'server version of a1', 'u2', 'a2', 'u3', 'a3'])

    // Late stale save of turn2 — must NOT duplicate anything
    kv = mergeConversationOnSave(kv, turn2)
    expect(kv.map((m) => m.content)).toEqual(['u1', 'server version of a1', 'u2', 'a2', 'u3', 'a3'])
  })
})

describe('carryRowExtras', () => {
  it('keeps time and reactions on rows a role + content window rewrites', () => {
    const existing = [
      { role: 'user', content: 'hi', at: 1 },
      { role: 'assistant', content: 'hello', at: 2, reactions: [{ id: 'up', by: 'user' }] },
    ]
    const merged = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: 'next', at: 3 },
    ]
    expect(carryRowExtras(existing, merged)).toEqual([
      { role: 'user', content: 'hi', at: 1 },
      { role: 'assistant', content: 'hello', at: 2, reactions: [{ id: 'up', by: 'user' }] },
      { role: 'user', content: 'next', at: 3 },
    ])
  })

  it('never copies onto a row whose text changed', () => {
    const existing = [{ role: 'assistant', content: 'draft', at: 2 }]
    expect(carryRowExtras(existing, [{ role: 'assistant', content: 'final' }])).toEqual([{ role: 'assistant', content: 'final' }])
  })
})
