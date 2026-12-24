import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.js'
import { initVault } from '../src/commands/init.js'
import { writeVaultSchedules } from '../src/vault/schedules.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const clean = []
afterEach(async () => {
  while (clean.length) await rmTempRoot(clean.pop())
})

function makeIo(cwd, env) {
  let out = ''
  let err = ''
  return {
    cwd,
    env,
    stdout: { write: (s) => { out += s } },
    stderr: { write: (s) => { err += s } },
    read: () => ({ out, err }),
  }
}

describe('CLI router dispatch and flags', () => {
  it('prints identical help for empty argv, help, --help, and -h', async () => {
    const t = await tempCtx()
    clean.push(t.root)

    const outputs = []
    for (const argv of [[], ['help'], ['--help'], ['-h']]) {
      const io = makeIo(t.root, t.env)
      expect(await runCli(argv, io)).toBe(0)
      expect(io.read().err).toBe('')
      outputs.push(io.read().out)
    }

    expect(outputs[0]).toContain('a6 — local-first canvas and Em')
    expect(outputs[1]).toBe(outputs[0])
    expect(outputs[2]).toBe(outputs[0])
    expect(outputs[3]).toBe(outputs[0])
  })

  it('rejects unknown commands including Object.prototype property names', async () => {
    const t = await tempCtx()
    clean.push(t.root)

    for (const cmd of ['nope', 'toString', 'constructor']) {
      const io = makeIo(t.root, t.env)
      expect(await runCli([cmd], io)).toBe(1)
      expect(io.read().out).toBe('')
      expect(io.read().err).toBe(`Unknown command: ${cmd}\n`)
    }
  })

  it('initializes A6_VAULT when init has no positional folder argument', async () => {
    const t = await tempCtx()
    clean.push(t.root)
    const io = makeIo(t.root, { ...t.env, A6_VAULT: t.vault })

    expect(await runCli(['init'], io)).toBe(0)
    expect(io.read().out).toContain(`Initialized vault at ${t.vault}`)
    expect(existsSync(join(t.vault, '.a6', 'config.toml'))).toBe(true)
  })

  it('returns exit 1 from doctor when a vault canvas file is corrupt', async () => {
    const t = await tempCtx()
    clean.push(t.root)
    await initVault(t.vault, t.ctx)
    await mkdir(join(t.vault, 'canvases', 'daily'), { recursive: true })
    await writeFile(join(t.vault, 'canvases', 'daily', '2026-01-01.json'), '{not-json')

    const io = makeIo(t.root, t.env)
    expect(await runCli(['doctor', '--vault', t.vault], io)).toBe(1)
    const report = JSON.parse(io.read().out)
    expect(report.errors.length).toBeGreaterThan(0)
  })

  it('prints capture usage when no URLs are given', async () => {
    const t = await tempCtx()
    clean.push(t.root)
    const io = makeIo(t.root, t.env)

    expect(await runCli(['capture', '--vault', t.vault], io)).toBe(1)
    expect(io.read().err).toBe('a6 capture <url...> [--vault dir] [--board id] [--title text]\n')
  })

  it('handles memory usage errors, missing keys, and draft week-key ordering', async () => {
    const t = await tempCtx()
    clean.push(t.root)
    await initVault(t.vault, t.ctx)

    const unknownIo = makeIo(t.root, t.env)
    expect(await runCli(['memory', 'bogus', '--vault', t.vault], unknownIo)).toBe(1)
    expect(unknownIo.read().err).toBe('a6 memory ls|show|rm|export|draft\n')

    const showMissingArgIo = makeIo(t.root, t.env)
    expect(await runCli(['memory', 'show', '--vault', t.vault], showMissingArgIo)).toBe(1)
    expect(showMissingArgIo.read().err).toBe('a6 memory show <YYYY-MM-DD|YYYY-Www>\n')

    const showMissingNoteIo = makeIo(t.root, t.env)
    expect(await runCli(['memory', 'show', '2026-01-01', '--vault', t.vault], showMissingNoteIo)).toBe(1)
    expect(showMissingNoteIo.read().err).toBe('No daily or weekly note for 2026-01-01.\n')

    const rmMissingArgIo = makeIo(t.root, t.env)
    expect(await runCli(['memory', 'rm', '--vault', t.vault], rmMissingArgIo)).toBe(1)
    expect(rmMissingArgIo.read().err).toBe('a6 memory rm <id>\n')

    const rmMissingIdIo = makeIo(t.root, t.env)
    expect(await runCli(['memory', 'rm', 'missing-id', '--vault', t.vault], rmMissingIdIo)).toBe(1)
    expect(rmMissingIdIo.read().out).toBe('removed 0\n')

    const draftMissingWeekIo = makeIo(t.root, t.env)
    expect(await runCli(['memory', 'draft', '--vault', t.vault], draftMissingWeekIo)).toBe(1)
    expect(draftMissingWeekIo.read().err).toBe('a6 memory draft <YYYY-Www>   e.g. a6 memory draft 2026-W39\n')

    for (const argv of [
      ['memory', 'draft', '2026-W39', '--vault', t.vault],
      ['memory', 'draft', '--vault', t.vault, '2026-W39'],
    ]) {
      const draftIo = makeIo(t.root, t.env)
      expect(await runCli(argv, draftIo)).toBe(1)
      expect(draftIo.read().out).toContain('Re-dreaming 2026-W39 (one model call per day, then one for the week). Your notes are not changed.')
      expect(draftIo.read().err).toBe('Add a model key in A6 Settings first.\n')
    }
  })

  it('handles schedules empty ls, --vault before id, missing id, and unknown subcommands', async () => {
    const t = await tempCtx()
    clean.push(t.root)
    await initVault(t.vault, t.ctx)

    const emptyLsIo = makeIo(t.root, t.env)
    expect(await runCli(['schedules', 'ls', '--vault', t.vault], emptyLsIo)).toBe(0)
    expect(emptyLsIo.read().out).toBe('No schedules. Ask Em to set one up; they are saved in .a6/schedules.json.\n')

    await writeVaultSchedules(t.vault, {
      enrollments: [{ recipeId: 'briefing', schedule: '0 7 * * 1-5', timezone: 'UTC', enabled: true }],
    })

    const offIo = makeIo(t.root, t.env)
    expect(await runCli(['schedules', 'off', '--vault', t.vault, 'briefing'], offIo)).toBe(0)
    expect(offIo.read().out).toBe('briefing is off\n')

    const onIo = makeIo(t.root, t.env)
    expect(await runCli(['schedules', 'on', 'briefing', '--vault', t.vault], onIo)).toBe(0)
    expect(onIo.read().out).toBe('briefing is on\n')

    const missingIdIo = makeIo(t.root, t.env)
    expect(await runCli(['schedules', 'off', '--vault', t.vault], missingIdIo)).toBe(1)
    expect(missingIdIo.read().err).toBe('a6 schedules off <id>\n')

    const unknownSubIo = makeIo(t.root, t.env)
    expect(await runCli(['schedules', 'bogus', '--vault', t.vault], unknownSubIo)).toBe(1)
    expect(unknownSubIo.read().err).toBe('a6 schedules ls|off <id>|on <id>|rm <id>\n')
  })

  it('handles dictation default status, explicit status, rm, and unknown subcommand', async () => {
    const t = await tempCtx()
    clean.push(t.root)
    const modelsDir = join(t.root, 'dictation-models')
    const env = { ...t.env, A6_DICTATION_MODELS: modelsDir }

    for (const argv of [['dictation'], ['dictation', 'status']]) {
      const statusIo = makeIo(t.root, env)
      expect(await runCli(argv, statusIo)).toBe(0)
      expect(statusIo.read().out).toContain(`Speech model not downloaded`)
      expect(statusIo.read().out).toContain('Run: a6 dictation download')
    }

    const rmIo = makeIo(t.root, env)
    expect(await runCli(['dictation', 'rm'], rmIo)).toBe(0)
    expect(rmIo.read().out).toBe(`Removed the speech model from ${modelsDir}\n`)

    const bogusIo = makeIo(t.root, env)
    expect(await runCli(['dictation', 'bogus'], bogusIo)).toBe(1)
    expect(bogusIo.read().err).toBe('a6 dictation status|download|rm\n')
  })
})
