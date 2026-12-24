/**
 * Compatibility adapter for the Living Work context boundary.
 *
 * Existing callers keep the public buildMemoryContext/formatMemoryForPrompt
 * names while all new v2 context assembly lives in server/agent-v2/living-work.
 */

import {
  createLivingWork,
  LIVING_WORK_CHAR_BUDGET,
  formatLivingWorkForPrompt,
} from '../living-work/index.js'

export async function buildMemoryContext(params) {
  const livingWork = createLivingWork({ surfaceStore: params?.surfaceStore })
  return livingWork.continueWork(params)
}

export const MEMORY_CHAR_BUDGET = LIVING_WORK_CHAR_BUDGET

export function formatMemoryForPrompt(memoryContext) {
  return formatLivingWorkForPrompt(memoryContext)
}
