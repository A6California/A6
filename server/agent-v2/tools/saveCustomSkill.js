/**
 * save_custom_skill — Persist a user-authored Em skill (localStorage + cloud sync).
 *
 * Matches v1 /api/muse behavior: validates against the client's skill list, then
 * sends action_request so the browser runs customSkillsService.addCustomSkill.
 */

import { findMarkdownSkill } from '../skills/skillLoader.js'

/** Keep in sync with src/services/customSkillsService.js MAX_CUSTOM_SKILLS */
const MAX_CUSTOM_SKILLS = 20

/**
 * Same name key as `normalizeInput` in customSkillsService.js (trim, lowercase, spaces → hyphens).
 * Used so server-side duplicate checks match persisted skill ids.
 */
function normalizeSkillSlug(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
}

export const schema = {
  type: 'function',
  function: {
    name: 'save_custom_skill',
    description: `Create, update, or extend a custom skill for the user. Use when they ask to "make a skill", "create a skill", "update my skill", "save this as a skill", or want to codify a recurring procedure. You author name, description (when to use), and markdown instructions, then call this tool.

Authoring:
- name: lowercase-with-hyphens, short (e.g. launch-strategy, standup-notes). Do NOT reuse a built-in skill id (e.g. meeting-notes, staging-tray) — those names are reserved.
- description: third person — WHAT it does and WHEN to use it; include trigger phrases
- instructions: markdown with ## sections; concise but complete`,
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Skill id: lowercase, hyphens, max 64 chars. Must not match a built-in skill id (e.g. meeting-notes).',
        },
        description: {
          type: 'string',
          description: 'When to use — third person, specific triggers (max ~500 chars)',
        },
        instructions: {
          type: 'string',
          description: 'Markdown instructions the agent follows when this skill is active',
        },
        extends: {
          type: 'string',
          description: 'Optional built-in skill id to extend with personal preferences (e.g. meeting-notes). Leave empty for a standalone skill.',
        },
        update: {
          type: 'boolean',
          description: 'Set true when revising an existing custom skill of the same name.',
        },
      },
      required: ['name', 'description', 'instructions'],
    },
  },
}

function parseSaveArgs(args) {
  return {
    nameRaw: String(args.name || '').trim(),
    description: String(args.description || '').trim(),
    instructions: String(args.instructions || '').trim(),
    extendsId: args.extends ? normalizeSkillSlug(args.extends) : '',
    update: args.update === true,
    nameKey: normalizeSkillSlug(args.name),
  }
}

function validateSaveRequest(parsed, ctx) {
  if (!parsed.nameKey) return 'Skill name is required'
  if (!parsed.description) return 'When to use (description) is required'
  if (!parsed.instructions) return 'Instructions are required'

  const builtin = findMarkdownSkill(parsed.nameKey)
  if (builtin) return `That name is reserved for the built-in "${builtin.id}" skill. Choose a different name.`
  if (parsed.extendsId && !findMarkdownSkill(parsed.extendsId)) {
    return `Unknown built-in skill "${parsed.extendsId}" to extend.`
  }

  const customSkills = Array.isArray(ctx.customSkills) ? ctx.customSkills : []
  const maxSkills = Number.isFinite(ctx.maxCustomSkills) ? ctx.maxCustomSkills : MAX_CUSTOM_SKILLS
  const isDuplicate = customSkills.some(s => normalizeSkillSlug(s?.name) === parsed.nameKey)
  if (isDuplicate && !parsed.update) return 'A skill with this name already exists'
  if (!isDuplicate && customSkills.length >= maxSkills) {
    return `Maximum ${maxSkills} skills allowed. Delete one to add another.`
  }
  return null
}

export async function handler(args, ctx) {
  const parsed = parseSaveArgs(args)
  const error = validateSaveRequest(parsed, ctx)
  if (error) return { error }
  if (!ctx.clientBridge?.saveCustomSkill) {
    return { error: 'Skill save is not available in this session' }
  }

  const bridgePayload = {
    name: parsed.nameRaw,
    description: parsed.description,
    instructions: parsed.instructions,
    ...(parsed.extendsId ? { extends: parsed.extendsId } : {}),
    ...(parsed.update ? { update: true } : {}),
  }
  const bridgeResult = await ctx.clientBridge.saveCustomSkill(bridgePayload)
  if (bridgeResult?.error) return { error: bridgeResult.error }
  return {
    saved: true,
    name: bridgeResult.name,
    ...(bridgeResult.relpath ? { relpath: bridgeResult.relpath } : {}),
    ...(parsed.extendsId ? { extends: parsed.extendsId } : {}),
    note: 'The skill is saved in the user’s skills list and can be loaded with load_skill on future turns.',
  }
}
