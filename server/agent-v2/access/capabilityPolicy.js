/**
 * Request-scoped access policy for limited Em capabilities.
 *
 * Keep visibility, loading, and companion-tool persistence on one policy. Tool
 * handlers still perform their own authorization checks as defense in depth.
 */

import { isRecipeBetaUser, recipeBetaAccessError } from '../recipes/recipeBetaAccess.js'

export const CAPABILITY = Object.freeze({
  RECIPE_AUTHORING: 'recipeAuthoring',
  IMAGE_GENERATION: 'imageGeneration',
  BACKGROUND_JOBS: 'backgroundJobs',
  BOARD_GLANCE: 'boardGlance',
  CAPTURE_PAGES: 'capturePages',
  CHECK_INS: 'checkIns',
  EDITIONS: 'editions',
})

export const CAPABILITY_POLICY = Object.freeze({
  // Legacy form recipes. Their tools and skills (recipe-authoring,
  // morning-briefing) are retired: Editions replace them. Saved schedules still run.
  [CAPABILITY.RECIPE_AUTHORING]: Object.freeze({
    audience: 'recipe beta allowlist',
    skillIds: Object.freeze([]),
  }),
  // The skill's only tool is create_canvas_image. Hosted runs it as a job with
  // Blob storage; local A6 turns it on and saves into the vault instead.
  [CAPABILITY.IMAGE_GENERATION]: Object.freeze({
    audience: 'hosted image pipeline',
    skillIds: Object.freeze(['image-generation']),
  }),
  // Work that finishes after the turn: a job runner (cron / workflow) picks it
  // up and delivers the result later. Hosts without a runner turn this off so
  // Em never says "started" for work that will not run.
  [CAPABILITY.BACKGROUND_JOBS]: Object.freeze({
    audience: 'hosts with a background job runner',
    skillIds: Object.freeze(['deep-research']),
  }),
  // A small picture of part of the board (glance tool). Needs a client that
  // draws it and a conversation model that takes images; hosts turn it on.
  [CAPABILITY.BOARD_GLANCE]: Object.freeze({
    audience: 'hosts whose client draws glances, with an image-capable model',
    skillIds: Object.freeze([]),
  }),
  // Opens a browser and places folds on the open board. Off until Settings → Experimental.
  [CAPABILITY.CAPTURE_PAGES]: Object.freeze({
    audience: 'Settings → Experimental → Capture pages',
    skillIds: Object.freeze(['capture-page', 'reference-hunt']),
  }),
  // One-off timed check-ins. Need a runner that fires them and a host that
  // notifies: the local Mac app. Hosted has neither yet.
  [CAPABILITY.CHECK_INS]: Object.freeze({
    audience: 'local A6 (job runner + Mac notifications)',
    skillIds: Object.freeze(['check-ins']),
  }),
  // Editions from a canvas example (A6-648). Off until Settings → Experimental → Editions (or A6_EDITIONS=1).
  [CAPABILITY.EDITIONS]: Object.freeze({
    audience: 'Settings → Experimental → Editions (or A6_EDITIONS=1)',
    skillIds: Object.freeze(['editions']),
  }),
})

const SKILL_CAPABILITY = new Map(
  Object.entries(CAPABILITY_POLICY).flatMap(([capability, policy]) =>
    policy.skillIds.map((skillId) => [skillId, capability])
  )
)

const PROTECTED_TOOL_CAPABILITY = new Map([
  ['enqueue_research_report_job', CAPABILITY.BACKGROUND_JOBS],
  ['glance', CAPABILITY.BOARD_GLANCE],
  ['capture_page', CAPABILITY.CAPTURE_PAGES],
  ['reference_hunt', CAPABILITY.CAPTURE_PAGES],
  ['check_in', CAPABILITY.CHECK_INS],
  ['editions', CAPABILITY.EDITIONS],
])

export function resolveIdentityCapabilityAccess({ userEmail } = {}) {
  return Object.freeze({
    [CAPABILITY.RECIPE_AUTHORING]: isRecipeBetaUser(userEmail),
    [CAPABILITY.IMAGE_GENERATION]: false,
    [CAPABILITY.BACKGROUND_JOBS]: true,
    [CAPABILITY.BOARD_GLANCE]: false,
    [CAPABILITY.CAPTURE_PAGES]: false,
    [CAPABILITY.CHECK_INS]: false,
    [CAPABILITY.EDITIONS]: false,
  })
}

export function canAccessCapability(capabilityAccess, capability) {
  return capabilityAccess?.[capability] === true
}

export function capabilityForSkill(skillId) {
  return SKILL_CAPABILITY.get(String(skillId || '')) || null
}

export function isSkillDisabled(skillId, capabilityAccess) {
  const list = capabilityAccess?.disabledSkills
  if (!list || !skillId) return false
  const id = String(skillId).trim().toLowerCase()
  if (list instanceof Set) return list.has(id)
  return Array.isArray(list) && list.includes(id)
}

export function canAccessSkill(skillId, capabilityAccess) {
  if (isSkillDisabled(skillId, capabilityAccess)) return false
  const capability = capabilityForSkill(skillId)
  return !capability || canAccessCapability(capabilityAccess, capability)
}

export function filterAccessibleSkills(skills = [], capabilityAccess) {
  return (skills || []).filter((skill) => canAccessSkill(skill?.id, capabilityAccess))
}

export function skillAccessError(skillId, capabilityAccess) {
  if (isSkillDisabled(skillId, capabilityAccess)) {
    return {
      error: `The "${skillId}" skill is turned off in Settings → Skills.`,
      code: 'SKILL_DISABLED',
    }
  }
  const capability = capabilityForSkill(skillId)
  if (capability === CAPABILITY.RECIPE_AUTHORING) return recipeBetaAccessError()
  if (capability === CAPABILITY.IMAGE_GENERATION) {
    return {
      error: 'Image generation is not available in local A6 yet.',
      code: 'IMAGE_GENERATION_UNAVAILABLE',
    }
  }
  if (capability === CAPABILITY.BACKGROUND_JOBS) {
    return {
      error: 'Background jobs are not available here yet.',
      code: 'BACKGROUND_JOBS_UNAVAILABLE',
    }
  }
  if (capability === CAPABILITY.CAPTURE_PAGES) {
    return {
      error: 'Capture pages is off. Turn it on in Settings → Experimental.',
      code: 'CAPTURE_PAGES_OFF',
    }
  }
  if (capability === CAPABILITY.EDITIONS) {
    return {
      error: 'Editions is off. Turn it on in Settings → Experimental.',
      code: 'EDITIONS_OFF',
    }
  }
  return { error: 'This skill is not available on this account.', code: 'SKILL_ACCESS_REQUIRED' }
}

/** Remove protected schemas restored from history when access is no longer valid. */
export function filterCompanionToolsForAccess(schemas = [], capabilityAccess) {
  return (schemas || []).filter((schema) => {
    const capability = PROTECTED_TOOL_CAPABILITY.get(schema?.function?.name)
    return !capability || canAccessCapability(capabilityAccess, capability)
  })
}
