/**
 * Local-only access to the board's research record (src/vault/research-record.js).
 *
 * - `recall_research`: on demand, what earlier searches on this board found, with quotes.
 * - `researchHooks`: the shared tools call `ctx.recordSearch` after a search and
 *   `ctx.recallResearch` before a report is written. Hosted A6 passes neither, so the shared
 *   code does nothing there.
 */
import {
  readResearchRecord,
  recallFromRecord,
  recordSearchResults,
  researchRecordLine,
  writerSourcesFromRecord,
} from '../vault/research-record.js'

export const recallResearchSchema = {
  type: 'function',
  function: {
    name: 'recall_research',
    description: 'Read what earlier web searches on this board found: each source with the quotes it supplied, newest first or best match for `query`. Use it before repeating a search, and when a report or answer should agree with what was found before. Local and read-only. Quotes are as fetched when the search ran; credit a claim only to the source that says it.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What you are looking for, e.g. "Fitbit Air launch date". Omit for the newest sources.' },
      },
    },
  },
}

export async function recallResearch({ vaultRoot, surfaceId, query }) {
  const rows = await readResearchRecord(vaultRoot, surfaceId).catch(() => [])
  return recallFromRecord(rows, typeof query === 'string' ? query : '')
}

/** The one line Em gets each turn. Empty when the board has no record. */
export async function researchRecordTurnLine(vaultRoot, surfaceId) {
  const rows = await readResearchRecord(vaultRoot, surfaceId).catch(() => [])
  return researchRecordLine(rows)
}

export function applyResearchLineToUserMessage(userMessage, line) {
  return line ? `${line}\n\n${userMessage}` : userMessage
}

export function researchHooks(vaultRoot, surfaceId, { now = () => Date.now(), log = console } = {}) {
  return {
    async recordSearch(search) {
      try {
        return await recordSearchResults(vaultRoot, surfaceId, search, { now: now() })
      } catch (error) {
        log.warn?.(`[research record] could not save search: ${error.message}`)
        return { added: 0, trimmed: 0 }
      }
    },
    async recallResearch(query) {
      const rows = await readResearchRecord(vaultRoot, surfaceId).catch(() => [])
      return writerSourcesFromRecord(rows, query)
    },
  }
}
