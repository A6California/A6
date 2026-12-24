/**
 * A6-local talks to Em v2 only. Legacy Thought Partner / Canvas Agent is not shipped.
 */

export const ENGINES = {
  V2: 'v2',
}

export const EM_V2_API_PATH = '/api/muse/v2'

export function getEmEngine() {
  return ENGINES.V2
}

export function getEmEndpoint() {
  return EM_V2_API_PATH
}

export function setEmEngine() {
  // v1 is not available locally
}

export function isEmV2() {
  return true
}
