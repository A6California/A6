import {
  SKILL_TOOL_SCHEMAS,
  getVisibleSkillInventory,
} from '../../server/agent-v2/skills/index.js'
import { buildUserRoutingSkills } from '../../server/agent-v2/skills/skillMatch.js'
import { CAPABILITY, resolveIdentityCapabilityAccess } from '../../server/agent-v2/access/capabilityPolicy.js'

/**
 * What local Em may offer. Background jobs are on: the local runner
 * (src/runtime/job-runner.js) runs research jobs while A6 is open and the
 * open window places the result. Editions are off by default (enable in
 * Settings → Experimental or with A6_EDITIONS=1). Legacy recipe schedules
 * already saved in the vault still run: the same runner scans them every
 * minute while A6 is open (src/runtime/local-schedules.js).
 */
export function localCapabilityAccess({ userId = 'local', boardGlance = false, capturePages = false, editions = false, disabledSkills = [] } = {}) {
  const editionsOn = editions === true
  const disabled = Array.isArray(disabledSkills) && disabledSkills.length
    ? Object.freeze([...new Set(disabledSkills.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean))])
    : Object.freeze([])
  return Object.freeze({
    ...resolveIdentityCapabilityAccess({ userEmail: 'local', userId }),
    // When Editions is enabled, it replaces legacy form recipes in Em's tool
    // list so Em never falls back to draft_recipe / preview_recipe. Existing
    // schedules still run in the background.
    [CAPABILITY.RECIPE_AUTHORING]: !editionsOn,
    [CAPABILITY.BACKGROUND_JOBS]: true,
    // create_canvas_image runs in the turn and stores the image in the vault.
    [CAPABILITY.IMAGE_GENERATION]: true,
    // The browser draws glances; on when Em's model takes images (src/runtime/glance.js).
    [CAPABILITY.BOARD_GLANCE]: boardGlance === true,
    // Settings → Experimental → Capture pages. Off until the person turns it on.
    [CAPABILITY.CAPTURE_PAGES]: capturePages === true,
    // One-off check-ins: the job runner fires them while A6 is open (src/runtime/check-ins.js).
    [CAPABILITY.CHECK_INS]: true,
    // Editions from a canvas example (A6-648). Off until Settings → Experimental → Editions or A6_EDITIONS=1.
    [CAPABILITY.EDITIONS]: editionsOn,
    // Built-in skills turned off in .a6/skills.json (Settings → Skills).
    disabledSkills: disabled,
  })
}

/**
 * Skill tools the local runtime can run without hosted services.
 *
 * - load_skill reads SKILL.md files and the request's user skills.
 * - search_and_create_document needs only an OpenRouter key and the client
 *   bridge; the prompt's skill directory lists it as a compound tool.
 *
 * - create_canvas_image runs inside the turn (ctx.localRuntime skips the hosted
 *   queue) and saves the image into the vault before placing it.
 */
export const LOCAL_SKILL_TOOL_NAMES = Object.freeze([
  'load_skill',
  'search_and_create_document',
  'create_canvas_image',
])

const LOCAL_IMAGE_DESCRIPTION = 'Generate or compose an image now and place it on the local canvas. The result is saved in the local vault before placement.'

export const LOCAL_SKILL_TOOL_SCHEMAS = SKILL_TOOL_SCHEMAS
  .filter((schema) => LOCAL_SKILL_TOOL_NAMES.includes(schema.function.name))
  .map((schema) => (schema.function.name === 'create_canvas_image'
    ? { ...schema, function: { ...schema.function, description: LOCAL_IMAGE_DESCRIPTION } }
    : schema))

/**
 * Loop options for skill routing: the same skill ids the prompt lists, so a
 * clear match is preloaded with load_skill before the first model round.
 */
export function localSkillRouting({ userSkills = [], capabilityAccess } = {}) {
  const inventory = getVisibleSkillInventory({ userSkills, capabilityAccess })
  return {
    availableSkillIds: inventory.builtIn,
    userRoutingSkills: buildUserRoutingSkills(userSkills),
  }
}
