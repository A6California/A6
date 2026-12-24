import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { atomicWriteFile, atomicWriteJson } from '../lib/atomic-write.js'
import { vaultPaths } from '../lib/paths.js'
import { readJsonl, writeJsonl } from './memory.js'
import { findMarkdownSkill, parseSkillMarkdown } from '../../server/agent-v2/skills/skillLoader.js'
import { extractUserSkillPhrases } from '../../server/agent-v2/skills/skillMatch.js'

/**
 * Local-first custom skills live in the vault as plain Markdown files under
 * `skills/` (`skills/<slug>.md` or `skills/<slug>/SKILL.md`).
 *
 * A6 keeps enabled/disabled toggles and future safety controls in
 * `.a6/skills.json`, separate from the Markdown content so flipping a switch
 * never rewrites a person's hand-edited or git-tracked skill file.
 */

export const SKILLS_CONFIG_FORMAT = 1
export const MAX_VAULT_SKILL_NAME_LENGTH = 64
export const MAX_VAULT_SKILL_DESCRIPTION_LENGTH = 500
export const MAX_VAULT_SKILL_BODY_LENGTH = 16000
export const MAX_EM_SAVED_SKILLS = 100

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/

export const SKILLS_CONFIG_ABOUT = 'Controls for Em skills (enabled/disabled state and future safety checks). '
  + 'Skill instructions live in skills/ as plain Markdown files; A6 never rewrites your .md files when you toggle a switch.'

export const SKILLS_README = `# Custom Skills for Em

Put Markdown files here (\`<name>.md\` or \`<name>/SKILL.md\`) and Em sees them on the next turn.
Files starting with \`_\` and this \`README.md\` are ignored.

## Standalone skill

\`\`\`markdown
---
name: standup-notes
description: Turn messy notes into a 3-column standup board. Triggers: "standup", "daily sync"
---

## Steps
1. Group selected notes into Yesterday, Today, and Blockers.
2. Highlight blockers in one emphasis color.
\`\`\`

## Extend a built-in skill

Use \`extends: <built-in-id>\` to append your personal preferences whenever a built-in skill loads:

\`\`\`markdown
---
name: my-meeting-notes
description: Personal preferences for meeting notes
extends: meeting-notes
---

- Always include a Risks section and name owners by first name.
\`\`\`

Invoke any skill directly in Em with \`/<name>\`, or toggle skills in Settings → Skills.
`

let configQueue = Promise.resolve()
function oneConfigWrite(work) {
  const run = configQueue.then(work, work)
  configQueue = run.catch(() => {})
  return run
}

/** Normalize a skill name or filename into a lowercase hyphenated slug. */
export function normalizeVaultSkillSlug(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, '')
    .replace(/\s+/g, '-')
}

function emptyConfig() {
  return { format: SKILLS_CONFIG_FORMAT, skills: {}, builtins: {} }
}

function cleanControlMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out = {}
  for (const [key, value] of Object.entries(raw)) {
    const slug = normalizeVaultSkillSlug(key)
    if (!slug || !value || typeof value !== 'object' || Array.isArray(value)) continue
    out[slug] = { ...value }
  }
  return out
}

/**
 * Read `.a6/skills.json`. Missing file → empty config.
 * Invalid JSON throws when `strict: true` (so writers refuse to overwrite).
 */
export async function readSkillsConfig(vaultRoot, { strict = false } = {}) {
  const file = vaultPaths(vaultRoot).skillsConfig
  if (!existsSync(file)) return { exists: false, config: emptyConfig(), error: null }
  let doc
  try {
    doc = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    const message = '.a6/skills.json is not valid JSON. Fix it or move it away; A6 will not overwrite it.'
    if (strict) {
      const err = new Error(message)
      err.code = 'SKILLS_CONFIG_UNREADABLE'
      throw err
    }
    return { exists: true, config: emptyConfig(), error: message }
  }
  return {
    exists: true,
    error: null,
    config: {
      format: Number(doc?.format) || SKILLS_CONFIG_FORMAT,
      skills: cleanControlMap(doc?.skills),
      builtins: cleanControlMap(doc?.builtins),
    },
  }
}

async function writeSkillsConfig(vaultRoot, config) {
  const file = vaultPaths(vaultRoot).skillsConfig
  const replaced = existsSync(file)
  await atomicWriteJson(file, {
    format: SKILLS_CONFIG_FORMAT,
    about: SKILLS_CONFIG_ABOUT,
    skills: config.skills || {},
    builtins: config.builtins || {},
  }, { keepBak: replaced })
}

async function userSkillDefaultEnabled(vaultRoot, slug) {
  const candidates = await collectVaultSkillCandidates(vaultPaths(vaultRoot).skillsDir)
  for (const candidate of candidates) {
    try {
      const entry = await readSingleSkillFile(candidate)
      if (entry.name === slug) return entry.frontmatterEnabled
    } catch { /* ignore unreadable candidate */ }
  }
  const rows = await readJsonl(vaultPaths(vaultRoot).skills)
  for (const raw of rows.reverse()) {
    if (normalizeVaultSkillSlug(raw?.name) === slug) return raw?.enabled !== false
  }
  return true
}

function nextControlBucket(bucketMap, key, enabled, defaultEnabled) {
  const nextBucket = { ...(bucketMap || {}) }
  const existing = nextBucket[key] && typeof nextBucket[key] === 'object' ? { ...nextBucket[key] } : {}
  if (enabled === defaultEnabled) {
    delete existing.enabled
    if (Object.keys(existing).length) nextBucket[key] = existing
    else delete nextBucket[key]
  } else {
    nextBucket[key] = { ...existing, enabled: Boolean(enabled) }
  }
  return nextBucket
}

/** Turn a user skill or built-in skill on or off in `.a6/skills.json`. */
export async function setSkillEnabled(vaultRoot, { slug, kind = 'user', enabled }) {
  const key = normalizeVaultSkillSlug(slug)
  if (!key || !SLUG_RE.test(key)) throw new Error('Invalid skill name')
  return oneConfigWrite(async () => {
    const { config } = await readSkillsConfig(vaultRoot, { strict: true })
    const bucket = kind === 'builtin' ? 'builtins' : 'skills'
    const defaultEnabled = bucket === 'builtins' ? true : await userSkillDefaultEnabled(vaultRoot, key)
    const nextBucket = nextControlBucket(config[bucket], key, Boolean(enabled), defaultEnabled)
    await writeSkillsConfig(vaultRoot, { ...config, [bucket]: nextBucket })
    return { slug: key, kind: bucket === 'builtins' ? 'builtin' : 'user', enabled: Boolean(enabled) }
  })
}

function shouldSkipDirEntry(name) {
  if (!name || name.startsWith('.') || name.startsWith('_')) return true
  return name.toLowerCase() === 'readme.md'
}

function frontmatterEnabled(meta) {
  if (typeof meta?.enabled !== 'string') return true
  return meta.enabled.trim().toLowerCase() !== 'false'
}

function validateParsedSkill({ slug, body, extendsId }) {
  if (!slug || slug.length > MAX_VAULT_SKILL_NAME_LENGTH || !SLUG_RE.test(slug)) {
    return 'Skill name must use lowercase letters, numbers, and hyphens (max 64 characters).'
  }
  if (!body) return 'Skill file has no instructions body.'
  if (extendsId) {
    if (!findMarkdownSkill(extendsId)) {
      return `Unknown built-in skill in "extends: ${extendsId}".`
    }
    return null
  }
  const builtin = findMarkdownSkill(slug)
  if (builtin) {
    return `Name "${slug}" is reserved for the built-in skill. Rename it or add "extends: ${builtin.id}" to customize it.`
  }
  return null
}

async function readSingleSkillFile({ absPath, relpath, fallbackSlug, format }) {
  const [raw, info] = await Promise.all([readFile(absPath, 'utf8'), stat(absPath)])
  const parsed = parseSkillMarkdown(raw)
  const meta = parsed.meta || {}
  const slug = normalizeVaultSkillSlug(meta.name || fallbackSlug)
  const extendsId = normalizeVaultSkillSlug(meta.extends || '') || null
  const description = String(meta.description || '').trim().slice(0, MAX_VAULT_SKILL_DESCRIPTION_LENGTH)
  const body = String(parsed.body || '').trim().slice(0, MAX_VAULT_SKILL_BODY_LENGTH)
  const error = validateParsedSkill({ slug, body, extendsId })
  return {
    id: slug || fallbackSlug,
    name: slug || fallbackSlug,
    description,
    body,
    extends: extendsId,
    // Raw ```tools JSON schemas in user files are ignored for safety.
    tools: null,
    triggers: extractUserSkillPhrases(description),
    frontmatterEnabled: frontmatterEnabled(meta),
    source: 'vault',
    format,
    relpath,
    absPath,
    status: error ? 'invalid' : 'ok',
    error,
    updatedAt: info.mtime.toISOString(),
  }
}

async function collectVaultSkillCandidates(skillsDir) {
  if (!existsSync(skillsDir)) return []
  const entries = await readdir(skillsDir, { withFileTypes: true })
  const candidates = []
  for (const ent of entries) {
    if (shouldSkipDirEntry(ent.name)) continue
    if (ent.isDirectory()) {
      const absPath = join(skillsDir, ent.name, 'SKILL.md')
      if (existsSync(absPath)) {
        candidates.push({
          absPath,
          relpath: `skills/${ent.name}/SKILL.md`,
          fallbackSlug: normalizeVaultSkillSlug(ent.name),
          format: 'folder',
        })
      }
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.md')) {
      candidates.push({
        absPath: join(skillsDir, ent.name),
        relpath: `skills/${ent.name}`,
        fallbackSlug: normalizeVaultSkillSlug(ent.name),
        format: 'file',
      })
    }
  }
  // Folder format (<slug>/SKILL.md) precedes flat file (<slug>.md) deterministically.
  candidates.sort((a, b) => a.fallbackSlug.localeCompare(b.fallbackSlug) || (a.format === 'folder' ? -1 : 1))
  return candidates
}

function resolveEnabled(controlEntry, defaultEnabled) {
  if (controlEntry && typeof controlEntry.enabled === 'boolean') return controlEntry.enabled
  return defaultEnabled
}

function toLegacySkillEntry(raw, vaultRoot, controls) {
  const slug = normalizeVaultSkillSlug(raw?.name)
  const body = String(raw?.body || raw?.instructions || '').trim().slice(0, MAX_VAULT_SKILL_BODY_LENGTH)
  if (!slug || !SLUG_RE.test(slug) || !body) return null
  const description = String(raw?.description || '').trim().slice(0, MAX_VAULT_SKILL_DESCRIPTION_LENGTH)
  const builtin = findMarkdownSkill(slug)
  return {
    id: String(raw.id || `skill-${slug}`),
    name: slug,
    description,
    body,
    extends: null,
    tools: null,
    triggers: extractUserSkillPhrases(description),
    enabled: resolveEnabled(controls[slug], raw.enabled !== false),
    source: 'legacy',
    format: 'jsonl',
    relpath: 'memory/skills.jsonl',
    absPath: vaultPaths(vaultRoot).skills,
    status: builtin ? 'invalid' : 'ok',
    error: builtin ? `Name "${slug}" collides with the built-in skill.` : null,
    updatedAt: raw.createdAt || null,
  }
}

async function readLegacyJsonlSkills(vaultRoot, seenSlugs, controls) {
  const rows = await readJsonl(vaultPaths(vaultRoot).skills)
  const out = []
  for (const raw of rows.reverse()) {
    const entry = toLegacySkillEntry(raw, vaultRoot, controls)
    if (!entry || seenSlugs.has(entry.name)) continue
    seenSlugs.add(entry.name)
    out.push(entry)
  }
  return out
}

/**
 * Full view of custom skills + `.a6/skills.json` controls for a vault.
 * Deterministic alphabetical order keeps Em's stable system prompt cacheable.
 */
export async function readVaultSkillsState(vaultRoot) {
  const paths = vaultPaths(vaultRoot)
  const { config, error: configError } = await readSkillsConfig(vaultRoot)
  const candidates = await collectVaultSkillCandidates(paths.skillsDir)
  const userSkills = []
  const seenSlugs = new Set()

  for (const candidate of candidates) {
    try {
      const entry = await readSingleSkillFile(candidate)
      if (seenSlugs.has(entry.name)) {
        userSkills.push({
          ...entry,
          id: `${entry.name} (${entry.relpath})`,
          enabled: false,
          status: 'invalid',
          error: `Duplicate skill name "${entry.name}" — shadowed by another file in skills/.`,
        })
        continue
      }
      seenSlugs.add(entry.name)
      const { frontmatterEnabled: fmOn, ...rest } = entry
      userSkills.push({
        ...rest,
        enabled: resolveEnabled(config.skills[entry.name], fmOn),
      })
    } catch (err) {
      userSkills.push({
        id: candidate.fallbackSlug || candidate.relpath,
        name: candidate.fallbackSlug || candidate.relpath,
        description: '',
        body: '',
        extends: null,
        tools: null,
        triggers: [],
        enabled: false,
        source: 'vault',
        format: candidate.format,
        relpath: candidate.relpath,
        absPath: candidate.absPath,
        status: 'invalid',
        error: `Could not read file: ${err.message}`,
        updatedAt: null,
      })
    }
  }

  const legacy = await readLegacyJsonlSkills(vaultRoot, seenSlugs, config.skills)
  userSkills.push(...legacy)
  userSkills.sort((a, b) => a.name.localeCompare(b.name) || a.relpath.localeCompare(b.relpath))

  const disabledBuiltins = Object.entries(config.builtins)
    .filter(([, entry]) => entry?.enabled === false)
    .map(([slug]) => slug)
    .sort()

  return {
    skillsDir: paths.skillsDir,
    configPath: '.a6/skills.json',
    configError,
    config,
    userSkills,
    disabledBuiltins,
  }
}

function yamlQuote(value) {
  const text = String(value || '').replace(/\r?\n/g, ' ').trim()
  if (!text) return '""'
  if (/[:#"'[\]{}&*!|>%@`]|^\s|\s$/.test(text)) {
    if (text.includes('"') && !text.includes("'")) return `'${text}'`
    return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  }
  return text
}

/** Format a skill as clean YAML-frontmatter Markdown. */
export function serializeSkillMarkdown({ name, description = '', extends: extendsId = null, body = '' }) {
  const lines = ['---', `name: ${name}`]
  if (description) lines.push(`description: ${yamlQuote(description)}`)
  if (extendsId) lines.push(`extends: ${extendsId}`)
  lines.push('---', '', String(body || '').trim(), '')
  return lines.join('\n')
}

function validateSkillNameAndExtends(name, extendsId) {
  if (!name) return 'Skill name is required'
  if (name.length > MAX_VAULT_SKILL_NAME_LENGTH || !SLUG_RE.test(name)) {
    return 'Skill name must be lowercase letters, numbers, and hyphens (max 64 characters)'
  }
  if (extendsId && !findMarkdownSkill(extendsId)) {
    return `Unknown built-in skill "${extendsId}" to extend.`
  }
  const builtin = findMarkdownSkill(name)
  if (builtin) {
    return `That name is reserved for the built-in "${builtin.id}" skill. Choose a different name (or use extends: ${builtin.id}).`
  }
  return null
}

function validateWriteInput(input = {}) {
  const name = normalizeVaultSkillSlug(input.name)
  const description = String(input.description || '').trim()
  const body = String(input.body ?? input.instructions ?? '').trim()
  const extendsId = normalizeVaultSkillSlug(input.extends || '') || null

  const nameErr = validateSkillNameAndExtends(name, extendsId)
  if (nameErr) return { error: nameErr }
  if (!description) return { error: 'When to use (description) is required' }
  if (description.length > MAX_VAULT_SKILL_DESCRIPTION_LENGTH) {
    return { error: `Description is too long (max ${MAX_VAULT_SKILL_DESCRIPTION_LENGTH} characters)` }
  }
  if (!body) return { error: 'Instructions are required' }
  if (body.length > MAX_VAULT_SKILL_BODY_LENGTH) {
    return { error: `Instructions are too long (max ${MAX_VAULT_SKILL_BODY_LENGTH} characters)` }
  }
  return { name, description, body, extendsId }
}

function resolveWriteLocation(vaultRoot, name, existing) {
  if (existing?.source === 'vault' && existing.absPath && existing.relpath) {
    return { targetAbs: existing.absPath, relpath: existing.relpath }
  }
  return {
    targetAbs: join(vaultPaths(vaultRoot).skillsDir, `${name}.md`),
    relpath: `skills/${name}.md`,
  }
}

/**
 * Create or update a Markdown skill in `<vault>/skills/`.
 * Existing folder skills (`skills/<slug>/SKILL.md`) are updated in place.
 */
export async function writeVaultSkill(vaultRoot, input = {}, { overwrite = false } = {}) {
  const checked = validateWriteInput(input)
  if (checked.error) return { error: checked.error }
  const { name, description, body, extendsId } = checked

  const state = await readVaultSkillsState(vaultRoot)
  const existing = state.userSkills.find((s) => s.name === name && s.status !== 'invalid')
  if (existing && !overwrite) return { error: 'A skill with this name already exists' }
  if (!existing && state.userSkills.filter((s) => s.status === 'ok').length >= MAX_EM_SAVED_SKILLS) {
    return { error: `Maximum ${MAX_EM_SAVED_SKILLS} skills allowed. Delete one to add another.` }
  }

  await mkdir(vaultPaths(vaultRoot).skillsDir, { recursive: true })
  const { targetAbs, relpath } = resolveWriteLocation(vaultRoot, name, existing)
  await atomicWriteFile(targetAbs, serializeSkillMarkdown({ name, description, extends: extendsId, body }))
  if (existing?.source === 'legacy') await removeLegacySkillRow(vaultRoot, name)

  return {
    created: !existing,
    relpath,
    absPath: targetAbs,
    skill: {
      id: name,
      name,
      description,
      body,
      extends: extendsId,
      tools: null,
      enabled: existing ? existing.enabled : true,
      source: 'vault',
      relpath,
    },
  }
}

async function removeLegacySkillRow(vaultRoot, slug) {
  const file = vaultPaths(vaultRoot).skills
  if (!existsSync(file)) return false
  const rows = await readJsonl(file)
  const next = rows.filter((row) => normalizeVaultSkillSlug(row?.name) !== slug && row?.id !== slug)
  if (next.length === rows.length) return false
  await writeJsonl(file, next)
  return true
}

/** Delete a custom skill from `<vault>/skills/`, legacy JSONL, and `.a6/skills.json`. */
export async function deleteVaultSkill(vaultRoot, slugOrId) {
  const key = normalizeVaultSkillSlug(slugOrId)
  if (!key) return { removed: 0 }
  const state = await readVaultSkillsState(vaultRoot)
  const matches = state.userSkills.filter((s) => s.name === key || s.id === slugOrId)
  let removed = 0

  for (const item of matches) {
    if (item.source === 'vault' && item.absPath && existsSync(item.absPath)) {
      await rm(item.absPath, { force: true })
      removed += 1
      if (item.format === 'folder') {
        const dir = resolve(item.absPath, '..')
        const remaining = await readdir(dir).catch(() => ['keep'])
        if (remaining.length === 0) await rm(dir, { recursive: true, force: true })
      }
    }
  }

  if (await removeLegacySkillRow(vaultRoot, key)) removed += 1
  await removeSkillConfigEntry(vaultRoot, key)
  return { removed }
}

async function removeSkillConfigEntry(vaultRoot, slug) {
  const { exists, error } = await readSkillsConfig(vaultRoot)
  if (!exists || error) return
  await oneConfigWrite(async () => {
    const { config } = await readSkillsConfig(vaultRoot, { strict: true })
    if (!config.skills[slug]) return
    const nextSkills = { ...config.skills }
    delete nextSkills[slug]
    await writeSkillsConfig(vaultRoot, { ...config, skills: nextSkills })
  }).catch(() => {})
}

/** Create (or find an existing) `extends: <builtinId>` starter file for a built-in skill. */
export async function createBuiltinExtension(vaultRoot, builtinId) {
  const id = normalizeVaultSkillSlug(builtinId)
  const builtin = findMarkdownSkill(id)
  if (!builtin) return { error: `Unknown built-in skill "${builtinId}".` }

  const state = await readVaultSkillsState(vaultRoot)
  const existing = state.userSkills.find((s) => s.extends === builtin.id && s.source === 'vault')
  if (existing) {
    return { created: false, skill: existing, relpath: existing.relpath, absPath: existing.absPath }
  }

  let candidate = `my-${builtin.id}`
  const taken = new Set(state.userSkills.map((s) => s.name))
  let suffix = 2
  while (taken.has(candidate) || findMarkdownSkill(candidate)) {
    candidate = `my-${builtin.id}-${suffix}`
    suffix += 1
  }

  return writeVaultSkill(vaultRoot, {
    name: candidate,
    description: `Personal preferences for ${builtin.name}`,
    extends: builtin.id,
    body: [
      `## Personal preferences for ${builtin.name}`,
      '',
      '- Add your preferred structure, tone, or rules here.',
      `- Em loads these automatically whenever the \`${builtin.id}\` skill runs.`,
    ].join('\n'),
  })
}

/**
 * Strictly resolve a vault skill's absolute file path inside `<vault>/skills/`.
 * Used by Electron IPC so the renderer never supplies arbitrary filesystem paths.
 */
export async function resolveVaultSkillPath(vaultRoot, slugOrRelpath) {
  const skillsDir = resolve(vaultPaths(vaultRoot).skillsDir)
  const state = await readVaultSkillsState(vaultRoot)
  const needle = normalizeVaultSkillSlug(slugOrRelpath)
  const match = state.userSkills.find((s) => (
    s.source === 'vault' && (s.name === needle || s.id === slugOrRelpath || s.relpath === slugOrRelpath)
  ))
  if (!match?.absPath) return null
  const abs = resolve(match.absPath)
  if (!abs.startsWith(`${skillsDir}${sep}`)) return null
  if (!existsSync(abs)) return null
  return abs
}
