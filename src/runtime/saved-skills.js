import { findMarkdownSkill } from '../../server/agent-v2/skills/skillLoader.js'
import {
  MAX_EM_SAVED_SKILLS,
  MAX_VAULT_SKILL_BODY_LENGTH,
  MAX_VAULT_SKILL_DESCRIPTION_LENGTH,
  MAX_VAULT_SKILL_NAME_LENGTH,
  normalizeVaultSkillSlug,
  readVaultSkillsState,
} from '../vault/skills.js'

/**
 * Skills the person saved live in the vault under `skills/` (`<slug>.md` or
 * `<slug>/SKILL.md`), with legacy fallback to `memory/skills.jsonl` and
 * enabled/disabled controls in `.a6/skills.json`.
 *
 * Every Em turn reads this from disk so edits in an external editor or
 * Settings → Skills take effect on the very next turn.
 */

export const MAX_USER_SKILLS = MAX_EM_SAVED_SKILLS
export const MAX_SKILL_NAME_LENGTH = MAX_VAULT_SKILL_NAME_LENGTH
export const MAX_SKILL_DESCRIPTION_LENGTH = MAX_VAULT_SKILL_DESCRIPTION_LENGTH
export const MAX_SKILL_BODY_LENGTH = MAX_VAULT_SKILL_BODY_LENGTH

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/

/** Same key as save_custom_skill: trim, lowercase, spaces → hyphens. */
export function skillSlug(name) {
  return normalizeVaultSkillSlug(name)
}

function skillBodyOf(raw) {
  if (typeof raw.body === 'string' && raw.body.trim()) return raw.body
  if (typeof raw.instructions === 'string') return raw.instructions
  return ''
}

/**
 * One saved record → loader shape, or null when it cannot be a skill
 * (no usable name or no body). Oversized text is capped, not dropped, so a
 * hand-edited file still loads.
 */
export function normalizeSavedSkill(raw) {
  if (!raw || typeof raw !== 'object') return null
  const name = skillSlug(raw.name)
  if (!name || name.length > MAX_SKILL_NAME_LENGTH || !NAME_RE.test(name)) return null
  const body = skillBodyOf(raw).trim().slice(0, MAX_SKILL_BODY_LENGTH)
  if (!body) return null
  const extendsId = raw.extends ? skillSlug(raw.extends) : null
  return {
    id: String(raw.id || `skill-${name}`),
    name,
    description: String(raw.description || '').trim().slice(0, MAX_SKILL_DESCRIPTION_LENGTH),
    body,
    ...(extendsId ? { extends: extendsId } : {}),
    tools: null,
    enabled: raw.enabled !== false,
  }
}

/**
 * Merge skill lists; earlier lists win. Dedupe by id and by name so the vault
 * copy beats a stale copy the client sent with the request.
 */
export function mergeUserSkills(...lists) {
  const out = []
  const ids = new Set()
  const names = new Set()
  for (const list of lists) {
    for (const raw of Array.isArray(list) ? list : []) {
      const skill = normalizeSavedSkill(raw)
      if (!skill || ids.has(skill.id) || names.has(skill.name)) continue
      ids.add(skill.id)
      names.add(skill.name)
      out.push(skill)
    }
  }
  return out
}

/** Valid saved skills from the vault (`skills/` + legacy `memory/skills.jsonl`). */
export async function readSavedSkills(vaultRoot) {
  const state = await readVaultSkillsState(vaultRoot)
  const valid = state.userSkills.filter((skill) => skill.status === 'ok')
  return mergeUserSkills(valid)
}

/** Built-in skill ids turned off in `.a6/skills.json`. */
export async function disabledBuiltinsForVault(vaultRoot) {
  const state = await readVaultSkillsState(vaultRoot).catch(() => ({ disabledBuiltins: [] }))
  return state.disabledBuiltins || []
}

/** Skills for one Em turn: the vault wins, request-sent skills fill in. */
export async function userSkillsForTurn(vaultRoot, requestSkills = []) {
  const saved = await readSavedSkills(vaultRoot).catch(() => [])
  return mergeUserSkills(saved, requestSkills)
}

/**
 * Validate a new skill and build the record (used by legacy POST /api/memory?kind=skills).
 * Accepts `instructions` (what save_custom_skill sends) or `body`.
 *
 * @returns {Promise<{ record: object } | { error: string }>}
 */
export async function buildSavedSkillRecord(vaultRoot, input = {}) {
  const name = skillSlug(input.name)
  const description = String(input.description || '').trim()
  const body = skillBodyOf(input).trim()
  if (!name) return { error: 'Skill name is required' }
  if (name.length > MAX_SKILL_NAME_LENGTH || !NAME_RE.test(name)) {
    return { error: 'Skill name must be lowercase letters, numbers, and hyphens (max 64 characters)' }
  }
  if (!description) return { error: 'When to use (description) is required' }
  if (description.length > MAX_SKILL_DESCRIPTION_LENGTH) {
    return { error: `Description is too long (max ${MAX_SKILL_DESCRIPTION_LENGTH} characters)` }
  }
  if (!body) return { error: 'Instructions are required' }
  if (body.length > MAX_SKILL_BODY_LENGTH) {
    return { error: `Instructions are too long (max ${MAX_SKILL_BODY_LENGTH} characters)` }
  }
  const builtin = findMarkdownSkill(name)
  if (builtin) {
    return { error: `That name is reserved for the built-in "${builtin.id}" skill. Choose a different name.` }
  }
  const existing = await readSavedSkills(vaultRoot)
  if (existing.some((skill) => skill.name === name)) {
    return { error: 'A skill with this name already exists' }
  }
  if (existing.length >= MAX_USER_SKILLS) {
    return { error: `Maximum ${MAX_USER_SKILLS} skills allowed. Delete one to add another.` }
  }
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : `skill-${name}-${Date.now()}`
  return {
    record: { id, name, description, body, tools: null, enabled: input.enabled !== false },
  }
}
