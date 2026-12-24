/**
 * Discover and parse Anthropic-style SKILL.md files under server/agent-v2/skills/<id>/SKILL.md
 *
 * Level 1: YAML frontmatter (name, description) — one line in every system prompt
 * Level 2: Markdown body (returned by load_skill) — instructions loaded on demand
 * Level 3: ```tools JSON block in body — tool schemas injected into LLM context when skill is loaded
 *
 * Tool schemas live in a fenced ```tools block at the top of the skill body:
 *
 *   ```tools
 *   [{ "type": "function", "function": { "name": "...", ... } }]
 *   ```
 *
 * The tools block is stripped from the instructions returned to the model.
 *
 * A skill can also borrow tools that already exist by naming them in its
 * frontmatter (`tools: execute_canvas_program` or `tools: [a, b]`). On a
 * profile with skill tools (src/runtime/em-profiles.js), loading the skill
 * offers those tools for the rest of the turn, alongside its ```tools block.
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { getInlinedSkills } from './_registry.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** Root folder containing one subfolder per markdown skill */
export const MARKDOWN_SKILLS_ROOT = __dirname

let _cache = null

/**
 * Split SKILL.md into frontmatter, body, and optional Level 3 tool schemas.
 * Extracts and strips any ```tools JSON block from the body.
 *
 * @returns {{ meta: object, body: string, tools: object[]|null }}
 */
export function parseSkillMarkdown(raw) {
  const trimmed = raw.replace(/^\uFEFF/, '')
  if (!trimmed.startsWith('---')) {
    return { meta: {}, body: trimmed.trimEnd(), tools: null, toolNames: [] }
  }
  const end = trimmed.indexOf('\n---', 3)
  if (end === -1) {
    return { meta: {}, body: trimmed.trimEnd(), tools: null, toolNames: [] }
  }
  const fmBlock = trimmed.slice(3, end).trim()
  let body = trimmed.slice(end + 4).replace(/^\r?\n/, '').trimEnd()

  // Extract Level 3 ```tools block (stripped from instructions returned to model)
  let tools = null
  const toolsBlockRe = /^```tools\s*\n([\s\S]*?)\n```[ \t]*$/m
  const toolsMatch = body.match(toolsBlockRe)
  if (toolsMatch) {
    try {
      tools = JSON.parse(toolsMatch[1])
      if (!Array.isArray(tools)) tools = [tools]
    } catch (e) {
      console.warn('[skillLoader] Failed to parse ```tools block:', e.message)
      tools = null
    }
    body = body.replace(toolsMatch[0], '').replace(/^\n+/, '').trimEnd()
  }

  const meta = parseYamlFrontmatter(fmBlock)
  return { meta, body, tools, toolNames: parseToolNames(meta.tools) }
}

/** `tools:` frontmatter → tool names. Accepts `a, b`, `[a, b]` and quoted names. */
export function parseToolNames(value) {
  if (typeof value !== 'string') return []
  const names = value.replace(/^\[|\]$/g, '').split(/[,\s]+/)
    .map((name) => name.trim().replace(/^['"]|['"]$/g, ''))
    .filter((name) => /^[a-zA-Z0-9_-]+$/.test(name))
  return [...new Set(names)]
}

/**
 * Minimal YAML subset: key: value and key: > folded blocks (Anthropic-style).
 */
export function parseYamlFrontmatter(block) {
  const lines = block.split(/\r?\n/)
  const out = {}
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const m = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/)
    if (!m) {
      i++
      continue
    }
    const key = m[1]
    let rest = m[2]
    if (rest === '>' || rest === '|') {
      const parts = []
      i++
      while (i < lines.length) {
        const L = lines[i]
        if (/^[a-zA-Z0-9_-]+:\s/.test(L)) break
        parts.push(L.replace(/^\s+/, ''))
        i++
      }
      out[key] = parts.join('\n').trim()
      continue
    }
    if (rest.startsWith('"') && rest.endsWith('"')) {
      out[key] = rest.slice(1, -1).replace(/\\(["\\])/g, '$1')
    } else if (rest.startsWith("'") && rest.endsWith("'")) {
      out[key] = rest.slice(1, -1).replace(/''/g, "'")
    } else {
      out[key] = rest.trim()
    }
    i++
  }
  return out
}

/**
 * @returns {{ id: string, name: string, description: string, body: string, tools: object[]|null, toolNames: string[], filePath: string|null }[]}
 */
export function discoverMarkdownSkills(rootDir = MARKDOWN_SKILLS_ROOT) {
  // The shipped skills do not change while A6 runs, and the matcher asks for
  // them on every turn: read the default root once. Any other root (tests)
  // is read fresh. clearMarkdownSkillsCache() forces the next read.
  if (rootDir !== MARKDOWN_SKILLS_ROOT) return readMarkdownSkills(rootDir)
  if (!_cache) _cache = readMarkdownSkills(rootDir)
  return _cache
}

function readMarkdownSkills(rootDir) {
  const out = []
  try {
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      if (ent.name.startsWith('.') || ent.name.startsWith('_')) continue
      const skillPath = path.join(rootDir, ent.name, 'SKILL.md')
      if (!fs.existsSync(skillPath)) continue
      const raw = fs.readFileSync(skillPath, 'utf8')
      const { meta, body, tools, toolNames } = parseSkillMarkdown(raw)
      const id = ent.name
      const name = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : id
      const description = typeof meta.description === 'string' ? meta.description.trim() : ''
      out.push({ id, name, description, body, tools, toolNames, filePath: skillPath })
    }
  } catch {
    // fs unavailable (e.g. Vercel serverless) — fall through to inlined registry
  }

  if (out.length > 0) {
    out.sort((a, b) => a.id.localeCompare(b.id))
    return out
  }

  // Fallback: inlined registry bundled at build time
  return getInlinedSkills().map(({ id, raw }) => {
    const { meta, body, tools, toolNames } = parseSkillMarkdown(raw)
    const name = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : id
    const description = typeof meta.description === 'string' ? meta.description.trim() : ''
    return { id, name, description, body, tools, toolNames, filePath: null }
  })
}

export function getMarkdownSkillsCached() {
  return discoverMarkdownSkills()
}

/** Invalidate cache (e.g. tests) */
export function clearMarkdownSkillsCache() {
  _cache = null
}

/**
 * Resolve by folder id or frontmatter name (hyphenated).
 */
export function findMarkdownSkill(skillId, rootDir = MARKDOWN_SKILLS_ROOT) {
  const skills = discoverMarkdownSkills(rootDir)
  const needle = String(skillId || '').trim().toLowerCase()
  if (!needle) return null
  return (
    skills.find(s => s.id.toLowerCase() === needle) ||
    skills.find(s => s.name.toLowerCase() === needle) ||
    null
  )
}
