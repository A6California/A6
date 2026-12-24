import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  envReadsInLine,
  findFileViolations,
  findLineViolations,
  isByokPath,
  isTestPath,
  runCheck,
} from '../scripts/check-llm-providers.mjs'

// Built by concatenation so this file does not trip the guard it tests.
const geminiHost = 'generativelanguage.' + 'googleapis.com'
const openaiHost = 'api.' + 'openai.com'
const anthropicSdk = '@anthropic-ai/' + 'sdk'
const googleSdk = '@google/' + 'generative-ai'
const geminiKey = 'GEMINI_' + 'API_KEY'
const openaiKey = 'OPENAI_' + 'API_KEY'
const glmKey = 'GLM_' + 'API_KEY'
const testKey = 'A6_TEST_' + 'OPENAI_API_KEY'
const pe = 'process.' + 'env'

describe('check-llm-providers', () => {
  it('flags direct provider hosts', () => {
    expect(findLineViolations(`fetch('https://${geminiHost}/v1beta/models')`)).toEqual([
      { kind: 'endpoint', token: geminiHost },
    ])
    expect(findLineViolations(`const URL = 'https://${openaiHost}/v1/images/edits'`)).toEqual([
      { kind: 'endpoint', token: openaiHost },
    ])
  })

  it('flags provider SDK imports and package.json dependencies', () => {
    expect(findLineViolations(`import Anthropic from '${anthropicSdk}'`)).toEqual([
      { kind: 'sdk', token: anthropicSdk },
    ])
    expect(findLineViolations(`const { GoogleGenerativeAI } = await import("${googleSdk}")`)).toEqual([
      { kind: 'sdk', token: googleSdk },
    ])
    expect(findLineViolations(`    "${googleSdk}": "^0.24.1",`, { config: true })).toEqual([{ kind: 'sdk', token: googleSdk }])
  })

  it('flags env reads of our provider keys, including VITE_, A6_ and GLM forms', () => {
    expect(findLineViolations(`const k = ${pe}.${geminiKey}`)).toEqual([{ kind: 'env', token: geminiKey }])
    expect(findLineViolations(`const k = env.A6_${geminiKey}`)).toEqual([{ kind: 'env', token: `A6_${geminiKey}` }]) // env-check: ignore
    expect(findLineViolations(`import.meta.env.VITE_${openaiKey}`)).toEqual([{ kind: 'env', token: `VITE_${openaiKey}` }]) // env-check: ignore
    expect(findLineViolations(`const k = ${pe}.${glmKey} || ${pe}['ZHIPU_' + 'API_KEY']`)).toEqual([{ kind: 'env', token: glmKey }])
    expect(findLineViolations(`vi.stubEnv('${openaiKey}', 'x')`, { test: true })).toEqual([{ kind: 'env', token: openaiKey }])
    expect(findLineViolations(`const { ${openaiKey} } = ${pe}`)).toEqual([{ kind: 'env', token: openaiKey }])
  })

  it('flags provider key names in config files such as .env.example and CI YAML', () => {
    expect(findLineViolations(`# ${openaiKey}=   # mask edits`, { config: true })).toEqual([{ kind: 'env', token: openaiKey }])
    expect(findLineViolations(`  KEY: \${{ secrets.${geminiKey} }}`, { config: true })).toEqual([{ kind: 'env', token: geminiKey }])
  })

  it('does not treat a constant that merely starts with a provider name as an env read', () => {
    expect(findLineViolations("const OPENAI_KEY_RE = /^sk-[a-zA-Z0-9_-]{20,200}$/")).toEqual([])
    expect(envReadsInLine("if (!OPENAI_KEY_RE.test(apiKey)) return")).toEqual([])
  })

  it('allows test keys only in tests and CI/dev config, never as VITE_', () => {
    expect(findLineViolations(`const key = ${pe}.${testKey}`, { test: true })).toEqual([])
    expect(findLineViolations(`# ${testKey}=   # BYOK tests only`, { config: true })).toEqual([])
    expect(findLineViolations(`const key = ${pe}.${testKey}`)).toEqual([{ kind: 'test-key', token: testKey }])
    expect(findLineViolations(`import.meta.env.VITE_${testKey}`, { test: true })).toEqual([ // env-check: ignore
      { kind: 'test-key', token: `VITE_${testKey}` },
    ])
  })

  it('lets BYOK paths and tests name provider hosts and SDKs, but not read provider keys from env', () => {
    const byok = { byok: true }
    expect(findLineViolations(`baseUrl: 'https://${openaiHost}/v1',`, byok)).toEqual([])
    expect(findFileViolations("import OpenAI from 'openai'\nnew OpenAI({ apiKey, baseURL })\n", byok)).toEqual([])
    expect(findLineViolations(`const apiKey = ${pe}.${openaiKey}`, byok)).toEqual([{ kind: 'env', token: openaiKey }])
    expect(findLineViolations(`expect(url).toBe('https://${openaiHost}/v1/chat/completions')`, { test: true })).toEqual([])
  })

  it('ignores OpenRouter usage and lines with the allow marker', () => {
    expect(findLineViolations("fetch('https://openrouter.ai/api/v1/chat/completions')")).toEqual([])
    expect(findLineViolations("model: 'google/gemini-3-flash-preview'")).toEqual([])
    expect(findLineViolations(`fetch('https://${openaiHost}') // llm-provider-check: allow no OpenRouter route`)).toEqual([])
  })

  it('allows the openai SDK outside BYOK only when the file points it at OpenRouter', () => {
    const viaOpenRouter = "import OpenAI from 'openai'\nnew OpenAI({ baseURL: 'https://openrouter.ai/api/v1' })\n"
    expect(findFileViolations(viaOpenRouter)).toEqual([])
    const direct = "import OpenAI from 'openai'\nnew OpenAI()\n"
    expect(findFileViolations(direct)).toEqual([expect.objectContaining({ line: 1, kind: 'sdk' })])
  })

  it('recognizes BYOK paths and test paths', () => {
    const byokPaths = { 'server/llm/': 'x', 'shared/llmProviders.js': 'y', 'routes/api/account/llm-keys': 'z' }
    expect(isByokPath('server/llm/openaiCompatClient.js', byokPaths)).toBe(true)
    expect(isByokPath('shared/llmProviders.js', byokPaths)).toBe(true)
    expect(isByokPath('routes/api/account/llm-keys.js', byokPaths)).toBe(true)
    expect(isByokPath('routes/api/account/llm-keys/test.js', byokPaths)).toBe(true)
    expect(isByokPath('server/agent/byok/client.js', byokPaths)).toBe(true)
    expect(isByokPath('server/llmish.js', byokPaths)).toBe(false)
    expect(isByokPath('routes/api/transform.js', byokPaths)).toBe(false)
    expect(isTestPath('server/llm/validateKey.test.js')).toBe(true)
    expect(isTestPath('tests/playwright/settings.spec.js')).toBe(true)
    expect(isTestPath('server/llm/validateKey.js')).toBe(false)
  })

  it('fails on a direct call, skips docs, and honors BYOK paths and the allowlist', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a6-llm-providers-'))
    try {
      fs.mkdirSync(path.join(root, 'server/llm'), { recursive: true })
      fs.mkdirSync(path.join(root, 'docs'), { recursive: true })
      fs.writeFileSync(path.join(root, 'server/direct.js'), `const key = ${pe}.${geminiKey}\n`)
      fs.writeFileSync(path.join(root, 'server/ok.js'), "fetch('https://openrouter.ai/api/v1/chat/completions')\n")
      fs.writeFileSync(path.join(root, 'server/llm/client.js'), `export const base = 'https://${openaiHost}/v1'\n`)
      fs.writeFileSync(path.join(root, 'server/llm/envKey.js'), `export const k = ${pe}.${openaiKey}\n`)
      fs.writeFileSync(path.join(root, 'docs/history.js'), `// ${geminiHost}\n`)
      fs.writeFileSync(path.join(root, 'README.md'), `${geminiKey}\n`)

      const byokPaths = { 'server/llm/': 'user keys' }
      const failed = runCheck({ root, allowlist: {}, byokPaths })
      expect(failed.ok).toBe(false)
      expect(failed.violations.map((v) => [v.file, v.kind, v.token])).toEqual([
        [path.join('server', 'direct.js'), 'env', geminiKey],
        [path.join('server', 'llm', 'envKey.js'), 'env', openaiKey],
      ])

      const allowed = runCheck({
        root,
        byokPaths,
        allowlist: {
          [path.join('server', 'direct.js')]: 'test exception',
          [path.join('server', 'llm', 'envKey.js')]: 'test exception',
        },
      })
      expect(allowed.ok).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('passes on the current repo', () => {
    const { ok, violations } = runCheck()
    expect(ok, violations.map((v) => `${v.file}:${v.line} ${v.kind}:${v.token}`).join('\n')).toBe(true)
  })
})
