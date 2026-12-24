export { createLivingWork, CONNECT_TOP_N } from './service.js'
export {
  ConnectScopeSchema,
  SurfaceScopeSchema,
  UserScopeSchema,
  WorkEventOriginSchema,
  normalizeConnectScope,
  requireSurfaceScope,
  requireUserScope,
  requireWorkEventOrigin,
} from './contracts.js'
export {
  LIVING_WORK_CHAR_BUDGET,
  formatLivingWorkForPrompt,
} from './projections.js'
export {
  RELATIONSHIP_PORTRAIT_CHAR_CAP,
  RELATIONSHIP_PORTRAIT_VERSION,
  candidateRelationshipFacts,
  eligibleRelationshipFacts,
  projectRelationshipContext,
} from './relationshipProjection.js'
