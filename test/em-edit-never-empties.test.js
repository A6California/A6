/**
 * Contract test: no Em edit path may silently overwrite a non-empty text shape
 * (note/sticky, card, text, document, mind-map node) with empty, whitespace-only,
 * or visually empty HTML content — unless the operation is an explicit delete.
 *
 * Covers emboard-2 / A6-448 / A6-475 / A6-629 across every Em edit surface:
 *   1. edit_shape_content (full replace + search/replace edits)
 *   (2 was update_shape, retired with the tool on 21 Dec 2026; its cases live on in 4.)
 *   3. transform_content (transforms whose output would collapse to empty)
 *   4. change_board (op: "update" text/content/htmlContent, search/replace, blank append)
 *   5. canvas_bash (planBoardEdits + session sed/apply removing or blanking lines)
 *   6. mind_map (rename_node via tool + client executor)
 *   7. canvas action executor (defense-in-depth on direct update, batch update, style)
 *   8. Explicit deletes (change_board delete, mind_map confirm_delete)
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { createBoardHarness } from './contract/boardHarness.js'
import { planBoardEdits } from '../src/runtime/canvas-bash-edit.js'
import { createCanvasBashSession, renderLiveBoard } from '../src/runtime/canvas-bash.js'
import { executeEmCanvasAction } from '../src/services/museCanvasActionExecutor.js'
import { executeEmMindmapAction } from '../src/canvas-engine/mindmap/museActions.js'
import { isVisuallyEmpty } from '../src/utils/textEditTransform.js'

const EMPTY_PAYLOADS = [
  { label: 'empty string', value: '' },
  { label: 'whitespace-only', value: '   \n\t  ' },
  { label: 'empty HTML tags', value: '<p></p>' },
  { label: 'HTML nbsp entity', value: '<p>&nbsp;</p>' },
]

const TEXT_SHAPES = [
  {
    kind: 'sticky note',
    id: 'note-1',
    originalText: 'Keep this sticky note',
    seed: () => ({
      id: 'note-1',
      type: 'note',
      x: 40,
      y: 40,
      w: 220,
      h: 220,
      props: { variant: 'sticky', content: 'Keep this sticky note', color: '#FEF08A' },
    }),
  },
  {
    kind: 'rich card',
    id: 'card-1',
    originalText: 'Keep this card body',
    seed: () => ({
      id: 'card-1',
      type: 'note',
      x: 300,
      y: 40,
      w: 320,
      h: 220,
      props: {
        variant: 'card',
        content: 'Keep this card body',
        htmlContent: '<p>Keep this card body</p>',
        color: '#FFFFFF',
      },
    }),
  },
  {
    kind: 'text block',
    id: 'text-1',
    originalText: 'Keep this text block',
    seed: () => ({
      id: 'text-1',
      type: 'text',
      x: 40,
      y: 320,
      w: 320,
      h: 80,
      props: { content: 'Keep this text block', fontSize: 18 },
    }),
  },
  {
    kind: 'document',
    id: 'doc-1',
    originalText: 'Keep this document body.',
    seed: () => ({
      id: 'doc-1',
      type: 'document',
      x: 400,
      y: 320,
      w: 560,
      h: 420,
      props: { title: 'Short Brief', content: '<p>Keep this document body.</p>' },
    }),
  },
]

const MINDNODE_FIXTURE = {
  kind: 'mindnode',
  id: 'mn-1',
  originalText: 'Keep this node',
  seed: () => ({
    id: 'mn-1',
    type: 'mindnode',
    x: 800,
    y: 40,
    w: 180,
    h: 44,
    props: { content: 'Keep this node' },
    meta: { mindmap: { mapId: 'map-1', parentId: null, order: 0 } },
  }),
}

function seedBoard(fixtures = [...TEXT_SHAPES, MINDNODE_FIXTURE]) {
  const store = useCanvasStore.getState()
  store.reset()
  for (const fixture of fixtures) {
    store.addShape(fixture.seed())
  }
}

function storedText(id) {
  const shape = useCanvasStore.getState().shapes[id]
  if (!shape) return null
  return shape.props?.htmlContent || shape.props?.content || shape.props?.text || ''
}

function expectRefused(result) {
  const refused = Boolean(result?.error) || result?.confirmed === false || result?.success === false
  expect(refused).toBe(true)
}

function expectOriginalPreserved(fixture) {
  const after = storedText(fixture.id)
  expect(isVisuallyEmpty(after)).toBe(false)
  expect(after).toContain(fixture.originalText)
}

const tempDirs = []
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

describe('Em edit never empties a non-empty text shape (emboard-2 / A6-448 / A6-475 / A6-629)', () => {
  let harness

  beforeEach(() => {
    harness = createBoardHarness()
    seedBoard()
  })

  describe('1. edit_shape_content', () => {
    const shapes = [...TEXT_SHAPES, MINDNODE_FIXTURE]

    it.each(
      shapes.flatMap((fixture) =>
        EMPTY_PAYLOADS.map((payload) => ({
          name: `${fixture.kind} ← content=${payload.label}`,
          fixture,
          payload,
        })),
      ),
    )('refuses full replace on $name and preserves original text', async ({ fixture, payload }) => {
      const { result } = await harness.call('edit_shape_content', {
        shapeId: fixture.id,
        content: payload.value,
      })
      expectRefused(result)
      expect(result.code).toBe('empty_overwrite_refused')
      expectOriginalPreserved(fixture)
    })

    it.each(shapes)('refuses search/replace that deletes all text on $kind', async (fixture) => {
      const search = fixture.kind === 'document' || fixture.kind === 'rich card'
        ? `<p>${fixture.originalText}</p>`
        : fixture.originalText
      for (const replacement of ['', '   \n\t  ']) {
        const { result } = await harness.call('edit_shape_content', {
          shapeId: fixture.id,
          edits: [{ search, replace: replacement }],
        })
        expectRefused(result)
        expect(result.code).toBe('empty_overwrite_refused')
        expectOriginalPreserved(fixture)
      }
    })

    it.each(shapes)('allows legitimate non-empty edits on $kind', async (fixture) => {
      const replacement = `Updated ${fixture.kind} text`
      const { result } = await harness.call('edit_shape_content', {
        shapeId: fixture.id,
        content: fixture.kind === 'document' ? `<p>${replacement}</p>` : replacement,
      })
      expect(result.error).toBeUndefined()
      expect(result.confirmed).toBe(true)
      expect(storedText(fixture.id)).toContain(replacement)
    })
  })

  describe('3. transform_content', () => {
    const markdownOnlyCases = [
      { kind: 'sticky note', id: 'tr-note', type: 'note', props: { variant: 'sticky', content: '** **' } },
      { kind: 'rich card', id: 'tr-card', type: 'note', props: { variant: 'card', content: '[ ](https://example.com)' } },
      { kind: 'text block', id: 'tr-text', type: 'text', props: { content: '###   ' } },
      { kind: 'document', id: 'tr-doc', type: 'document', props: { title: 'Blankable', content: '** **' } },
    ]

    it.each(markdownOnlyCases)('refuses strip_markdown that collapses $kind to empty', async (shapeDef) => {
      useCanvasStore.getState().addShape({
        id: shapeDef.id,
        type: shapeDef.type,
        x: 50,
        y: 600,
        w: 240,
        h: 120,
        props: { ...shapeDef.props },
      })
      const { result } = await harness.call('transform_content', {
        shapeId: shapeDef.id,
        transform: 'strip_markdown',
      })
      expectRefused(result)
      expect(result.code).toBe('empty_overwrite_refused')
      expect(storedText(shapeDef.id)).toBe(shapeDef.props.content)
    })

    it.each(TEXT_SHAPES)('allows legitimate bold_instances transform on $kind', async (fixture) => {
      const { result } = await harness.call('transform_content', {
        shapeId: fixture.id,
        transform: 'bold_instances',
        params: { pattern: 'Keep' },
      })
      expect(result.error).toBeUndefined()
      expect(result.confirmed).toBe(true)
      expect(storedText(fixture.id)).toContain('<strong>Keep</strong>')
    })
  })

  describe('4. change_board (op: "update")', () => {
    it.each(
      TEXT_SHAPES.flatMap((fixture) => [
        ...EMPTY_PAYLOADS.map((payload) => ({
          name: `${fixture.kind} ← text=${payload.label}`,
          change: { op: 'update', id: fixture.id, text: payload.value },
          fixture,
        })),
        ...EMPTY_PAYLOADS.map((payload) => ({
          name: `${fixture.kind} ← content=${payload.label}`,
          change: { op: 'update', id: fixture.id, content: payload.value },
          fixture,
        })),
        {
          name: `${fixture.kind} ← search/replace clears body`,
          change: { op: 'update', id: fixture.id, search: fixture.originalText, replace: '' },
          fixture,
        },
        {
          name: `${fixture.kind} ← search/replace whitespace-only`,
          change: { op: 'update', id: fixture.id, search: fixture.originalText, replace: '   \n  ' },
          fixture,
        },
        {
          name: `${fixture.kind} ← blank append`,
          change: { op: 'update', id: fixture.id, append: '   ' },
          fixture,
        },
      ]),
    )('refuses $name and preserves original text', async ({ change, fixture }) => {
      const { result } = await harness.call('change_board', { changes: [change] })
      expectRefused(result)
      expectOriginalPreserved(fixture)
    })

    // What the older update_shape tool also took: new words for a mind-map node, and the htmlContent word.
    it.each([
      ...EMPTY_PAYLOADS.flatMap((payload) => ['text', 'content'].map((key) => ({
        name: `${MINDNODE_FIXTURE.kind} ← ${key}=${payload.label}`,
        change: { op: 'update', id: MINDNODE_FIXTURE.id, [key]: payload.value },
        fixture: MINDNODE_FIXTURE,
      }))),
      ...[...TEXT_SHAPES, MINDNODE_FIXTURE].flatMap((fixture) => EMPTY_PAYLOADS.map((payload) => ({
        name: `${fixture.kind} ← htmlContent=${payload.label}`,
        change: { op: 'update', id: fixture.id, htmlContent: payload.value },
        fixture,
      }))),
    ])('refuses $name and preserves original text', async ({ change, fixture }) => {
      const { result } = await harness.call('change_board', { changes: [change] })
      expectRefused(result)
      expectOriginalPreserved(fixture)
    })

    it.each(TEXT_SHAPES)('allows legitimate change_board text, search/replace, and append on $kind', async (fixture) => {
      const step1 = await harness.call('change_board', {
        changes: [{ op: 'update', id: fixture.id, text: `Fresh ${fixture.kind} body` }],
      })
      expect(step1.result.confirmed).toBe(true)
      expect(storedText(fixture.id)).toContain(`Fresh ${fixture.kind} body`)

      const step2 = await harness.call('change_board', {
        changes: [{ op: 'update', id: fixture.id, search: 'Fresh', replace: 'Edited' }],
      })
      expect(step2.result.confirmed).toBe(true)
      expect(storedText(fixture.id)).toContain(`Edited ${fixture.kind} body`)

      const step3 = await harness.call('change_board', {
        changes: [{ op: 'update', id: fixture.id, append: 'Trailing note.' }],
      })
      expect(step3.result.confirmed).toBe(true)
      expect(storedText(fixture.id)).toContain('Trailing note.')
    })
  })

  describe('5. canvas_bash (planBoardEdits + session sed/apply)', () => {
    it.each(TEXT_SHAPES)('refuses removing every line or blanking line text on $kind', (fixture) => {
      const shapes = useCanvasStore.getState().shapes
      const base = renderLiveBoard({ surfaceId: 'home', shapes, title: 'Home' })
      const tagPrefix = `[${fixture.id} ${fixture.seed().type}] `

      const deletedAll = base
        .split('\n')
        .filter((line) => !line.startsWith(tagPrefix))
        .join('\n')
      const planDeleted = planBoardEdits({ base, text: deletedAll, live: base, shapes })
      expect(planDeleted.changes).toEqual([])
      expect(planDeleted.refused.some((r) => r.id === fixture.id)).toBe(true)

      for (const blank of ['', '    ']) {
        const blanked = base
          .split('\n')
          .map((line) => (line.startsWith(tagPrefix) ? `${tagPrefix}${blank}` : line))
          .join('\n')
        const planBlanked = planBoardEdits({ base, text: blanked, live: base, shapes })
        expect(planBlanked.changes).toEqual([])
        expect(planBlanked.refused.some((r) => r.id === fixture.id)).toBe(true)
      }
      expectOriginalPreserved(fixture)
    })

    it('refuses blanking via session sed + apply and still applies legitimate edits', async () => {
      const vaultRoot = mkdtempSync(join(tmpdir(), 'a6-em-never-empties-'))
      tempDirs.push(vaultRoot)
      const session = createCanvasBashSession({
        vaultRoot,
        surfaceId: 'home',
        title: 'Home',
        getStoreState: () => ({ shapes: useCanvasStore.getState().shapes }),
      })

      const applyBridge = {
        async applyCanvasBatch(batch) {
          return executeEmCanvasAction(harness.editor, 'batch', { batch })
        },
      }

      // Attempt to wipe note-1 to whitespace in the live board file.
      await session.run({ command: "sed -i 's/Keep this sticky note/   /' /canvases/home.md" })
      const refusedPlan = session.plan()
      expect(refusedPlan.changes).toEqual([])
      expect(refusedPlan.refused.some((r) => r.id === 'note-1')).toBe(true)
      const refusedApply = await session.apply({ clientBridge: applyBridge, plan: refusedPlan })
      expect(refusedApply.applied).toBe(0)
      expectOriginalPreserved(TEXT_SHAPES[0])

      // Legitimate edit lands cleanly on the store.
      const editSession = createCanvasBashSession({
        vaultRoot,
        surfaceId: 'home',
        title: 'Home',
        getStoreState: () => ({ shapes: useCanvasStore.getState().shapes }),
      })
      await editSession.run({ command: "sed -i 's/Keep this sticky note/Updated via canvas_bash/' /canvases/home.md" })
      const okPlan = editSession.plan()
      expect(okPlan.refused).toEqual([])
      expect(okPlan.changes).toHaveLength(1)
      const okApply = await editSession.apply({ clientBridge: applyBridge, plan: okPlan })
      expect(okApply.applied).toBe(1)
      expect(okApply.confirmed).toBe(true)
      expect(storedText('note-1')).toBe('Updated via canvas_bash')
    })
  })

  describe('6. mind_map (rename_node)', () => {
    it.each([
      { label: 'empty string', value: '' },
      { label: 'whitespace-only', value: '   \n\t ' },
    ])('refuses rename_node with $label via tool and client executor', async ({ value }) => {
      const viaTool = await harness.call('mind_map', {
        action: 'rename_node',
        nodeId: MINDNODE_FIXTURE.id,
        label: value,
      })
      expectRefused(viaTool.result)
      expectOriginalPreserved(MINDNODE_FIXTURE)

      const viaExecutor = executeEmMindmapAction('rename_node', {
        nodeId: MINDNODE_FIXTURE.id,
        label: value,
      })
      expect(viaExecutor.error).toBeTruthy()
      expectOriginalPreserved(MINDNODE_FIXTURE)
    })

    it('allows legitimate non-empty rename_node', async () => {
      const { result } = await harness.call('mind_map', {
        action: 'rename_node',
        nodeId: MINDNODE_FIXTURE.id,
        label: 'Renamed node',
      })
      expect(result.error).toBeUndefined()
      expect(result.confirmed).toBe(true)
      expect(storedText(MINDNODE_FIXTURE.id)).toBe('Renamed node')
    })
  })

  describe('7. canvas action executor defense-in-depth (direct update, batch update, style)', () => {
    it.each(
      TEXT_SHAPES.flatMap((fixture) => [
        { name: `${fixture.kind} standalone update content=""`, action: 'update', params: { id: fixture.id, config: { content: '' } }, fixture },
        { name: `${fixture.kind} standalone update text="   "`, action: 'update', params: { id: fixture.id, config: { text: '   ' } }, fixture },
        { name: `${fixture.kind} standalone update content="<p></p>"`, action: 'update', params: { id: fixture.id, config: { content: '<p></p>' } }, fixture },
        { name: `${fixture.kind} standalone update htmlContent=""`, action: 'update', params: { id: fixture.id, config: { htmlContent: '' } }, fixture },
        { name: `${fixture.kind} batch update content="<p>&nbsp;</p>"`, action: 'batch', params: { operations: [{ id: 'u1', actionType: 'update', params: { id: fixture.id, config: { content: '<p>&nbsp;</p>' } } }] }, fixture },
        { name: `${fixture.kind} style htmlContent=""`, action: 'manipulate', params: { operation: 'style', targets: [fixture.id], params: { htmlContent: '' } }, fixture },
      ]),
    )('refuses $name directly in executor and preserves store text', async ({ action, params, fixture }) => {
      const editor = createCanvasAdapter(null)
      const res = await executeEmCanvasAction(editor, action, params)
      expect(res.success).toBe(false)
      expectOriginalPreserved(fixture)
    })

    it.each(TEXT_SHAPES)('allows legitimate direct update in executor on $kind', async (fixture) => {
      const editor = createCanvasAdapter(null)
      const next = `Executor updated ${fixture.kind}`
      const res = await executeEmCanvasAction(editor, 'update', {
        id: fixture.id,
        config: { content: fixture.kind === 'document' ? `<p>${next}</p>` : next },
      })
      expect(res.success).toBe(true)
      expect(storedText(fixture.id)).toContain(next)
    })
  })

  describe('8. Explicit deletes remain allowed', () => {
    it('deletes a non-empty note via change_board op: "delete"', async () => {
      const { result } = await harness.call('change_board', { changes: [{ op: 'delete', ids: ['note-1'] }] })
      expect(result.error).toBeUndefined()
      expect(useCanvasStore.getState().shapes['note-1']).toBeUndefined()
    })

    it('deletes a non-empty card via change_board op: "delete"', async () => {
      const { result } = await harness.call('change_board', {
        changes: [{ op: 'delete', id: 'card-1' }],
      })
      expect(result.confirmed).toBe(true)
      expect(useCanvasStore.getState().shapes['card-1']).toBeUndefined()
    })

    it('deletes a mind-map node via mind_map confirm_delete', async () => {
      const { result } = await harness.call('mind_map', {
        action: 'confirm_delete',
        nodeId: 'mn-1',
      })
      expect(result.error).toBeUndefined()
      expect(result.confirmed).toBe(true)
      expect(useCanvasStore.getState().shapes['mn-1']).toBeUndefined()
    })
  })
})
