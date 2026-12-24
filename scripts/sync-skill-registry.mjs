#!/usr/bin/env node
/**
 * Sync server/agent-v2/skills/_registry.js from the canonical SKILL.md files.
 *
 * Usage:
 *   npm run skills:sync    # regenerate _registry.js from SKILL.md files on disk
 *   npm run check:skills   # verify _registry.js matches disk without modifying it
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_SKILLS_ROOT = path.join(ROOT, 'server/agent-v2/skills')
export const DEFAULT_REGISTRY_PATH = path.join(DEFAULT_SKILLS_ROOT, '_registry.js')

/** Read every <id>/SKILL.md under skillsRoot, sorted alphabetically by id. */
export function collectSkills(skillsRoot = DEFAULT_SKILLS_ROOT) {
  return fs.readdirSync(skillsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({
      id: entry.name,
      filePath: path.join(skillsRoot, entry.name, 'SKILL.md'),
    }))
    .filter(({ filePath }) => fs.existsSync(filePath))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, filePath }) => ({
      id,
      b64: fs.readFileSync(filePath).toString('base64'),
    }))
}

/** Render server/agent-v2/skills/_registry.js from sorted { id, b64 } entries. */
export function renderRegistry(entries) {
  const lines = entries.map(({ id, b64 }) => `  '${id}': '${b64}',`)
  return [
    '/**',
    ' * Inlined SKILL.md registry — generated from SKILL.md files so bundled',
    ' * runtimes without static .md access still load every built-in skill.',
    ' *',
    ' * When adding or updating a skill:',
    ' *   1. Edit server/agent-v2/skills/<id>/SKILL.md as the canonical source',
    ' *   2. Run: npm run skills:sync',
    ' */',
    '',
    'const REGISTRY_B64 = {',
    ...lines,
    '}',
    '',
    '/**',
    ' * Decode registry entry to raw SKILL.md text.',
    ' */',
    'function decode(b64) {',
    "  return Buffer.from(b64, 'base64').toString('utf8')",
    '}',
    '',
    '/**',
    ' * Returns all inlined skills as { id, raw } objects, sorted by id.',
    ' * Used by skillLoader as a fallback when the filesystem is unavailable (Vercel prod).',
    ' */',
    'export function getInlinedSkills() {',
    '  return Object.entries(REGISTRY_B64)',
    '    .sort(([a], [b]) => a.localeCompare(b))',
    '    .map(([id, b64]) => ({ id, raw: decode(b64) }))',
    '}',
    '',
  ].join('\n')
}

/** Sync or verify _registry.js against SKILL.md files on disk. */
export function syncSkillRegistry({
  skillsRoot = DEFAULT_SKILLS_ROOT,
  registryPath = DEFAULT_REGISTRY_PATH,
  check = false,
} = {}) {
  const entries = collectSkills(skillsRoot)
  const expected = renderRegistry(entries)
  const current = fs.existsSync(registryPath) ? fs.readFileSync(registryPath, 'utf8') : ''
  const inSync = current === expected
  if (!check && !inSync) {
    fs.writeFileSync(registryPath, expected)
  }
  return { inSync, count: entries.length, updated: !check && !inSync }
}

function isMainModule() {
  return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
}

if (isMainModule()) {
  const check = process.argv.includes('--check')
  const result = syncSkillRegistry({ check })
  if (check && !result.inSync) {
    console.error('skills check failed: server/agent-v2/skills/_registry.js is out of sync with SKILL.md files.')
    console.error('Run: npm run skills:sync')
    process.exit(1)
  }
  const verb = check ? 'ok' : (result.updated ? 'updated' : 'already in sync')
  console.log(`skills registry ${verb}: ${result.count} skills.`)
}
