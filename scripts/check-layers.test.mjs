import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BOARD_CORE,
  LAYERS,
  MAY_IMPORT,
  boardCoreProblems,
  buildGraph,
  carryRenames,
  countByPair,
  impureReason,
  importsOf,
  judge,
  keyOf,
  layerOf,
  parseRenames,
  resolveImport,
  wrongWayImports,
} from './check-layers.mjs'
import { LEGACY_ASSISTANT_NAME } from '../shared/assistantName.js'
import { architectureRows, importLoops, measureArchitecture, reachable } from './architecture-metrics.mjs'

test('every folder of product code belongs to one layer', () => {
  assert.equal(layerOf('desktop/main.js'), 'host')
  assert.equal(layerOf('src/cli.js'), 'host')
  assert.equal(layerOf('shared/designLint.js'), 'kernel')
  assert.equal(layerOf('src/lib/paths.js'), 'kernel')
  assert.equal(layerOf('src/canvas-engine/core/store.js'), 'board')
  assert.equal(layerOf('src/vault/skills.js'), 'places')
  assert.equal(layerOf('server/agent-v2/loop.js'), 'em')
  assert.equal(layerOf('src/runtime/muse.js'), 'runtime')
  assert.equal(layerOf('src/components/MusePanel.jsx'), 'app')
  assert.equal(layerOf('src/main.jsx'), 'app')
  assert.equal(layerOf('README.md'), null)
  for (const layer of LAYERS) assert.ok(Array.isArray(MAY_IMPORT[layer.name]), `${layer.name} has a rule`)
})

test('imports are read from static imports, re-exports, require and import()', () => {
  const source = `
    import a from './a.js'
    import { b } from "../b"
    import './side-effect.js'
    export { c } from './c.js'
    export * from './d.js'
    const e = require('./e.cjs')
    const f = await import('./f.js')
    import React from 'react'
    // import nope from './commented.js'
    /* import nope2 from './block.js' */
  `
  assert.deepEqual(importsOf(source).sort(), ['../b', './a.js', './c.js', './d.js', './e.cjs', './f.js', './side-effect.js'])
})

test('an import path resolves to the file, with or without its extension', () => {
  const files = new Set(['src/lib/paths.js', 'src/canvas-engine/index.js', 'src/pages/Home.jsx'])
  assert.equal(resolveImport('src/runtime/http.js', '../lib/paths.js', files), 'src/lib/paths.js')
  assert.equal(resolveImport('src/runtime/http.js', '../lib/paths', files), 'src/lib/paths.js')
  assert.equal(resolveImport('src/App.jsx', './canvas-engine', files), 'src/canvas-engine/index.js')
  assert.equal(resolveImport('src/App.jsx', './pages/Home', files), 'src/pages/Home.jsx')
  assert.equal(resolveImport('src/App.jsx', './gone.js', files), null)
})

const sources = {
  'src/lib/slug.js': '',
  'src/canvas-engine/core/store.js': "import '../../lib/slug.js'\nimport '../../components/Panel.jsx'",
  'src/components/Panel.jsx': "import '../canvas-engine/core/store.js'\nimport '../runtime/http.js'",
  'src/runtime/http.js': "import '../../server/agent-v2/loop.js'",
  'server/agent-v2/loop.js': "import '../../src/canvas-engine/core/store.js'",
  'src/vault/skills.js': "import '../../server/agent-v2/loop.js'",
  'desktop/main.js': "import '../src/runtime/http.js'",
  'src/main.jsx': "import './components/Panel.jsx'",
}
const graph = buildGraph(Object.keys(sources), (file) => sources[file])

test('an import against the layer order is wrong-way; one along it is not', () => {
  const wrong = wrongWayImports(graph)
  assert.deepEqual(wrong.map((i) => i.key), [
    'server/agent-v2/loop.js -> src/canvas-engine/core/store.js',
    'src/canvas-engine/core/store.js -> src/components/Panel.jsx',
    'src/components/Panel.jsx -> src/runtime/http.js',
    'src/vault/skills.js -> server/agent-v2/loop.js',
  ])
  assert.deepEqual(countByPair(wrong), { 'em -> board': 1, 'board -> app': 1, 'app -> runtime': 1, 'places -> em': 1 })
})

test('Em and the runtime may use the board core, not the rest of the canvas engine', () => {
  const core = [...BOARD_CORE][0]
  assert.ok(core, 'the board core list is not empty')
  assert.equal(layerOf(core), 'core')
  assert.equal(layerOf('src/canvas-engine/core/store.js'), 'board')
  const uses = { 'server/agent-v2/loop.js': [core], 'src/runtime/http.js': [core], 'src/components/Panel.jsx': [core], 'src/canvas-engine/core/store.js': [core] }
  assert.deepEqual(wrongWayImports(uses), [])
  assert.deepEqual(wrongWayImports({ [core]: ['src/canvas-engine/core/store.js'] }).map((i) => `${i.fromLayer} -> ${i.toLayer}`), ['core -> board'])
  assert.deepEqual(wrongWayImports({ 'src/runtime/http.js': ['src/canvas-engine/core/store.js'] }).map((i) => `${i.fromLayer} -> ${i.toLayer}`), ['runtime -> board'])
})

test('a board core file has no React, store, page or Node in it', () => {
  assert.equal(impureReason('a.js', "import { clamp } from '../utils/clamp.js'\nexport const w = (s) => clamp(s.w)"), '')
  assert.equal(impureReason('a.js', "// document.body is not used here\nconst hasWindow = typeof window !== 'undefined'"), '')
  assert.match(impureReason('A.jsx', ''), /React component/)
  assert.match(impureReason('a.js', "import { useMemo } from 'react'"), /React/)
  assert.match(impureReason('a.js', "import { create } from 'zustand'"), /store/)
  assert.match(impureReason('a.js', "const fs = require('node:fs')"), /Node/)
  assert.match(impureReason('a.js', 'const el = document.createElement("span")'), /page/)
  assert.match(impureReason('a.js', 'const dpr = window.devicePixelRatio'), /page/)
})

test('a listed board core file that is gone or impure is a problem; the list on disk has none', () => {
  const read = (file) => ({ 'src/canvas-engine/a.js': 'export const a = 1', 'src/canvas-engine/b.js': 'window.x = 1' })[file]
  const problems = boardCoreProblems(['src/canvas-engine/a.js', 'src/canvas-engine/b.js', 'src/canvas-engine/gone.js'], new Set(['src/canvas-engine/a.js', 'src/canvas-engine/b.js']), read)
  assert.equal(problems.length, 2)
  assert.match(problems[0], /b\.js: uses the page/)
  assert.match(problems[1], /gone\.js: is on the list but not in the repo/)
})

const known = ['src/vault/skills.js -> server/agent-v2/loop.js']
const fresh = 'src/lib/slug.js -> src/pages/Home.jsx'

test('a new wrong-way import fails, even when the same PR removes another', () => {
  const swapped = judge({ now: [fresh], allowed: known, recorded: [fresh] })
  assert.equal(swapped.ok, false)
  assert.deepEqual(swapped.added, [fresh])
  assert.deepEqual(swapped.removed, known)
  assert.match(swapped.how, /Layers: worse/)
})

test('keeping or removing a listed import passes', () => {
  assert.equal(judge({ now: known, allowed: known, recorded: known }).ok, true)
  const better = judge({ now: [], allowed: known, recorded: [] })
  assert.equal(better.ok, true)
  assert.match(better.how, /better/)
})

test('a declared reason lets a new one through; a bare "Layers: worse" does not', () => {
  assert.equal(judge({ now: [fresh], allowed: [], recorded: [fresh], body: 'Layers: worse — the sidebar text moves in the next PR' }).ok, true)
  assert.equal(judge({ now: [fresh], allowed: [], recorded: [fresh], body: 'Layers: worse' }).ok, false)
})

test('a PR cannot extend its own allowance by editing the list', () => {
  assert.equal(judge({ now: [fresh], allowed: [], recorded: [fresh] }).ok, false)
})

test('a list that is behind the code is a note, not a failure', () => {
  const stale = judge({ now: [], allowed: known, recorded: known })
  assert.equal(stale.ok, true)
  assert.match(stale.notice, /--update/)
  assert.equal(judge({ now: known, allowed: known, recorded: known }).notice, '')
})

test('a renamed file keeps its entries under the new name', () => {
  const renames = parseRenames('R100\tsrc/vault/skills.js\tsrc/vault/saved-skills.js\nM\tREADME.md')
  assert.deepEqual(renames, { 'src/vault/skills.js': 'src/vault/saved-skills.js' })
  const carried = carryRenames(known, renames)
  assert.deepEqual(carried, [keyOf('src/vault/saved-skills.js', 'server/agent-v2/loop.js')])
  assert.equal(judge({ now: carried, allowed: carried, recorded: carried }).ok, true)
})

test('architecture numbers: loops, both sides and commit paths', () => {
  assert.deepEqual(importLoops(graph), [['server/agent-v2/loop.js', 'src/canvas-engine/core/store.js', 'src/components/Panel.jsx', 'src/runtime/http.js']])
  assert.ok(reachable(graph, ['src/main.jsx']).has('src/lib/slug.js'))
  const a = measureArchitecture({
    graph,
    sources: {
      ...sources,
      'server/agent-v2/loop.js': `await ctx.clientBridge.applyCanvasBatch(batch)\nawait clientBridge.createShape(x)\nfetch('https://openrouter.ai/api/v1/chat/completions')\nif (shape.type === 'frame') ${LEGACY_ASSISTANT_NAME}Turn()`,
    },
  })
  assert.equal(a.wrong_way_imports, 4)
  assert.equal(a.import_loops, 1)
  assert.equal(a.board_batch_callers, 1)
  assert.equal(a.board_direct_commits, 1)
  assert.equal(a.model_endpoint_files, 1)
  assert.deepEqual(a.shape_type_checks, { uses: 1, files: 1 })
  assert.equal(a.old_names.assistant.uses, 1)
  assert.equal(a.unreached_files, 1)
  assert.equal(architectureRows(a).length, 9)
})
