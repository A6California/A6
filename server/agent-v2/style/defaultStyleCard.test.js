/**
 * @vitest-environment node
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { A6_EDITORIAL_STYLE_CARD, DEFAULT_STYLE_ID } from './defaultStyleCard.js'
import { STYLE_CARD_FORMAT, normalizeStyleCard, tokensFromStyleCard } from './styleCard.js'
import { diagramLook, nodeFill } from '../layout/diagram/diagramLook.js'
import { composeSeries } from '../layout/composePage.js'
import { composeLayout } from '../layout/composeLayout.js'
import { checkStyledPages } from '../layout/styleCheck.js'
import { compileCanvasProgram } from '../canvas-program/compile.js'
import { loadStyleCardsForProgram, handler as executeCanvasProgram } from '../tools/executeCanvasProgram.js'
import { listHandler as listStylesHandler } from '../tools/styleCards.js'
import { getBuiltInStyleCard, listStyleCards, readStyleCard, saveStyleCard } from '../../../src/vault/styles.js'
import quietEditorial from './fixtures/quiet-editorial.json' with { type: 'json' }

describe('A6_EDITORIAL_STYLE_CARD', () => {
  it('normalizes cleanly with the A6 Editorial house tokens and zero guessed notes', () => {
    expect(DEFAULT_STYLE_ID).toBe('a6-editorial')
    expect(A6_EDITORIAL_STYLE_CARD.format).toBe(STYLE_CARD_FORMAT)
    expect(A6_EDITORIAL_STYLE_CARD.id).toBe('a6-editorial')
    expect(A6_EDITORIAL_STYLE_CARD.name).toBe('A6 Editorial')
    expect(A6_EDITORIAL_STYLE_CARD.notes).toEqual([])
    expect(A6_EDITORIAL_STYLE_CARD.palette).toEqual({
      paper: '#FDFCFB',
      ink: '#1A1917',
      muted: '#5E5955',
      surface: '#F5F3F0',
      rule: '#D9D6D1',
      accents: ['#B4361C'],
    })
    expect(A6_EDITORIAL_STYLE_CARD.type.display).toMatchObject({
      family: 'serif',
      weight: 500,
      tracking: 'tight',
      scale: 3.2,
      italic: false,
    })
    expect(A6_EDITORIAL_STYLE_CARD.type.heading).toMatchObject({
      family: 'sans',
      weight: 600,
      case: 'upper',
      tracking: 'wide',
    })
    expect(A6_EDITORIAL_STYLE_CARD.type.body).toMatchObject({
      family: 'serif',
      scale: 1,
    })
    expect(A6_EDITORIAL_STYLE_CARD.type.label).toMatchObject({
      family: 'sans',
      case: 'upper',
      tracking: 'wide',
    })
    expect(A6_EDITORIAL_STYLE_CARD.type.emphasis).toMatchObject({
      family: 'serif',
      italic: true,
    })
    expect(A6_EDITORIAL_STYLE_CARD.line).toEqual({
      weight: 'hairline',
      character: 'none',
      corners: 'rounded',
    })
    expect(A6_EDITORIAL_STYLE_CARD.diagrams.preferred).toEqual([
      'flow', 'comparison', 'layers', 'steps', 'tree', 'timeline',
    ])
    expect(A6_EDITORIAL_STYLE_CARD.illustration).toMatchObject({
      use: true,
      palette: ['#1A1917', '#B4361C', '#F5F3F0', '#FDFCFB'],
      size: 'spot',
    })
    expect(A6_EDITORIAL_STYLE_CARD.avoid).toEqual([
      'gradients',
      'drop shadows',
      'muted rainbow or multi-accent palettes',
      'outlines around every box',
      'pie charts',
      'centered body text',
    ])

    // Round-trip through normalizeStyleCard stays identical.
    expect(normalizeStyleCard(A6_EDITORIAL_STYLE_CARD)).toEqual(A6_EDITORIAL_STYLE_CARD)
    const tokens = tokensFromStyleCard(A6_EDITORIAL_STYLE_CARD)
    expect(tokens.styleId).toBe('a6-editorial')
    expect(tokens.PALETTE.paper).toBe('#FDFCFB')
    expect(tokens.PALETTE.peach).toBe('#B4361C')
  })

  it('resolves diagramLook to borderless stone cards, crisp 1px elbow routing, and single-node Brick focus fill', () => {
    const look = diagramLook(A6_EDITORIAL_STYLE_CARD)
    expect(look).toMatchObject({
      routing: 'elbow',
      fill: 'focus',
      corners: 'rounded',
      dash: 'solid',
      strokeWidth: 0,
      edgeWidth: 1,
      sketch: false,
      framed: false,
      boxless: false,
      head: 'arrow',
    })
    expect(nodeFill(look, { focus: false }, 0, '#FDFCFB', '#F5F3F0')).toBe('#F5F3F0')
    expect(nodeFill(look, { focus: true }, 1, '#FDFCFB', '#F5F3F0')).toBe('#B4361C')
  })

  it('compiles cleanly through composeStyledPages and composeLayout with borderless style-driven diagrams', () => {
    const pages = [{
      blocks: [
        { type: 'title', text: 'Quarterly Review' },
        { type: 'lede', text: 'Key architecture shifts and the one bottleneck to clear next.' },
        { type: 'diagram', kind: 'flow', mermaid: 'flowchart LR\n a[Draft] --> b[Review]:::focus --> c[Ship]' },
        { type: 'list', label: 'Next steps', items: ['Lock the API boundary.', 'Ship the editorial default.', 'Audit vault overrides.'] },
      ],
    }]
    const series = composeSeries({ card: A6_EDITORIAL_STYLE_CARD, format: 'postcard', pages, idPrefix: 'ed' })
    expect(series.ok).toBe(true)
    const check = checkStyledPages({ card: A6_EDITORIAL_STYLE_CARD, result: series, size: { w: 880, h: 1100 } })
    expect(check.ok).toBe(true)
    const routineNode = series.ops.find(op => op.params?.config?.label === 'DRAFT' || op.params?.config?.label === 'Draft')
    expect(routineNode?.params?.config).toMatchObject({
      fill: '#F5F3F0',
      stroke: 'none',
      strokeWidth: 0,
      labelColor: '#1A1917',
    })
    const focusNode = series.ops.find(op => op.params?.config?.label === 'REVIEW' || op.params?.config?.label === 'Review')
    expect(focusNode?.params?.config).toMatchObject({
      fill: '#B4361C',
      stroke: 'none',
      strokeWidth: 0,
      labelColor: '#FDFCFB',
    })
    const arrows = series.ops.filter(op => op.params?.type === 'arrow')
    expect(arrows.length).toBe(2)
    expect(arrows.every(op => op.params.config.routing === 'elbow' && op.params.config.strokeWidth === 1)).toBe(true)

    const live = composeLayout({
      card: A6_EDITORIAL_STYLE_CARD,
      format: 'poster',
      trees: [{
        type: 'stack',
        gap: 'l',
        children: [
          { type: 'text', role: 'title', text: 'Field Notes' },
          { type: 'rule' },
          { type: 'grid', columns: 2, gap: 'm', children: [
            { type: 'stack', gap: 'xs', fill: 'surface', padding: 'm', children: [
              { type: 'text', role: 'heading', text: 'Signal' },
              { type: 'text', role: 'body', text: 'Keep routine surfaces quiet so focal highlights read immediately.' },
            ] },
            { type: 'stack', gap: 'xs', fill: 'surface', padding: 'm', children: [
              { type: 'text', role: 'heading', text: 'Override' },
              { type: 'text', role: 'body', text: 'Any local board look or saved vault style card takes precedence.' },
            ] },
          ] },
        ],
      }],
      origin: { x: 0, y: 0 },
      idPrefix: 'live-ed',
    })
    expect(live.ok).toBe(true)
    const rootFrame = live.ops.find(op => op.params.type === 'frame' && !op.params.config.parentId)
    expect(rootFrame.params.config.background).toBe('#FDFCFB')
    expect(rootFrame.params.config.meta.styleId).toBe('a6-editorial')

    const compiled = compileCanvasProgram({
      styleCards: { [DEFAULT_STYLE_ID]: A6_EDITORIAL_STYLE_CARD },
      program: { version: 1, steps: [{ op: 'composeStyledPages', styleId: DEFAULT_STYLE_ID, format: 'postcard', pages }] },
      storeState: { shapes: {} },
    })
    expect(compiled.ok).toBe(true)
    expect(compiled.errors).toEqual([])
    expect(compiled.plannedAnchors[0].source).toBe('styled-pages:a6-editorial')
  })
})

describe('vault style card precedence and loadStyleCardsForProgram', () => {
  let vaultRoot
  beforeEach(async () => {
    vaultRoot = await mkdtemp(join(tmpdir(), 'a6-default-style-'))
  })
  afterEach(async () => {
    await rm(vaultRoot, { recursive: true, force: true })
  })

  it('falls back to built-in a6-editorial in readStyleCard and lets disk override it', async () => {
    const builtIn = await readStyleCard(vaultRoot, 'a6-editorial')
    expect(builtIn).toMatchObject({ id: 'a6-editorial', name: 'A6 Editorial', builtIn: true })
    expect(await readStyleCard(vaultRoot, 'does-not-exist')).toBeNull()
    expect(await listStyleCards(vaultRoot)).toEqual([])
    expect(await listStyleCards(vaultRoot, { includeBuiltIn: true })).toEqual([
      expect.objectContaining({ id: 'a6-editorial', builtIn: true }),
    ])
    expect(getBuiltInStyleCard('a6-editorial')).toMatchObject({ id: 'a6-editorial', builtIn: true })
    expect(getBuiltInStyleCard('other')).toBeNull()

    // User saves their own styles/a6-editorial.json -> disk overrides built-in.
    await saveStyleCard(vaultRoot, {
      id: 'a6-editorial',
      name: 'Custom House Editorial',
      palette: { paper: '#FFFFFF', ink: '#000000', accents: ['#123456'] },
    })
    const overridden = await readStyleCard(vaultRoot, 'a6-editorial')
    expect(overridden.name).toBe('Custom House Editorial')
    expect(overridden.palette.paper).toBe('#FFFFFF')
    expect(overridden.palette.accents).toEqual(['#123456'])
    expect(overridden.builtIn).toBeUndefined()

    const listedWithBuiltIn = await listStyleCards(vaultRoot, { includeBuiltIn: true })
    expect(listedWithBuiltIn).toHaveLength(1)
    expect(listedWithBuiltIn[0].name).toBe('Custom House Editorial')
  })

  it('exposes built-in a6-editorial via list_styles without breaking saved styles listing', async () => {
    const empty = await listStylesHandler({}, { vaultRoot })
    expect(empty.styles).toEqual([])
    expect(empty.builtIn).toEqual([
      expect.objectContaining({ styleId: 'a6-editorial', name: 'A6 Editorial', builtIn: true }),
    ])

    await saveStyleCard(vaultRoot, quietEditorial)
    const withSaved = await listStylesHandler({}, { vaultRoot })
    expect(withSaved.styles).toEqual([expect.objectContaining({ styleId: 'quiet-editorial' })])
    expect(withSaved.builtIn).toEqual([expect.objectContaining({ styleId: 'a6-editorial', builtIn: true })])

    await saveStyleCard(vaultRoot, { id: 'a6-editorial', name: 'My Editorial' })
    const afterOverride = await listStylesHandler({}, { vaultRoot })
    expect(afterOverride.styles.map(s => s.styleId)).toEqual(['a6-editorial', 'quiet-editorial'])
    expect(afterOverride.builtIn).toEqual([])
  })

  it('loadStyleCardsForProgram falls back to a6-editorial on an empty vault and prefers saved user cards when present', async () => {
    const omittedProgram = { version: 1, steps: [{ op: 'composeStyledPages', pages: [{ blocks: [{ type: 'title', text: 'Hi' }] }] }] }

    // Empty vault + omitted styleId -> built-in a6-editorial
    const emptyCards = await loadStyleCardsForProgram(omittedProgram, { vaultRoot })
    expect(Object.keys(emptyCards)).toEqual(['a6-editorial'])
    expect(emptyCards['a6-editorial'].builtIn).toBe(true)

    // Empty vault + composeLayout page format gets a6-editorial; format:'board' keeps board tokens unless explicit
    const posterLayoutCards = await loadStyleCardsForProgram(
      { version: 1, steps: [{ op: 'composeLayout', format: 'poster', layout: { type: 'stack', children: [] } }] },
      { vaultRoot },
    )
    expect(Object.keys(posterLayoutCards)).toEqual(['a6-editorial'])
    const boardLayoutCards = await loadStyleCardsForProgram(
      { version: 1, steps: [{ op: 'composeLayout', format: 'board', layout: { type: 'stack', children: [] } }] },
      { vaultRoot },
    )
    expect(boardLayoutCards).toEqual({})
    const explicitBoardCards = await loadStyleCardsForProgram(
      { version: 1, steps: [{ op: 'composeLayout', format: 'board', styleId: 'a6-editorial', layout: { type: 'stack', children: [] } }] },
      { vaultRoot },
    )
    expect(Object.keys(explicitBoardCards)).toEqual(['a6-editorial'])

    // Empty vault + explicit unknown styleId -> stays empty so compile reports the typo
    const typoCards = await loadStyleCardsForProgram(
      { version: 1, steps: [{ op: 'composeStyledPages', styleId: 'nope', pages: [] }] },
      { vaultRoot },
    )
    expect(typoCards).toEqual({})

    // Vault with 1 saved user style + omitted styleId -> uses ONLY the user's saved card
    await saveStyleCard(vaultRoot, quietEditorial)
    const savedCards = await loadStyleCardsForProgram(omittedProgram, { vaultRoot })
    expect(Object.keys(savedCards)).toEqual(['quiet-editorial'])

    // Vault with saved user style + explicit styleId: 'a6-editorial' -> still resolves built-in
    const explicitBuiltIn = await loadStyleCardsForProgram(
      { version: 1, steps: [{ op: 'composeStyledPages', styleId: 'a6-editorial', pages: [] }] },
      { vaultRoot },
    )
    expect(Object.keys(explicitBuiltIn)).toEqual(['a6-editorial'])
    expect(explicitBuiltIn['a6-editorial'].builtIn).toBe(true)

    // Vault with 2 saved user styles + omitted styleId -> returns only saved user styles (never adds a6-editorial)
    await saveStyleCard(vaultRoot, { id: 'swiss-grid', name: 'Swiss Grid' })
    const multiCards = await loadStyleCardsForProgram(omittedProgram, { vaultRoot })
    expect(Object.keys(multiCards).sort()).toEqual(['quiet-editorial', 'swiss-grid'])
  })

  it('execute_canvas_program composes styled pages on a fresh empty vault out of the box', async () => {
    const applyCanvasBatch = vi.fn(async () => ({
      confirmed: true,
      applied: 10,
      confirmedCount: 10,
      createdIds: ['frame-1'],
      warnings: [],
      errors: [],
    }))
    const result = await executeCanvasProgram({
      mode: 'commit',
      program: {
        version: 1,
        steps: [{
          op: 'composeStyledPages',
          format: 'postcard',
          pages: [{
            blocks: [
              { type: 'title', text: 'Fresh Vault Brief' },
              { type: 'lede', text: 'Styled pages work out of the box with A6 Editorial.' },
              { type: 'list', label: 'Defaults', items: ['Warm paper', 'Hairline rules', 'Single Brick accent'] },
            ],
          }],
        }],
      },
    }, {
      vaultRoot,
      getStoreState: () => ({ shapes: {}, camera: { x: 0, y: 0, zoom: 1 }, pages: {} }),
      clientBridge: { applyCanvasBatch },
    })

    expect(result.errors).toEqual([])
    expect(applyCanvasBatch).toHaveBeenCalledTimes(1)
    expect(result.plannedAnchors[0].source).toBe('styled-pages:a6-editorial')
  })
})
