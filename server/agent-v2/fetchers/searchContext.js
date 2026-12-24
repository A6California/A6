/**
 * Who the search is for: the person's interests and the board they are on, balanced to the
 * topic at hand. Three ways to bring that in, picked by A6_SEARCH_CONTEXT so the race can
 * compare them:
 *
 *   none   the query alone (Em may still write interests into it).
 *   nudge  web_search takes a `context` argument. Em names only the interests or board
 *          topics that bear on this search, or leaves it empty.
 *   auto   the tool adds the person's saved preferences and the board's text itself, and
 *          tells the search model to use only what bears on the topic.
 *
 * In both nudge and auto the search model is told the topic wins: context ranks and picks
 * results inside the topic, never pulls the search somewhere else.
 */

import { buildSceneGraph } from '../scene/sceneContract.js'

export const CONTEXT_MODES = ['none', 'nudge', 'auto']
const DEFAULT_MODE = 'nudge'

export function searchContextMode(env = process.env) {
  const mode = String(env.A6_SEARCH_CONTEXT || '').trim().toLowerCase()
  return CONTEXT_MODES.includes(mode) ? mode : DEFAULT_MODE
}

const clean = (text, max) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, max)

const INACTIVE = new Set(['archived', 'deleted', 'rejected', 'superseded'])

/** What the person asked Em to remember about themselves: preferences, goals, identity. */
async function savedInterests(ctx) {
  const store = ctx?.surfaceStore
  if (!store?.getFacts) return []
  const facts = await store.getFacts(ctx.userId || 'local').catch(() => [])
  return (facts || [])
    .filter((fact) => fact && fact.type !== 'reminder' && !INACTIVE.has(String(fact.status || 'active').toLowerCase()))
    .map((fact) => clean(fact.content ?? fact.text, 160))
    .filter(Boolean)
    .slice(0, 8)
}

/** The board's own words: up to 8 short texts, largest first. */
function boardTopics(ctx) {
  let scene = null
  try {
    const state = typeof ctx?.getStoreState === 'function' ? ctx.getStoreState() : null
    scene = state ? buildSceneGraph(state) : null
  } catch {
    return []
  }
  return (scene?.shapes || [])
    .map((shape) => ({ text: clean(shape.content || shape.label || shape.title, 120), area: (shape.w || 0) * (shape.h || 0) }))
    .filter((row) => row.text)
    .sort((a, b) => b.area - a.area)
    .slice(0, 8)
    .map((row) => row.text)
}

/**
 * The context lines for the search brief, or '' when there is nothing to add.
 * @param {'none'|'nudge'|'auto'} mode
 * @param {{ context?: string }} args  web_search arguments (nudge: Em's own `context`)
 */
export async function searchContextLines(mode, args, ctx) {
  if (mode === 'nudge') {
    const picked = clean(args?.context, 300)
    if (!picked) return ''
    return `The person this is for cares about: ${picked}. Use that to choose and rank results within the topic above. Never search outside that topic for it.`
  }
  if (mode !== 'auto') return ''
  const [interests, board] = [await savedInterests(ctx), boardTopics(ctx)]
  if (!interests.length && !board.length) return ''
  const lines = ['About the person this is for. Use only what bears on the topic above to choose and rank results; ignore the rest, and never let it change the topic.']
  if (interests.length) lines.push(`Their interests: ${interests.join('; ')}.`)
  if (board.length) lines.push(`On the board they are working on: ${board.join('; ')}.`)
  return lines.join('\n')
}

/** The `context` argument Em fills in nudge mode. */
export const CONTEXT_PARAM = {
  type: 'string',
  description: 'Only the person\'s interests, preferences or board topics that bear on this search, in a few words (from what they asked you to remember and the board). They help choose and rank results within the topic; they never change it. Fill it when they ask for "my", "for me" or "I\'d like" picks, or the board says what the search is for. Leave it out when none fit, for example a plain fact or news question.',
}
