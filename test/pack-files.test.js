import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { desktopWindowOptions } from '../src/desktop/window-options.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const packYaml = readFileSync(join(root, 'desktop/electron-builder.yml'), 'utf8')

function packRoots(yaml) {
  const roots = new Set()
  let inFiles = false
  for (const line of yaml.split('\n')) {
    if (/^files:\s*$/.test(line)) {
      inFiles = true
      continue
    }
    if (inFiles && /^\S/.test(line)) break
    if (!inFiles) continue
    const match = line.match(/^\s+-\s+'?([^'\s]+)'?\s*$/)
    if (!match) continue
    const spec = match[1]
    if (spec.startsWith('!')) continue
    roots.add(spec.split('/')[0])
  }
  return roots
}

function* walkJs(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'release' || name === 'test') continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) {
      yield* walkJs(full)
      continue
    }
    if (name.endsWith('.test.js')) continue
    if (name.endsWith('.js') || name.endsWith('.jsx') || name.endsWith('.cjs') || name.endsWith('.mjs')) {
      yield full
    }
  }
}

function localSpecs(file) {
  const text = readFileSync(file, 'utf8')
  const specs = []
  const re = /from\s+['"](\.\.?\/[^'"]+)['"]|require\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g
  let match
  while ((match = re.exec(text))) specs.push(match[1] || match[2])
  return specs
}

function resolveImport(fromFile, spec) {
  const base = resolve(dirname(fromFile), spec)
  const candidates = [base, `${base}.js`, `${base}.jsx`, `${base}.cjs`, `${base}.mjs`, join(base, 'index.js')]
  return candidates.find((path) => existsSync(path)) || null
}

describe('packaged desktop files', () => {
  it('ships the preload selected by the native window', () => {
    const preload = desktopWindowOptions().webPreferences.preload
    const packagedPath = relative(root, preload).replace(/\\/g, '/')
    expect(existsSync(preload)).toBe(true)
    expect(packYaml.split('\n').map((line) => line.trim())).toContain(`- ${packagedPath}`)
  })

  it('serves Settings keys without importing the Em graph', () => {
    const src = readFileSync(join(root, 'src/runtime/muse-keys-http.js'), 'utf8')
    expect(src).not.toMatch(/agent-v2|sceneContract|imagePayloadBudgets/)
  })

  it('includes the shared/ runtime modules the .app was missing', () => {
    const roots = packRoots(packYaml)
    expect(roots.has('shared')).toBe(true)
    expect(roots.has('routes')).toBe(true)
    expect(existsSync(join(root, 'shared/imagePayloadBudgets.js'))).toBe(true)
  })

  it('covers every local import from the packaged runtime trees', () => {
    const roots = packRoots(packYaml)
    const missing = []
    for (const tree of ['src', 'server', 'desktop', 'bin', 'shared', 'routes']) {
      for (const file of walkJs(join(root, tree))) {
        for (const spec of localSpecs(file)) {
          const resolved = resolveImport(file, spec)
          if (!resolved) continue
          const rel = relative(root, resolved).replace(/\\/g, '/')
          if (rel.startsWith('node_modules/')) continue
          const top = rel.split('/')[0]
          if (!roots.has(top)) missing.push(`${relative(root, file)} -> ${rel}`)
        }
      }
    }
    expect(missing).toEqual([])
  })
})
