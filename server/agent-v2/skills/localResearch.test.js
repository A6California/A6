import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ search: vi.fn(), build: vi.fn() }))
vi.mock('../fetchers/index.js', async (importOriginal) => ({
  ...(await importOriginal()),
  searchWeb: mocks.search,
}))
vi.mock('../capabilities/research.js', async (importOriginal) => ({
  ...(await importOriginal()),
  buildResearchCanvasHtml: mocks.build,
}))

import { executeSkillTool } from './index.js'
import { createEditLedger } from '../memory/editsLanded.js'
import { boardCreated, boardRefused, boardSilent, oneStepBridge } from '../../../test/support/oneStepBridge.js'

describe('same-turn local canvas report', () => {
  beforeEach(() => {
    mocks.search.mockReset()
    mocks.build.mockReset()
    mocks.search.mockResolvedValue({
      rawExcerpt: 'Source A discusses the topic.',
      results: [{ title: 'Source A', url: 'https://example.org/a' }],
      provider: 'test',
    })
    mocks.build.mockResolvedValue({
      html: '<h1>A report</h1><p>Finding with a source.</p>',
      meta: { mode: 'report', sourceUrlCount: 1, sources: [{ n: 1, title: 'Source A', url: 'https://example.org/a/exact-page' }] },
    })
  })

  // The report goes to the board as one create step. The bridge answers as the real one does.
  const call = (bridge) => executeSkillTool({
    name: 'search_and_create_document',
    arguments: { query: 'A research topic', title: 'A report', mode: 'report' },
  }, {
    openRouterApiKey: 'settings-key',
    getStoreState: () => ({ shapes: {}, camera: { x: 0, y: 0, zoom: 1 } }),
    viewportCenter: { x: 500, y: 500 },
    clientBridge: bridge,
  })

  it('places a sourced report and returns a confirmed document id', async () => {
    const bridge = oneStepBridge(boardCreated('doc-1'))
    const result = await call(bridge)
    expect(result).toMatchObject({ documentId: 'doc-1', confirmed: true, mode: 'report', sourceUrlCount: 1 })
    expect(bridge.sent()).toMatchObject({
      actionType: 'create',
      params: { type: 'document', config: { title: 'A report', meta: { a6Kind: 'research-report' } } },
    })
  })

  it('settles a confirmed research document as landed in the edit ledger', async () => {
    const edits = createEditLedger({ index: { shapes: {} } })
    await edits.track(
      { id: 'c1', name: 'search_and_create_document', arguments: { title: 'A report', query: 'A research topic' } },
      () => call(oneStepBridge(boardCreated('doc-1'))),
    )
    const ledger = edits.finish()
    expect(ledger.entries).toHaveLength(1)
    expect(ledger.entries[0]).toMatchObject({ confirmed: true, ids: ['doc-1'] })
  })

  it('hands back the exact source pages, so Em can list or link them without guessing', async () => {
    const result = await call(oneStepBridge(boardCreated('doc-1')))
    expect(result.sources).toEqual([{ n: 1, title: 'Source A', url: 'https://example.org/a/exact-page' }])
  })

  it('does not claim placement when the client acknowledgement times out', async () => {
    const result = await call(oneStepBridge(boardSilent()))
    expect(result.error).toBe('timed out waiting for the board')
    expect(result.documentId).toBeUndefined()
  })

  it('does not claim placement when the client explicitly rejects the action', async () => {
    const result = await call(oneStepBridge(boardRefused()))
    expect(result.error).toBe('the board did not apply it')
    expect(result.documentId).toBeUndefined()
  })

  it('passes on the reason the board gave for refusing the report', async () => {
    const result = await call(oneStepBridge(boardRefused('The board is full.')))
    expect(result.error).toBe('The board is full.')
    expect(result.documentId).toBeUndefined()
  })

  it('refuses a search report when they asked for stories from a captured page', async () => {
    const bridge = oneStepBridge(boardCreated('doc-1'))
    const result = await executeSkillTool({
      name: 'search_and_create_document',
      arguments: { query: 'design milk top stories', title: 'Stories' },
    }, {
      openRouterApiKey: 'settings-key',
      latestUserMessage: 'capture the top two stories',
      clientBridge: bridge,
    })
    expect(result.code).toBe('STORIES_NOT_SEARCH')
    expect(mocks.search).not.toHaveBeenCalled()
    expect(bridge.applyCanvasBatch).not.toHaveBeenCalled()
  })

  it('saves the search to the board record and gives the writer what earlier searches found', async () => {
    const recordSearch = vi.fn(async () => ({ added: 1, trimmed: 0 }))
    const earlier = [{ title: 'Earlier B', url: 'https://example.org/b', content: 'Earlier B said the launch was May 26.' }]
    const recallResearch = vi.fn(async () => earlier)
    await executeSkillTool({
      name: 'search_and_create_document',
      arguments: { query: 'A research topic', title: 'A report', mode: 'report' },
    }, {
      openRouterApiKey: 'settings-key',
      getStoreState: () => ({ shapes: {}, camera: { x: 0, y: 0, zoom: 1 } }),
      viewportCenter: { x: 500, y: 500 },
      clientBridge: oneStepBridge(boardCreated('doc-1')),
      recordSearch,
      recallResearch,
    })
    expect(recallResearch).toHaveBeenCalledWith('A research topic')
    expect(recordSearch).toHaveBeenCalledWith(expect.objectContaining({
      query: 'A research topic',
      results: [{ title: 'Source A', url: 'https://example.org/a' }],
    }))
    expect(mocks.build.mock.calls[0][0].structuredSources).toEqual([
      { title: 'Source A', url: 'https://example.org/a' },
      ...earlier,
    ])
  })

  it('does not place an empty report when retrieval finds no sources', async () => {
    mocks.search.mockResolvedValueOnce({ rawExcerpt: '', results: [] })
    const bridge = oneStepBridge(boardCreated('doc-1'))
    const result = await call(bridge)
    expect(result.error).toMatch(/could not retrieve sources/i)
    expect(bridge.applyCanvasBatch).not.toHaveBeenCalled()
  })
})
