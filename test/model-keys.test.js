import { readFile, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { appDataPaths } from '../src/lib/paths.js'
import { loadModelKeys, saveModelKeys } from '../src/runtime/keys.js'
import { rmTempRoot, tempCtx } from './helpers.js'

describe('model keys in app-data', () => {
  const clean = []
  afterEach(async () => {
    while (clean.length) await clean.pop()()
  })

  it('drops a Gemini key saved by older builds on the next save', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const secrets = appDataPaths(t.vault, t.env, t.ctx.platform).secrets
    expect(await readFile(secrets, 'utf8')).not.toMatch(/gemini/)

    await writeFile(secrets, 'openrouter_api_key = ""\ngemini_api_key = "AIza-old-not-real"\nbase_url = ""\n')
    const loaded = await loadModelKeys(t.vault, t.ctx)
    expect(loaded).not.toHaveProperty('gemini')

    await saveModelKeys(t.vault, { openrouter: 'sk-or-test-not-real' }, t.ctx)
    const after = await readFile(secrets, 'utf8')
    expect(after).not.toMatch(/gemini/)
    expect(after).toMatch(/openrouter_api_key/)
  })
})
