import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveCanvas } from '../src/storage/store.js'
import { boardDisplayTitle, readBoardTitle } from '../src/runtime/board-title.js'
import { runCanvasBash } from '../src/runtime/canvas-bash.js'
import { buildLocalSystemPrompt } from '../src/runtime/localPrompt.js'
import { buildSceneGraph } from '../server/agent-v2/scene/sceneContract.js'
import { formatViewportVisibilitySections, visibilityTagForShape } from '../server/agent-v2/scene/viewportVisibility.js'
import { rmTempRoot, tempCtx } from './helpers.js'

// Test run 2026-11-21: Em named the open board "Idea" (its page) instead of
// "S7 Groceries", listed the Inbox as "Home" (S7-1), called a document that
// reads "Meeting notes" untitled, and said all was in view while it sat half
// under the Em panel (B5).

const clean = []
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

async function vault() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  await saveCanvas(t.vault, {
    kind: 'project', id: 'board-4', title: 'S7 Groceries',
    snapshot: { shapes: { n1: { id: 'n1', type: 'note', props: { content: 'Milk' } } } },
  }, t.ctx)
  return t
}

describe('Em calls a board what the person sees', () => {
  it('names boards as the sidebar does', () => {
    expect(boardDisplayTitle('home', 'Home')).toBe('Inbox')
    expect(boardDisplayTitle('home', 'Plans')).toBe('Plans')
    expect(boardDisplayTitle('project', '')).toBe('Untitled')
    expect(boardDisplayTitle('project', ' S7 Groceries ')).toBe('S7 Groceries')
  })

  it('reads the open board title from the vault', async () => {
    const t = await vault()
    expect(await readBoardTitle(t.vault, 'project-board-4')).toBe('S7 Groceries')
    expect(await readBoardTitle(t.vault, 'home')).toBe('Inbox')
    expect(await readBoardTitle(t.vault, 'project-nope')).toBeNull()
  })

  it('heads each board file in canvas_bash with that name', async () => {
    const t = await vault()
    const { stdout } = await runCanvasBash({ vaultRoot: t.vault, surfaceId: 'home', command: 'head -n 1 /canvases/*.md' })
    expect(stdout).toContain('# S7 Groceries')
    expect(stdout).toContain('# Inbox')
  })

  it('puts the board title in the scene, and not the page name', () => {
    const storeState = {
      shapes: { n1: { id: 'n1', type: 'note', x: 0, y: 0, w: 240, h: 240, props: { content: 'Milk' } } },
      pages: { 'page-1': { id: 'page-1', name: 'Idea' } },
      currentPageId: 'page-1',
    }
    const { livePrompt } = buildLocalSystemPrompt({ storeState, emPrompt: true, boardTitle: 'S7 Groceries' })
    expect(livePrompt).toContain('The open board is "S7 Groceries".')
    expect(livePrompt).toContain('"board":{"title":"S7 Groceries"}')
    expect(livePrompt).not.toContain('"Idea"')
    // No title known: the scene stays as it was.
    expect(buildLocalSystemPrompt({ storeState, emPrompt: true }).livePrompt).toContain('"name":"Idea"')
  })

  it('names a document with no title by its first line', () => {
    const scene = buildSceneGraph({ shapes: {
      d1: { id: 'd1', type: 'document', x: 0, y: 0, w: 400, h: 320, props: { content: '<p>Meeting notes</p><p>Agenda</p>' } },
      d2: { id: 'd2', type: 'document', x: 0, y: 400, w: 400, h: 320, props: { title: 'Plan', content: '<p>x</p>' } },
      d3: { id: 'd3', type: 'document', x: 0, y: 800, w: 400, h: 320, props: {} },
    } }, { budget: 'compact' })
    const summary = id => scene.shapes.find(s => s.id === id).summary
    expect(summary('d1')).toBe('Meeting notes')
    expect(summary('d2')).toBe('Plan')
    expect(summary('d3')).toBe('Untitled document')
  })
})

describe('what is in view leaves out what a panel covers', () => {
  // The viewport the window sends is the part a person can see, the Em panel taken off.
  const view = { x: 0, y: 0, width: 900, height: 800 }
  const shapes = [
    { id: 'a', type: 'note', x: 100, y: 100, w: 240, h: 240, summary: 'Buy milk' },
    { id: 'doc', type: 'document', x: 700, y: 400, w: 400, h: 320, summary: 'Meeting notes' },
    { id: 'far', type: 'note', x: 3000, y: 100, w: 240, h: 240, summary: 'Far away' },
  ]

  it('lists an item cut off at the edge as partly on-screen, by its words', () => {
    const lines = formatViewportVisibilitySections(shapes, view).join('\n')
    expect(lines).toContain('On-screen now (1): Buy milk')
    expect(lines).toContain('Partly on-screen, cut off at an edge or under a panel (1): Meeting notes')
    expect(lines).toContain('Off-screen now (1): Far away')
  })

  it('tags it partly-on-screen in the index', () => {
    expect(visibilityTagForShape(shapes[0], view)).toBe('on-screen')
    expect(visibilityTagForShape(shapes[1], view)).toBe('partly-on-screen')
    expect(visibilityTagForShape(shapes[2], view)).toBe('off-screen')
  })
})
