import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('../scripts/check-env-vars.mjs', import.meta.url))

// Built by concatenation so this file does not trip the check it tests.
const pe = 'process.' + 'env'
const listed = 'A6_' + 'LISTED'
const unlisted = 'A6_' + 'NOT_LISTED'

const made = []

// A throwaway checkout: the script finds its root from its own location.
function makeRepo({ git = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a6-env-check-'))
  made.push(root)
  write(root, 'scripts/check-env-vars.mjs', fs.readFileSync(SCRIPT, 'utf8'))
  write(root, '.env.example', `# ${listed}=   # a listed name\n`)
  write(root, '.gitignore', 'tmp-appdata/\ntmp-vault/\n')
  write(root, 'src/app.js', `export const a = ${pe}.${listed}\n`)
  if (git) {
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', '-A'], { cwd: root })
  }
  return root
}

function write(root, rel, text) {
  const file = path.join(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

function check(root) {
  const run = spawnSync(process.execPath, [path.join(root, 'scripts/check-env-vars.mjs')], { encoding: 'utf8' })
  return { status: run.status, output: run.stdout + run.stderr }
}

// What a Playwright run leaves behind: Vite's dependency cache and a test vault.
function leavePlaywrightOutput(root) {
  write(root, 'tmp-appdata/vite-cache/deps/chunk.js', `if (${pe}.DEBUG || ${pe}.IS_RR_BUILD_REQUEST) {}\n`)
  write(root, 'tmp-vault/notes.js', `${pe}.${unlisted}\n`)
}

afterEach(() => {
  for (const root of made.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('check-env-vars', () => {
  it('passes when every name read in code is listed', () => {
    const run = check(makeRepo())
    expect(run.output).toContain('env check ok: 1 names')
    expect(run.status).toBe(0)
  })

  it('ignores gitignored output left by a Playwright run', () => {
    const root = makeRepo()
    leavePlaywrightOutput(root)
    const run = check(root)
    expect(run.output).toContain('env check ok: 1 names')
    expect(run.status).toBe(0)
  })

  it('fails when a tracked source file reads a name that is not listed', () => {
    const root = makeRepo()
    write(root, 'server/thing.js', `export const b = ${pe}.${unlisted}\n`)
    execFileSync('git', ['add', '-A'], { cwd: root })
    const run = check(root)
    expect(run.status).toBe(1)
    expect(run.output).toContain(`${unlisted}  (first seen in server/thing.js)`)
  })

  it('fails on a new source file that is not committed or ignored yet', () => {
    const root = makeRepo()
    write(root, 'src/new.js', `export const c = ${pe}.${unlisted}\n`)
    const run = check(root)
    expect(run.status).toBe(1)
    expect(run.output).toContain(unlisted)
  })

  it('skips a tracked file that was deleted from the working copy', () => {
    const root = makeRepo()
    fs.rmSync(path.join(root, 'src/app.js'))
    const run = check(root)
    expect(run.output).toContain('env check ok: 0 names')
    expect(run.status).toBe(0)
  })

  it('without git, walks the folder and still skips tmp- folders', () => {
    const root = makeRepo({ git: false })
    leavePlaywrightOutput(root)
    expect(check(root).status).toBe(0)
    write(root, 'server/thing.js', `export const b = ${pe}.${unlisted}\n`)
    const run = check(root)
    expect(run.status).toBe(1)
    expect(run.output).toContain(unlisted)
  })
})
