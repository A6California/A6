/**
 * Guard: the native canvas engine must not statically import tldraw.
 *
 * Why this is a test and not a note in a doc: until August 2026 the engine did
 * import it, by a route nobody would guess — NativeContextMenu pulled
 * `alignShapes`/`distributeShapes` from `src/utils/canvasActions.js`, and the
 * adapter pulled `layoutShapes` from the same place. That module imports
 * `tldraw`, `@tldraw/utils` and `@tldraw/editor` at module scope, so every A6
 * user downloaded the tldraw runtime to render a canvas that never used it.
 * Nothing failed; the dependency was simply invisible.
 *
 * A static import is bundled unconditionally, so this walk over static edges is
 * the same question a bundler asks. Dynamic `import()` is deliberately not
 * followed: those are split into their own chunks and load only when the code
 * path runs. `adapters/snapshotAdapter.js` is the one that matters — it reads
 * `@tldraw/tlschema` to migrate a legacy snapshot, and it is reached only
 * through `await import(...)` on the migration path.
 *
 * If this fails, the fix is almost never to relax the test. Move the shared
 * code into the engine (see `layout/arrangeShapes.js`) instead.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, resolve, extname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ENTRY = resolve(HERE, 'NativeCanvasView.jsx')
const REPO = resolve(HERE, '../..')

const CANDIDATE_SUFFIXES = ['', '.js', '.jsx', '.ts', '.tsx', '/index.js', '/index.jsx']

const isTldraw = (spec) =>
  spec === 'tldraw' || spec.startsWith('tldraw/') || spec.startsWith('@tldraw/')

/** Resolve a relative specifier to a file on disk, or null for bare/unresolvable ones. */
function resolveSpec(spec, fromFile) {
  if (!spec.startsWith('.')) return null
  const base = resolve(dirname(fromFile), spec)
  for (const suffix of CANDIDATE_SUFFIXES) {
    const candidate = base + suffix
    if (extname(candidate) && existsSync(candidate)) return candidate
  }
  return null
}

/** Static import/export specifiers in a module, ignoring `import()` calls. */
function staticSpecifiers(source) {
  const specs = []
  for (const m of source.matchAll(
    /(?:^|\n)\s*(?:import|export)\b[\s\S]{0,400}?\bfrom\s*['"]([^'"]+)['"]/g
  )) {
    specs.push(m[1])
  }
  // Side-effect imports: `import 'tldraw/tldraw.css'`
  for (const m of source.matchAll(/(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g)) {
    specs.push(m[1])
  }
  return specs
}

/**
 * Walk static edges from the entry, returning every offender with the chain
 * that reached it, so a failure names the import to remove.
 */
function findStaticTldrawImports(entry) {
  const parentOf = new Map([[entry, null]])
  const queue = [entry]
  const offenders = []

  while (queue.length) {
    const file = queue.shift()
    let source
    try {
      source = readFileSync(file, 'utf8')
    } catch {
      continue
    }

    const specs = staticSpecifiers(source)

    const tldrawSpecs = [...new Set(specs.filter(isTldraw))]
    if (tldrawSpecs.length) {
      const chain = []
      for (let f = file; f; f = parentOf.get(f)) chain.unshift(f.replace(`${REPO}/`, ''))
      offenders.push({ file: file.replace(`${REPO}/`, ''), specs: tldrawSpecs, chain })
    }

    for (const spec of specs) {
      const next = resolveSpec(spec, file)
      if (next && !parentOf.has(next)) {
        parentOf.set(next, file)
        queue.push(next)
      }
    }
  }

  return offenders
}

describe('canvas engine tldraw independence', () => {
  it('reaches no tldraw import through static edges', () => {
    const offenders = findStaticTldrawImports(ENTRY)

    const report = offenders
      .map((o) => `${o.file} imports ${o.specs.join(', ')}\n    via ${o.chain.join('\n     -> ')}`)
      .join('\n\n')

    expect(report).toBe('')
  })

  it('walks far enough to be meaningful', () => {
    // A resolver regression that silently walked nothing would make the guard
    // above pass for the wrong reason.
    const seen = new Set()
    const queue = [ENTRY]
    seen.add(ENTRY)
    while (queue.length) {
      const file = queue.shift()
      let source
      try {
        source = readFileSync(file, 'utf8')
      } catch {
        continue
      }
      for (const spec of staticSpecifiers(source)) {
        const next = resolveSpec(spec, file)
        if (next && !seen.has(next)) {
          seen.add(next)
          queue.push(next)
        }
      }
    }
    expect(seen.size).toBeGreaterThan(50)
  })

  it('detects a tldraw import when one is present, through a chain', () => {
    // Proves the walk reads file contents and follows edges, rather than
    // passing because it found nothing anywhere. A fixture is used rather than
    // a real shell: every remaining tldraw importer in the tree is scheduled
    // for removal, and this assertion must not become the reason one of them
    // has to stay.
    const dir = mkdtempSync(join(tmpdir(), 'tldraw-guard-'))
    try {
      writeFileSync(join(dir, 'leaf.js'), "import { Tldraw } from 'tldraw'\nexport const leaf = Tldraw\n")
      writeFileSync(join(dir, 'mid.js'), "import { leaf } from './leaf.js'\nexport const mid = leaf\n")
      writeFileSync(join(dir, 'entry.js'), "import { mid } from './mid.js'\nexport default mid\n")

      const offenders = findStaticTldrawImports(join(dir, 'entry.js'))

      expect(offenders).toHaveLength(1)
      expect(offenders[0].specs).toEqual(['tldraw'])
      // The reported chain must name the whole route, not just the offender.
      expect(offenders[0].chain.map((f) => f.split('/').pop())).toEqual([
        'entry.js',
        'mid.js',
        'leaf.js',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not mistake a dynamic import for a static one', () => {
    // snapshotAdapter is reached this way, and treating it as static would
    // make the guard unpassable for a dependency that is already split out.
    const dir = mkdtempSync(join(tmpdir(), 'tldraw-guard-'))
    try {
      writeFileSync(
        join(dir, 'entry.js'),
        "export async function go() {\n  const m = await import('tldraw')\n  return m\n}\n"
      )
      expect(findStaticTldrawImports(join(dir, 'entry.js'))).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
