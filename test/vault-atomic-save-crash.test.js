import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * Fault-injection hooks for `node:fs/promises`.
 *
 * When idle (all hooks null/false), every call passes straight through to the
 * real Node filesystem so tests run against real files in a temp vault.
 */
const fsFault = vi.hoisted(() => ({
  record: false,
  events: [],
  onOpen: null,
  onRename: null,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    async open(filePath, flags, mode) {
      if (fsFault.record) fsFault.events.push({ op: 'open', path: String(filePath), flags })
      const handle = await actual.open(filePath, flags, mode)
      if (!fsFault.onOpen) return handle
      return fsFault.onOpen(handle, String(filePath), flags, actual)
    },
    async rename(oldPath, newPath) {
      if (fsFault.record) fsFault.events.push({ op: 'rename', from: String(oldPath), to: String(newPath) })
      if (fsFault.onRename) {
        await fsFault.onRename(String(oldPath), String(newPath), actual)
      }
      return actual.rename(oldPath, newPath)
    },
  }
})

import { deleteAppDataSqlite, doctor } from '../src/commands/doctor.js'
import { initVault } from '../src/commands/init.js'
import { canvasFile, vaultPaths } from '../src/lib/paths.js'
import { listVaultBoards, loadCanvas, rebuildIndex, saveCanvas } from '../src/storage/store.js'
import { listAssetFiles, putAsset } from '../src/vault/assets.js'
import { commentsFile, readBoardPins, savePin } from '../src/vault/comments.js'
import { dreamNoteFile, listDreamNoteKeys, readDreamNote, writeDreamNote } from '../src/vault/dream-notes.js'
import { listEditions, readEdition, saveEdition } from '../src/vault/editions.js'
import { appendMemory, listMemory } from '../src/vault/memory.js'
import { readVaultSkillsState, writeVaultSkill } from '../src/vault/skills.js'
import { rmTempRoot, sampleDocument, tempCtx } from './helpers.js'

const clean = []

function resetFsFault() {
  fsFault.record = false
  fsFault.events = []
  fsFault.onOpen = null
  fsFault.onRename = null
}

afterEach(async () => {
  resetFsFault()
  while (clean.length) await rmTempRoot(clean.pop())
})

async function makeVault() {
  const t = await tempCtx()
  clean.push(t.root)
  await initVault(t.vault, t.ctx)
  return t
}

function boardSnapshot(label, extraShapes = {}) {
  return sampleDocument({
    shapes: {
      n1: { id: 'n1', type: 'note', x: 100, y: 120, w: 220, h: 140, props: { content: label } },
      ...extraShapes,
    },
  })
}

async function listTmpFiles(dir) {
  const names = await readdir(dir)
  return names.filter((name) => name.endsWith('.tmp'))
}

async function reopenAfterFreshRebuild(t, kind, id) {
  await deleteAppDataSqlite(t.vault, t.ctx)
  const report = await doctor(t.vault, { rebuild: true }, t.ctx)
  const loaded = await loadCanvas(t.vault, kind, id, t.ctx)
  return { report, loaded }
}

describe('atomic tmp-to-rename save contract (trust-save-safe)', () => {
  it('commits via unique .tmp -> write -> fsync -> rename and persists across reopen', async () => {
    const t = await makeVault()
    const v1 = await saveCanvas(t.vault, {
      kind: 'project',
      id: 'studio-plan',
      snapshot: boardSnapshot('version one'),
      title: 'Studio Plan',
    }, t.ctx)

    const target = canvasFile(t.vault, 'project', 'studio-plan')
    const syncedPaths = []

    fsFault.record = true
    fsFault.onOpen = (handle, filePath) => {
      const origSync = handle.sync.bind(handle)
      handle.sync = async () => {
        syncedPaths.push(filePath)
        return origSync()
      }
      return handle
    }

    const v2 = await saveCanvas(t.vault, {
      kind: 'project',
      id: 'studio-plan',
      snapshot: boardSnapshot('version two', {
        n2: { id: 'n2', type: 'note', x: 360, y: 120, w: 220, h: 140, props: { content: 'second card' } },
      }),
      expectedRev: v1.contentRev,
      title: 'Studio Plan',
    }, t.ctx)

    // Write went to a unique .tmp sibling opened with wx, synced, then renamed onto target.
    const targetRename = fsFault.events.find((e) => e.op === 'rename' && e.to === target)
    expect(targetRename).toBeDefined()
    expect(targetRename.from).toMatch(/studio-plan\.json\.\d+\.[a-f0-9]+\.tmp$/)
    expect(fsFault.events.some((e) => e.op === 'open' && e.path === target)).toBe(false)
    expect(fsFault.events.some((e) => e.op === 'open' && e.path === targetRename.from && e.flags === 'wx')).toBe(true)
    expect(syncedPaths).toContain(targetRename.from)

    // No scratch files remain, .bak keeps v1, committed file holds v2.
    expect(await listTmpFiles(dirname(target))).toEqual([])
    expect(JSON.parse(await readFile(`${target}.bak`, 'utf8')).shapes.n1.props.content).toBe('version one')
    expect(JSON.parse(await readFile(target, 'utf8')).shapes.n1.props.content).toBe('version two')

    // Reopen directly and after deleting SQLite + doctor --rebuild both return intact v2.
    const direct = await loadCanvas(t.vault, 'project', 'studio-plan', t.ctx)
    expect(direct.rev).toBe(v2.rev)
    expect(direct.document.shapes.n1.props.content).toBe('version two')
    expect(direct.document.shapes.n2.props.content).toBe('second card')

    const { report, loaded } = await reopenAfterFreshRebuild(t, 'project', 'studio-plan')
    expect(report.errors).toEqual([])
    expect(loaded.rev).toBe(v2.rev)
    expect(loaded.document.shapes.n1.props.content).toBe('version two')
    expect(loaded.document.shapes.n2.props.content).toBe('second card')
  })

  it('preserves intact v1 on disk and across reopen when rename fails after temp write', async () => {
    const t = await makeVault()
    const v1 = await saveCanvas(t.vault, {
      kind: 'project',
      id: 'rename-crash',
      snapshot: boardSnapshot('committed v1'),
      title: 'Rename Crash',
    }, t.ctx)
    const target = canvasFile(t.vault, 'project', 'rename-crash')
    const v1Bytes = await readFile(target, 'utf8')

    let observedTmpPayload = null
    let targetBytesAtRenameTime = null
    fsFault.onRename = async (from, to, actual) => {
      if (to !== target) return
      // At the moment rename is attempted, tmp holds complete v2 while target is still intact v1.
      observedTmpPayload = JSON.parse(await actual.readFile(from, 'utf8'))
      targetBytesAtRenameTime = await actual.readFile(to, 'utf8')
      const err = new Error('simulated crash before rename commit')
      err.code = 'EIO'
      throw err
    }

    await expect(saveCanvas(t.vault, {
      kind: 'project',
      id: 'rename-crash',
      snapshot: boardSnapshot('uncommitted v2'),
      expectedRev: v1.contentRev,
      title: 'Rename Crash',
    }, t.ctx)).rejects.toThrow('simulated crash before rename commit')

    expect(observedTmpPayload.shapes.n1.props.content).toBe('uncommitted v2')
    expect(targetBytesAtRenameTime).toBe(v1Bytes)

    // Committed file is byte-for-byte unchanged, and scratch .tmp was cleaned up.
    expect(await readFile(target, 'utf8')).toBe(v1Bytes)
    expect(await listTmpFiles(dirname(target))).toEqual([])

    const direct = await loadCanvas(t.vault, 'project', 'rename-crash', t.ctx)
    expect(direct.rev).toBe(v1.rev)
    expect(direct.document.shapes.n1.props.content).toBe('committed v1')

    const { report, loaded } = await reopenAfterFreshRebuild(t, 'project', 'rename-crash')
    expect(report.errors).toEqual([])
    expect(loaded.rev).toBe(v1.rev)
    expect(loaded.document.shapes.n1.props.content).toBe('committed v1')
  })

  it('preserves intact v1 when temp file write fails mid-payload with partial bytes', async () => {
    const t = await makeVault()
    const v1 = await saveCanvas(t.vault, {
      kind: 'project',
      id: 'partial-write',
      snapshot: boardSnapshot('intact v1'),
      title: 'Partial Write',
    }, t.ctx)
    const target = canvasFile(t.vault, 'project', 'partial-write')
    const v1Bytes = await readFile(target, 'utf8')
    let renameCalledForTarget = false

    fsFault.onOpen = (handle, filePath) => {
      if (!filePath.startsWith(`${target}.`) || filePath.includes('.bak.')) return handle
      const origWriteFile = handle.writeFile.bind(handle)
      handle.writeFile = async (data, encoding) => {
        // Write only a truncated prefix to the temp file, then fail like ENOSPC.
        const partial = String(data).slice(0, 32)
        await origWriteFile(partial, encoding)
        const err = new Error('simulated disk full mid-write')
        err.code = 'ENOSPC'
        throw err
      }
      return handle
    }
    fsFault.onRename = (_from, to) => {
      if (to === target) renameCalledForTarget = true
    }

    await expect(saveCanvas(t.vault, {
      kind: 'project',
      id: 'partial-write',
      snapshot: boardSnapshot('half-written v2'),
      expectedRev: v1.contentRev,
      title: 'Partial Write',
    }, t.ctx)).rejects.toThrow('simulated disk full mid-write')

    expect(renameCalledForTarget).toBe(false)
    expect(await readFile(target, 'utf8')).toBe(v1Bytes)
    expect(await listTmpFiles(dirname(target))).toEqual([])

    const { report, loaded } = await reopenAfterFreshRebuild(t, 'project', 'partial-write')
    expect(report.errors).toEqual([])
    expect(loaded.rev).toBe(v1.rev)
    expect(loaded.document.shapes.n1.props.content).toBe('intact v1')
  })

  it('preserves intact v1 when fsync fails before rename', async () => {
    const t = await makeVault()
    const v1 = await saveCanvas(t.vault, {
      kind: 'project',
      id: 'fsync-fail',
      snapshot: boardSnapshot('before fsync failure'),
      title: 'Fsync Fail',
    }, t.ctx)
    const target = canvasFile(t.vault, 'project', 'fsync-fail')
    const v1Bytes = await readFile(target, 'utf8')
    let renameCalledForTarget = false

    fsFault.onOpen = (handle, filePath) => {
      if (!filePath.startsWith(`${target}.`) || filePath.includes('.bak.')) return handle
      handle.sync = async () => {
        const err = new Error('simulated fsync I/O failure')
        err.code = 'EIO'
        throw err
      }
      return handle
    }
    fsFault.onRename = (_from, to) => {
      if (to === target) renameCalledForTarget = true
    }

    await expect(saveCanvas(t.vault, {
      kind: 'project',
      id: 'fsync-fail',
      snapshot: boardSnapshot('unsynced v2'),
      expectedRev: v1.contentRev,
      title: 'Fsync Fail',
    }, t.ctx)).rejects.toThrow('simulated fsync I/O failure')

    expect(renameCalledForTarget).toBe(false)
    expect(await readFile(target, 'utf8')).toBe(v1Bytes)
    expect(await listTmpFiles(dirname(target))).toEqual([])

    const loaded = await loadCanvas(t.vault, 'project', 'fsync-fail', t.ctx)
    expect(loaded.rev).toBe(v1.rev)
    expect(loaded.document.shapes.n1.props.content).toBe('before fsync failure')
  })

  it('leaves no partial board file when first-save rename fails on a new board', async () => {
    const t = await makeVault()
    const target = canvasFile(t.vault, 'project', 'brand-new')

    fsFault.onRename = (_from, to) => {
      if (to !== target) return
      const err = new Error('simulated first-save rename failure')
      err.code = 'EIO'
      throw err
    }

    await expect(saveCanvas(t.vault, {
      kind: 'project',
      id: 'brand-new',
      snapshot: boardSnapshot('never committed'),
      title: 'Brand New',
    }, t.ctx)).rejects.toThrow('simulated first-save rename failure')

    expect(existsSync(target)).toBe(false)
    expect(await listTmpFiles(dirname(target))).toEqual([])
    expect(await loadCanvas(t.vault, 'project', 'brand-new', t.ctx)).toBeNull()
    expect((await listVaultBoards(t.vault, t.ctx)).some((b) => b.id === 'brand-new')).toBe(false)

    const report = await doctor(t.vault, { rebuild: true }, t.ctx)
    expect(report.errors).toEqual([])
  })

  it('ignores leftover partial/corrupt .tmp remnants after an abrupt crash and saves cleanly next time', async () => {
    const t = await makeVault()
    const v1 = await saveCanvas(t.vault, {
      kind: 'project',
      id: 'sigkill-recovery',
      snapshot: boardSnapshot('safe committed v1'),
      title: 'Sigkill Recovery',
    }, t.ctx)
    const target = canvasFile(t.vault, 'project', 'sigkill-recovery')
    const dir = dirname(target)

    // Simulate SIGKILL between temp write and rename: cleanup never ran, leaving stale .tmp files.
    await writeFile(`${target}.99991.deadbeef1234.tmp`, '{"version":2,"shapes":{"n1":{"id":"n1","props":{"content":"HALF')
    await writeFile(`${target}.99992.cafebabe5678.tmp`, JSON.stringify({
      ...boardSnapshot('unrenamed v2 in tmp'),
      rev: 2,
      contentRev: 2,
      title: 'Unrenamed Title',
    }))
    await writeFile(`${target}.tmp`, '\x00\xffnot-json-legacy-tmp')
    await writeFile(`${target}.bak.99993.0123456789ab.tmp`, '{truncated bak scratch')

    // Direct load, board listing, and full SQLite rebuild all ignore .tmp remnants and return intact v1.
    const loadedBefore = await loadCanvas(t.vault, 'project', 'sigkill-recovery', t.ctx)
    expect(loadedBefore.rev).toBe(v1.rev)
    expect(loadedBefore.document.title).toBe('Sigkill Recovery')
    expect(loadedBefore.document.shapes.n1.props.content).toBe('safe committed v1')

    const { report, loaded: rebuiltLoaded } = await reopenAfterFreshRebuild(t, 'project', 'sigkill-recovery')
    expect(report.errors).toEqual([])
    expect(rebuiltLoaded.rev).toBe(v1.rev)
    expect(rebuiltLoaded.document.shapes.n1.props.content).toBe('safe committed v1')

    const boards = await listVaultBoards(t.vault, t.ctx)
    expect(boards.filter((b) => b.kind === 'project')).toHaveLength(1)
    expect(boards.find((b) => b.id === 'sigkill-recovery')?.title).toBe('Sigkill Recovery')

    // A subsequent save succeeds despite the leftover .tmp files and persists v2 cleanly.
    const v2 = await saveCanvas(t.vault, {
      kind: 'project',
      id: 'sigkill-recovery',
      snapshot: boardSnapshot('clean v2 after recovery'),
      expectedRev: v1.contentRev,
      title: 'Sigkill Recovery',
    }, t.ctx)
    expect(v2.rev).toBe(v1.rev + 1)

    const { report: afterReport, loaded: loadedAfter } = await reopenAfterFreshRebuild(t, 'project', 'sigkill-recovery')
    expect(afterReport.errors).toEqual([])
    expect(loadedAfter.rev).toBe(v2.rev)
    expect(loadedAfter.document.shapes.n1.props.content).toBe('clean v2 after recovery')
    expect((await readdir(dir)).filter((name) => name.endsWith('.json'))).toEqual(['sigkill-recovery.json'])
  })

  it('falls back to intact .bak when primary board file is corrupted', async () => {
    const t = await makeVault()
    const v1 = await saveCanvas(t.vault, {
      kind: 'project',
      id: 'bak-fallback',
      snapshot: boardSnapshot('previous intact v1'),
      title: 'Bak Fallback',
    }, t.ctx)
    await saveCanvas(t.vault, {
      kind: 'project',
      id: 'bak-fallback',
      snapshot: boardSnapshot('committed v2'),
      expectedRev: v1.contentRev,
      title: 'Bak Fallback',
    }, t.ctx)

    // Corrupt primary JSON directly; .bak still holds intact v1 from the v1 -> v2 atomic write.
    const target = canvasFile(t.vault, 'project', 'bak-fallback')
    await writeFile(target, '{"version":2,"shapes":{"n1":')

    const loaded = await loadCanvas(t.vault, 'project', 'bak-fallback', t.ctx)
    expect(loaded).not.toBeNull()
    expect(loaded.rev).toBe(v1.rev)
    expect(loaded.document.shapes.n1.props.content).toBe('previous intact v1')

    const rebuilt = await rebuildIndex(t.vault, t.ctx)
    expect(rebuilt.canvases.some((c) => c.id === 'project:bak-fallback' && c.rev === v1.rev)).toBe(true)
    expect(rebuilt.errors.some((e) => e.includes('Used backup'))).toBe(true)
  })
})

describe('vault JSON, JSONL, Markdown, and asset atomic crash recovery', () => {
  it('keeps committed comments, editions, memory, skills, dream notes, and assets intact on rename failure and ignores stale .tmp files', async () => {
    const t = await makeVault()
    const paths = vaultPaths(t.vault)

    // Seed intact v1 for every vault file kind.
    await savePin(t.vault, 'home', {
      id: 'pin-1',
      x: 50,
      y: 60,
      text: 'v1 pin note',
      createdAt: '2026-11-27T10:00:00.000Z',
      updatedAt: '2026-11-27T10:00:00.000Z',
    })
    await saveEdition(t.vault, { id: 'morning-brief', name: 'Morning Brief', intent: 'v1 intent' })
    await appendMemory(t.vault, 'facts', { id: 'fact-1', text: 'v1 fact' })
    await writeVaultSkill(t.vault, {
      name: 'layout-check',
      description: 'Check board alignment',
      body: 'v1 skill instructions',
    })
    await writeDreamNote(t.vault, '2026-11-27', { meta: { source: 'dream' }, body: 'v1 dream note' })
    const asset = await putAsset(t.vault, Buffer.from('intact-png-bytes'), 'image/png')

    const targets = new Set([
      commentsFile(t.vault, 'home'),
      join(paths.editions, 'morning-brief.json'),
      paths.facts,
      join(paths.skillsDir, 'layout-check.md'),
      dreamNoteFile(t.vault, '2026-11-27'),
    ])

    // Fail rename for every v1 -> v2 update.
    fsFault.onRename = (_from, to) => {
      if (!targets.has(to)) return
      const err = new Error(`simulated crash before rename: ${to}`)
      err.code = 'EIO'
      throw err
    }

    await expect(savePin(t.vault, 'home', {
      id: 'pin-1',
      x: 50,
      y: 60,
      text: 'v2 pin note',
      createdAt: '2026-11-27T10:00:00.000Z',
      updatedAt: '2026-11-27T11:00:00.000Z',
    })).rejects.toThrow('simulated crash before rename')
    await expect(saveEdition(t.vault, { id: 'morning-brief', name: 'Morning Brief', intent: 'v2 intent' }))
      .rejects.toThrow('simulated crash before rename')
    await expect(appendMemory(t.vault, 'facts', { id: 'fact-2', text: 'v2 fact' }))
      .rejects.toThrow('simulated crash before rename')
    await expect(writeVaultSkill(t.vault, {
      name: 'layout-check',
      description: 'Check board alignment',
      body: 'v2 skill instructions',
    }, { overwrite: true })).rejects.toThrow('simulated crash before rename')
    await expect(writeDreamNote(t.vault, '2026-11-27', {
      meta: { source: 'dream' },
      body: 'v2 dream note',
    }, { replace: true })).rejects.toThrow('simulated crash before rename')

    resetFsFault()

    // Plant leftover partial .tmp files in every directory to simulate abrupt SIGKILL remnants.
    await writeFile(`${commentsFile(t.vault, 'home')}.123.abcd12.tmp`, '{"version":1,"pins":[')
    await writeFile(join(paths.editions, 'morning-brief.json.123.abcd12.tmp'), '{"format":"a6-edition-v1"')
    await writeFile(`${paths.facts}.123.abcd12.tmp`, '{"id":"fact-2","text":')
    await writeFile(join(paths.skillsDir, 'layout-check.md.123.abcd12.tmp'), '---\nname: broken')
    await writeFile(`${dreamNoteFile(t.vault, '2026-11-27')}.123.abcd12.tmp`, '---\nhash: partial')
    await writeFile(join(paths.assets, `${asset.hash}.png.123.abcd12.tmp`), Buffer.from('partial'))

    // Every reader returns strictly intact v1 and every listing skips .tmp remnants.
    expect((await readBoardPins(t.vault, 'home')).map((p) => p.text)).toEqual(['v1 pin note'])
    expect((await readEdition(t.vault, 'morning-brief')).intent).toBe('v1 intent')
    expect((await listEditions(t.vault)).map((e) => e.id)).toEqual(['morning-brief'])
    expect((await listMemory(t.vault, 'facts')).map((r) => r.text)).toEqual(['v1 fact'])
    const skills = await readVaultSkillsState(t.vault)
    expect(skills.userSkills.map((s) => ({ name: s.name, body: s.body, status: s.status }))).toEqual([
      { name: 'layout-check', body: 'v1 skill instructions', status: 'ok' },
    ])
    expect((await readDreamNote(t.vault, '2026-11-27')).body).toBe('v1 dream note')
    expect((await listDreamNoteKeys(t.vault)).days).toEqual(['2026-11-27'])
    expect(await listAssetFiles(t.vault)).toEqual([`${asset.hash}.png`])

    // Subsequent normal writes succeed cleanly and persist v2.
    await saveEdition(t.vault, { id: 'morning-brief', name: 'Morning Brief', intent: 'v2 intent' })
    await writeVaultSkill(t.vault, {
      name: 'layout-check',
      description: 'Check board alignment',
      body: 'v2 skill instructions',
    }, { overwrite: true })
    await writeDreamNote(t.vault, '2026-11-27', {
      meta: { source: 'dream' },
      body: 'v2 dream note',
    }, { replace: true })

    expect((await readEdition(t.vault, 'morning-brief')).intent).toBe('v2 intent')
    expect((await readVaultSkillsState(t.vault)).userSkills[0].body).toBe('v2 skill instructions')
    expect((await readDreamNote(t.vault, '2026-11-27')).body).toBe('v2 dream note')
  })
})
