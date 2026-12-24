#!/usr/bin/env node
/**
 * Our LLM calls go through OpenRouter, and our own provider keys never live
 * in env, Vercel, CI, or dev.
 *
 * Fails on:
 * - a direct provider API host or SDK (Gemini, Vertex, OpenAI, Anthropic,
 *   GLM, ...) or the `openai` SDK with no OpenRouter base URL in the file,
 *   outside BYOK paths and test files;
 * - an env read of one of our provider keys (GEMINI_API_KEY, OPENAI_*,
 *   ANTHROPIC_*, GLM_API_KEY, ...), anywhere, BYOK paths included;
 * - a test key (A6_TEST_<PROVIDER>_API_KEY) read outside tests and CI/dev
 *   config, or any VITE_A6_TEST_* name.
 *
 * BYOK (bring your own key): code under BYOK_PATHS may talk to a provider
 * with a key the user supplied in the request or in Settings. It may not
 * read a provider key from env.
 *
 * Exceptions: add the path to ALLOWLIST with a reason, or put
 * `llm-provider-check: allow <reason>` on the line.
 *
 * Usage: node scripts/check-llm-providers.mjs
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(SELF), '..')

/** Repo-relative path → why direct provider references are allowed there. */
export const ALLOWLIST = {}

/**
 * Repo-relative path or folder prefix (ending in /) → the user-key flow it
 * holds. Provider hosts and SDKs are allowed there; env reads of provider
 * keys are not. Any path segment named `byok` counts too.
 */
export const BYOK_PATHS = {
  'src/runtime/keys.js': 'User model keys saved in Settings (OS app-data secrets.toml).',
  'src/runtime/openaiCompatible.js': 'Picks the provider target from the user’s key or local base URL.',
  'src/runtime/muse-keys-http.js': 'Settings API that saves and tests the user’s keys.',
  'src/pages/settingsKeys.js': 'Settings key form state.',
  'src/pages/SettingsPage.jsx': 'Settings key fields.',
}

export const PROVIDER_HOSTS = [
  'generativelanguage.googleapis.com',
  'aiplatform.googleapis.com',
  'api.openai.com',
  'api.anthropic.com',
  'open.bigmodel.cn',
  'api.x.ai',
  'api.mistral.ai',
  'api.groq.com',
  'api.deepseek.com',
]

export const PROVIDER_SDKS = [
  '@google/generative-ai',
  '@google/genai',
  '@google-cloud/vertexai',
  '@anthropic-ai/sdk',
  '@ai-sdk/google',
  '@ai-sdk/google-vertex',
  '@ai-sdk/openai',
  '@ai-sdk/anthropic',
  '@langchain/google-genai',
  '@langchain/google-vertexai',
  '@langchain/openai',
  '@langchain/anthropic',
]

const PROVIDER_KEY_NAME =
  '(?:VITE_)?(?:A6_)?(?:GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY|OPENAI_[A-Z0-9_]+|ANTHROPIC_[A-Z0-9_]+|GLM_API_KEY|ZHIPU_API_KEY|XAI_API_KEY|MISTRAL_API_KEY|GROQ_API_KEY|DEEPSEEK_API_KEY)'
const PROVIDER_KEY_RE = new RegExp(`^${PROVIDER_KEY_NAME}$`)
const PROVIDER_KEY_TOKEN_RE = new RegExp(`\\b${PROVIDER_KEY_NAME}\\b`, 'g')
/** Dedicated, low-limit keys for BYOK tests. CI/dev Secrets only, never Production. */
export const TEST_KEY_RE = /^A6_TEST_[A-Z0-9]+_API_KEY$/
const TEST_KEY_TOKEN_RE = /\bA6_TEST_[A-Z0-9]+_API_KEY\b/g
const PUBLIC_TEST_KEY_RE = /\bVITE_A6_TEST_[A-Z0-9_]+\b/g

const NAME = '([A-Z][A-Z0-9_]*)'
const ENV_READ_RES = [
  new RegExp(String.raw`\benv\.${NAME}\b`, 'g'),
  new RegExp(String.raw`\benv(?:iron)?\s*\[\s*['"\x60]${NAME}['"\x60]\s*\]`, 'g'),
  new RegExp(String.raw`(?:\benviron\.get|\bgetenv|\b\w*[Ee]nv\w*)\(\s*['"]${NAME}['"]`, 'g'),
]
const ENV_DESTRUCTURE_RE = /\{([^}]*)\}\s*=\s*(?:process\.env|import\.meta\.env|\benv)\b/g
const ENV_ARRAY_RE = /\benv:\s*\[([^\]]*)\]/g

const OPENAI_SDK_RE = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]openai(?:\/[^'"]*)?['"]/
const ALLOW_MARKER = 'llm-provider-check: allow'

const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.py'])
const CONFIG_EXT = new Set(['.sh', '.yml', '.yaml', '.toml'])
const NAMED_FILES = new Set(['package.json', '.env.example'])
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.output', '.vercel', 'coverage', 'docs'])

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const SDK_RE = new RegExp(`['"\`](${PROVIDER_SDKS.map(escapeRe).join('|')})(?:/[^'"\`]*)?['"\`]`, 'g')
const HOST_RE = new RegExp(PROVIDER_HOSTS.map(escapeRe).join('|'), 'g')

/** Env names a line of code reads. */
export function envReadsInLine(line) {
  const names = []
  for (const re of ENV_READ_RES) for (const m of line.matchAll(re)) names.push(m[1])
  for (const re of [ENV_DESTRUCTURE_RE, ENV_ARRAY_RE]) {
    for (const m of line.matchAll(re)) {
      for (const n of m[1].matchAll(/\b([A-Z][A-Z0-9_]*)\b/g)) names.push(n[1])
    }
  }
  return [...new Set(names)]
}

/**
 * @param {string} line
 * @param {{ byok?: boolean, test?: boolean, config?: boolean }} [where]
 *   byok: under BYOK_PATHS. test: a test file. config: .env.example, CI YAML, shell, TOML, package.json.
 * @returns {Array<{ kind: 'endpoint' | 'sdk' | 'env' | 'test-key', token: string }>}
 */
export function findLineViolations(line, where = {}) {
  if (line.includes(ALLOW_MARKER)) return []
  const hits = []
  if (!where.byok && !where.test) {
    for (const [token] of line.matchAll(HOST_RE)) hits.push({ kind: 'endpoint', token })
    for (const m of line.matchAll(SDK_RE)) hits.push({ kind: 'sdk', token: m[1] })
  }
  for (const [token] of line.matchAll(PUBLIC_TEST_KEY_RE)) hits.push({ kind: 'test-key', token })
  if (where.config) {
    for (const [token] of line.matchAll(PROVIDER_KEY_TOKEN_RE)) hits.push({ kind: 'env', token })
    return hits
  }
  for (const name of envReadsInLine(line)) {
    if (PROVIDER_KEY_RE.test(name)) hits.push({ kind: 'env', token: name })
    else if (TEST_KEY_RE.test(name) && !where.test) hits.push({ kind: 'test-key', token: name })
  }
  if (!where.test) {
    for (const [token] of line.matchAll(TEST_KEY_TOKEN_RE)) {
      if (!hits.some((h) => h.token === token)) hits.push({ kind: 'test-key', token })
    }
  }
  return hits
}

/**
 * @param {string} content
 * @param {{ byok?: boolean, test?: boolean, config?: boolean }} [where]
 * @returns {Array<{ line: number, kind: string, token: string, text: string }>}
 */
export function findFileViolations(content, where = {}) {
  const out = []
  const lines = content.split('\n')
  lines.forEach((text, idx) => {
    for (const hit of findLineViolations(text, where)) {
      out.push({ line: idx + 1, ...hit, text: text.trim() })
    }
  })
  if (!where.byok && !where.test && !content.includes('openrouter.ai')) {
    lines.forEach((text, idx) => {
      if (OPENAI_SDK_RE.test(text) && !text.includes(ALLOW_MARKER)) {
        out.push({ line: idx + 1, kind: 'sdk', token: 'openai (no OpenRouter baseURL in file)', text: text.trim() })
      }
    })
  }
  return out
}

export function isByokPath(rel, byokPaths = BYOK_PATHS) {
  const posix = rel.split(path.sep).join('/')
  if (posix.split('/').some((p) => p === 'byok')) return true
  return Object.keys(byokPaths).some((p) => (p.endsWith('/') ? posix.startsWith(p) : posix === p || posix.startsWith(`${p}/`) || posix.startsWith(`${p}.`)))
}

export function isTestPath(rel) {
  const parts = rel.split(/[\\/]/)
  if (parts.slice(0, -1).some((p) => p === 'test' || p === 'tests' || p === '__tests__')) return true
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(parts.at(-1))
}

function classify(rel) {
  const base = path.basename(rel)
  const ext = path.extname(base)
  if (NAMED_FILES.has(base) || CONFIG_EXT.has(ext)) return { config: true }
  if (CODE_EXT.has(ext)) return {}
  return null
}

function walk(root, dir = root, files = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) {
      if (!SKIP_DIRS.has(ent.name)) walk(root, full, files)
    } else {
      files.push(path.relative(root, full))
    }
  }
  return files
}

/** Tracked + untracked-but-not-ignored files; plain walk outside a git checkout. */
export function listFiles(root) {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return out.split('\0').filter(Boolean)
  } catch {
    return walk(root)
  }
}

/**
 * @returns {{ ok: boolean, violations: Array<{ file: string, line: number, kind: string, token: string, text: string }> }}
 */
export function runCheck({ root = ROOT, allowlist = ALLOWLIST, byokPaths = BYOK_PATHS } = {}) {
  const violations = []
  const selfRel = path.relative(root, SELF)
  for (const rel of listFiles(root)) {
    const parts = rel.split(/[\\/]/)
    if (parts.some((p) => SKIP_DIRS.has(p))) continue
    if (rel === selfRel || Object.hasOwn(allowlist, rel)) continue
    const kind = classify(rel)
    if (!kind) continue
    const abs = path.join(root, rel)
    if (!fs.existsSync(abs)) continue
    const where = { ...kind, byok: isByokPath(rel, byokPaths), test: isTestPath(rel) }
    for (const v of findFileViolations(fs.readFileSync(abs, 'utf8'), where)) {
      violations.push({ file: rel, ...v })
    }
  }
  return { ok: violations.length === 0, violations }
}

function main() {
  const { ok, violations } = runCheck()
  if (ok) {
    console.log('llm provider check ok: our LLM calls go through OpenRouter; no provider keys of ours in env.')
    return
  }
  console.error('llm provider check failed: our LLM calls go through OpenRouter (OPENROUTER_API_KEY).\n')
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}  [${v.kind}: ${v.token}]`)
    console.error(`    ${v.text.slice(0, 160)}\n`)
  }
  console.error(
    [
      'Fix one of these ways:',
      '- Our own call: use the OpenRouter client.',
      '- A user-key (BYOK) flow: put it under BYOK_PATHS and take the key from the request or Settings, not env.',
      '- A BYOK test: read A6_TEST_<PROVIDER>_API_KEY, only in a test file.',
      '- A real exception: add an ALLOWLIST entry with a reason in scripts/check-llm-providers.mjs.',
    ].join('\n'),
  )
  process.exit(1)
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  main()
}
