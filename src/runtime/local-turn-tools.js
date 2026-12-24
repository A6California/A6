/**
 * Every tool a local Em turn could offer, before the Em profile cuts it down.
 *
 * muse.js builds each turn's list from this, and the capability parity test
 * (server/agent-v2/tools/emCapabilityParity.test.js) checks the same list, so a
 * tool added here is checked for a home on Lean + skill tools.
 */
import { getCoreToolsForUser } from '../../server/agent-v2/tools/index.js'
import { canvasBashApplySchema, canvasBashSchema } from './canvas-bash.js'
import { recallResearchSchema } from './research-recall.js'
import { readPageSchema } from './read-page.js'
import { LOCAL_SKILL_TOOL_SCHEMAS } from './local-skills.js'
import { checkInSchema } from './check-ins.js'
import { editionsToolSchema } from './local-editions.js'
import { CAPABILITY, canAccessCapability } from '../../server/agent-v2/access/capabilityPolicy.js'

export function localTurnTools({ capabilityAccess } = {}) {
  return [
    ...getCoreToolsForUser({ userEmail: 'local', capabilityAccess }),
    canvasBashSchema,
    canvasBashApplySchema,
    readPageSchema,
    recallResearchSchema,
    // One-off timed check-ins; the check-ins skill brings it on Lean + skill tools.
    checkInSchema,
    // Editions from a canvas example (A6-648); the editions skill brings it.
    // Not offered when Editions are off (A6_EDITIONS=0).
    ...(canAccessCapability(capabilityAccess, CAPABILITY.EDITIONS) ? [editionsToolSchema] : []),
    ...LOCAL_SKILL_TOOL_SCHEMAS,
  ]
}
