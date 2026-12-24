import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { vaultPaths } from '../src/lib/paths.js'
import { saveCanvas } from '../src/storage/store.js'
import { writeDreamNote } from '../src/vault/dream-notes.js'
import { writeJsonl } from '../src/vault/memory.js'
import { MAX_COMMAND_CHARS, MAX_RESULT_CHARS, canvasBashSchema, failureHint, newShell, renderBoard, runCanvasBash, textLines } from '../src/runtime/canvas-bash.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const clean = []
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

async function vault() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  await saveCanvas(t.vault, {
    kind: 'project', id: 'pricing-study', title: 'Pricing study',
    snapshot: { shapes: {
      n1: { id: 'n1', type: 'note', props: { content: 'Three tiers: free, pro, team.' } },
      d1: { id: 'd1', type: 'document', props: { htmlContent: '<h1>What we charge</h1><p>Pro is $12 a month.</p><ul><li>Annual gets two months free</li></ul>' } },
      i1: { id: 'i1', type: 'image', props: { caption: 'Competitor price page' } },
    } },
  }, t.ctx)
  await saveCanvas(t.vault, {
    kind: 'project', id: 'kiln-notes', title: 'Kiln notes',
    snapshot: { shapes: { k1: { id: 'k1', type: 'note', props: { content: 'Cone 6 glaze firing' } } } },
  }, t.ctx)
  await writeDreamNote(t.vault, '2026-11-02', { body: '## What you worked on\n- Pricing tiers for the beta' })
  await writeJsonl(join(vaultPaths(t.vault).threads, 'project-kiln-notes.jsonl'), [
    { role: 'user', content: 'Should I raise the price of glaze kits?', timestamp: '2026-11-03T10:00:00Z' },
    { role: 'assistant', content: 'Maybe test it with five customers first.' },
  ])
  return t
}

const run = (t, command) => runCanvasBash({ vaultRoot: t.vault, surfaceId: 'home', command })

describe('canvas_bash text', () => {
  it('turns rich text into one line per paragraph and list item', () => {
    expect(textLines('<h1>Title</h1><p>One &amp; two</p><ul><li>a</li><li>b</li></ul>')).toEqual(['Title', 'One & two', 'a', 'b'])
  })

  it('tags each line with its shape id and type, and counts images it cannot read', () => {
    const text = renderBoard({
      surfaceId: 'project-x', kind: 'project', title: 'X', href: '/project/x',
      shapes: [{ id: 'a', type: 'note', props: { content: 'hello' } }, { id: 'b', type: 'image', props: {} }],
    })
    expect(text).toContain('[a note] hello')
    expect(text).toContain('(1 image not included as text)')
  })
})

describe('canvas_bash over a vault', () => {
  it('greps every board, note and conversation in one command, naming board and shape', async () => {
    const t = await vault()
    const r = await run(t, 'grep -rinE "pricing|what we charge|price" /canvases | sort')
    expect((await run(t, 'rg -in "what we charge" /canvases')).stdout).toContain('[d1 document] What we charge')
    expect(r.exitCode).toBe(0)
    expect(r.stdout).toContain('/canvases/project-pricing-study.md')
    expect(r.stdout).toContain('[d1 document] What we charge')
    expect(r.stdout).toContain('[i1 image, label] Competitor price page')
    expect(r.stdout).toContain('/canvases/notes/2026-11-02.md')
    expect(r.stdout).toContain('/canvases/conversations/project-kiln-notes.md')
  })

  it('pipes and counts like bash', async () => {
    const t = await vault()
    const r = await run(t, 'grep -c "\\[" project-pricing-study.md')
    expect(r.stdout.trim()).toBe('5')
    expect((await run(t, 'cat README.md')).stdout).toContain('one file per board')
  })

  it('says so when nothing matches', async () => {
    const t = await vault()
    const r = await run(t, 'rg -i "zebra crossing" /canvases')
    expect(r.exitCode).toBe(1)
    expect(r.note).toMatch(/No match/)
  })

  it('throws away writes: the next command and the vault never see them', async () => {
    const t = await vault()
    await run(t, 'echo gone > project-kiln-notes.md && rm project-pricing-study.md')
    expect((await run(t, 'cat project-kiln-notes.md')).stdout).toContain('Cone 6 glaze')
    expect((await run(t, 'ls')).stdout).toContain('project-pricing-study.md')
  })

  it('cuts long output and tells Em to narrow the search', async () => {
    const t = await vault()
    const r = await run(t, `for i in $(seq 1 3000); do echo "line $i of a long answer"; done`)
    expect(r.stdout.length).toBe(MAX_RESULT_CHARS)
    expect(r.truncated).toMatch(/Narrow the search/)
  })
})

describe('canvas_bash costs as few rounds as it can', () => {
  it('gives the layout in its description, so Em does not spend a round reading a README', () => {
    const description = canvasBashSchema.function.description
    expect(description).toMatch(/no need to read a README/)
    expect(description).toMatch(/one broad grep -rilE/)
    expect(description).toContain('/canvases/conversations/<board>.md')
  })

  it('lets a broad grep pipe through head even when grep matches over 10 MB', async () => {
    // just-bash's default cap (10 MB) counts every stage of a pipe; this failed in Espen's first search.
    const big = `[n1 note] match ${'x'.repeat(240)}\n`.repeat(50_000)
    expect(big.length).toBeGreaterThan(10 * 1024 * 1024)
    const r = await newShell({ '/canvases/big.md': big }).exec('grep -n match big.md | tail -1 | cut -c1-20')
    expect(r.stderr).toBe('')
    expect(r.stdout).toBe('50000:[n1 note] matc\n')
  }, 20_000)

  it('teaches the two-step search in the README too', async () => {
    const t = await vault()
    const readme = (await run(t, 'cat README.md')).stdout
    expect(readme).toContain("grep -rilE 'word|synonym' .")
    expect(readme).not.toContain('grep -rinE')
  })

  it('says why a command failed and what to do instead', async () => {
    const t = await vault()
    const bad = await run(t, "grep -rinE '(unclosed' .")
    expect(bad).toMatchObject({ failed: 'bad pattern' })
    expect(bad.hint).toMatch(/grep -F/)
    expect(failureHint({ exitCode: 126, stderr: 'bash: pipeline: total output size exceeded (>10485760 bytes)' }).reason).toBe('too much output')
    expect(failureHint({ exitCode: 124, stderr: 'Execution timeout: exceeded 10000ms limit' }).reason).toBe('took over 10 s')
    expect(failureHint({ exitCode: 127, stderr: 'bash: python3: command not found' }).reason).toBe('no such command')
    // A plain no-match is not a failure.
    expect(await run(t, "grep -ri 'zebra crossing' .")).not.toHaveProperty('failed')
  })
})

describe('canvas_bash is not a real shell', () => {
  it('sees no host file, secret, network or Python', async () => {
    const t = await vault()
    const before = process.env.A6_OPENROUTER_API_KEY
    process.env.A6_OPENROUTER_API_KEY = 'sk-should-not-leak'
    try {
      const env = await run(t, 'env; printenv')
      expect(env.stdout).not.toContain('sk-should-not-leak')
      expect(env.stdout).not.toContain(t.vault)
      expect((await run(t, `cat /etc/passwd; ls ${t.vault}; cat ${join(t.vault, 'home.json')}`)).stdout).toBe('')
      expect((await run(t, 'ls /')).stdout).not.toMatch(/Users|home\b|etc/)
      expect((await run(t, 'curl https://example.com')).exitCode).not.toBe(0)
      expect((await run(t, 'python3 -c "print(1)"')).exitCode).not.toBe(0)
    } finally {
      if (before === undefined) delete process.env.A6_OPENROUTER_API_KEY
      else process.env.A6_OPENROUTER_API_KEY = before
    }
  })

  it('runs JavaScript in a sandbox that sees the same folder and nothing else', async () => {
    const t = await vault()
    const before = process.env.A6_OPENROUTER_API_KEY
    process.env.A6_OPENROUTER_API_KEY = 'sk-should-not-leak'
    const js = (code) => run(t, `cat > s.js <<'EOF'\n${code}\nEOF\njs-exec s.js`)
    try {
      expect((await js("const fs = require('fs'); console.log(fs.readFileSync('project-kiln-notes.md', 'utf8').includes('Cone 6'))")).stdout).toBe('true\n')
      expect((await js("console.log(JSON.stringify(process.env))")).stdout).not.toContain('sk-should-not-leak')
      expect((await js("require('fs').readFileSync('/etc/passwd', 'utf8')")).exitCode).not.toBe(0)
      expect((await js(`require('fs').readFileSync('${join(t.vault, 'home.json')}', 'utf8')`)).exitCode).not.toBe(0)
      expect((await js("fetch('https://example.com').then(() => console.log('reached'), (e) => console.log('blocked'))")).stdout).toBe('blocked\n')
      expect((await js('const a = []; while (true) a.push(new Array(1e6).fill(1))')).stderr).toMatch(/out of memory/)
      const loop = await js('while (true) {}')
      expect(loop.exitCode).not.toBe(0)
    } finally {
      if (before === undefined) delete process.env.A6_OPENROUTER_API_KEY
      else process.env.A6_OPENROUTER_API_KEY = before
    }
  }, 30_000)

  it('stops a runaway loop', async () => {
    const t = await vault()
    const started = Date.now()
    const r = await run(t, 'while true; do :; done')
    expect(r.exitCode).not.toBe(0)
    expect(Date.now() - started).toBeLessThan(15_000)
  }, 20_000)

  it('refuses an empty command', async () => {
    const t = await vault()
    expect((await run(t, '  ')).error).toMatch(/empty/)
  })

  it('runs a multi-kilobyte js-exec heredoc script and still caps oversized commands', async () => {
    const t = await vault()
    const payload = 'a'.repeat(8_000)
    const script = `cat > big.js <<'EOF'\nconst s = '${payload}'\nconsole.log(s.length)\nEOF\njs-exec big.js`
    expect(script.length).toBeGreaterThan(4_000)
    const ok = await run(t, script)
    expect(ok.error).toBeUndefined()
    expect(ok.stdout.trim()).toBe('8000')
    const tooLong = await run(t, 'x'.repeat(MAX_COMMAND_CHARS + 1))
    expect(tooLong.error).toBe(`command is longer than ${MAX_COMMAND_CHARS} characters`)
  }, 20_000)
})

describe('canvas_bash session: editing the open board', () => {
  const board = () => ({
    n1: { id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { content: 'Pro is $10 a month' } },
    n2: { id: 'n2', type: 'note', x: 300, y: 0, w: 200, h: 200, props: { content: 'Ship on Friday' } },
  })

  async function session() {
    const t = await vault()
    const state = { shapes: board() }
    const { createCanvasBashSession } = await import('../src/runtime/canvas-bash.js')
    return { t, state, s: createCanvasBashSession({ vaultRoot: t.vault, surfaceId: 'home', getStoreState: () => state, title: 'Home' }) }
  }

  it('keeps edits to the open board between commands, and drops edits anywhere else', async () => {
    const { s } = await session()
    const edit = await s.run({ command: "sed -i 's/\\$10/$12/' home.md && echo junk >> project-kiln-notes.md" })
    expect(edit.pendingEdits).toMatch(/1 shape changed in home.md, not on the board yet/)
    expect((await s.run({ command: 'grep n1 home.md' })).stdout).toContain('[n1 note] Pro is $12 a month')
    expect((await s.run({ command: 'cat project-kiln-notes.md' })).stdout).not.toContain('junk')
    const diff = await s.run({ command: 'a6-diff' })
    expect(diff.stdout).toContain('1 shape will change')
    expect(diff.stdout).toContain('- Pro is $10 a month')
    expect(diff.stdout).toContain('+ Pro is $12 a month')
  })

  it('reads the open board from the live board, not the last save', async () => {
    const { s } = await session()
    const r = await s.run({ command: 'cat home.md' })
    expect(r.openBoardFile).toBe('/canvases/home.md')
    expect(r.stdout).toContain('[n2 note] Ship on Friday')
    expect(r.stdout).toContain('(the board open now)')
  })

  it('applies every change as one batch, then has nothing pending', async () => {
    const { s } = await session()
    await s.run({ command: "sed -i 's/\\$10/$12/; s/Friday/Monday/' home.md" })
    const batches = []
    const clientBridge = { applyCanvasBatch: async (batch) => { batches.push(batch); return { success: true, updatedIds: ['n1', 'n2'] } } }
    const result = await s.apply({ clientBridge, plan: s.plan() })
    expect(batches).toHaveLength(1)
    expect(batches[0].operations).toEqual([
      { actionType: 'update', params: { id: 'n1', config: { content: 'Pro is $12 a month' } } },
      { actionType: 'update', params: { id: 'n2', config: { content: 'Ship on Monday' } } },
    ])
    expect(result).toMatchObject({ applied: 2, confirmed: true, updatedIds: ['n1', 'n2'] })
    expect(s.hasPending()).toBe(false)
  })

  it('a js-exec script can make an edit that needs logic, and it is kept like sed', async () => {
    const { s } = await session()
    const script = [
      "cat > raise.js <<'EOF'",
      "const fs = require('fs')",
      "const text = fs.readFileSync('home.md', 'utf8')",
      "fs.writeFileSync('home.md', text.replace(/\\$(\\d+)/g, (_, n) => '$' + Math.round(n * 1.1)))",
      'EOF',
      'js-exec raise.js && a6-diff',
    ].join('\n')
    const r = await s.run({ command: script })
    expect(r.stdout).toContain('+ Pro is $11 a month')
    expect(s.plan().changes).toEqual([expect.objectContaining({ id: 'n1', config: { content: 'Pro is $11 a month' } })])
  })

  it('keeps the edits pending when the board does not confirm them', async () => {
    const { s } = await session()
    await s.run({ command: "sed -i 's/Friday/Monday/' home.md" })
    const result = await s.apply({ clientBridge: { applyCanvasBatch: async () => ({ success: false, updatedIds: [], errors: ['timed out'] }) }, plan: s.plan() })
    expect(result).toMatchObject({ applied: 0, confirmed: false, failed: ['n2'], error: 'timed out' })
    expect(s.hasPending()).toBe(true)
  })
})
