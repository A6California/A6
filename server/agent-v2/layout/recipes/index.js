/**
 * Layout recipes (A6-587): one call names what a board is about; A6 decides
 * how it looks. Each recipe expands named inputs into a composeLayout tree
 * (live layout frames, `multiples` for its sets) on the board tokens and the
 * design decisions: brick is the one emphasis, the ink block is the one
 * primary thing, the soft category set marks groups, serif carries the
 * person's words and sans the interface.
 *
 * Not to be confused with server/agent-v2/recipes/, which are scheduled jobs.
 *
 * expand(id, inputs, style) → { tree, label, width, links, notes, style } or { error }
 *   tree   a layout tree for composeLayout (format "board")
 *   links  arrows to draw after the build: [{ from: partKey, to: partKey, routing? }]
 *   notes  what A6 changed or ignored, for the receipt
 *   style  the cleaned style input, stored in meta.recipe for a redo
 */

import * as timeline from './timeline.js'
import * as matrix from './matrix.js'
import * as screens from './screens.js'
import * as journey from './journey.js'
import { resolveRecipeStyle } from './style.js'

export const LAYOUT_RECIPES = Object.freeze({ timeline, matrix, screens, journey })
export const LAYOUT_RECIPE_IDS = Object.freeze(Object.keys(LAYOUT_RECIPES))

// Each recipe's inputs, in the words the tools that build recipes give the model
// (execute_canvas_program's composeRecipe and change_board's compose).
export const RECIPE_INPUTS_HELP = 'recipe "timeline": { title, steps: [{ label, date?, items: [text | { text, tag }], emphasis? }], tags?: { travel: "blue" } }. recipe "matrix" (any 2×2): { title, x: { label, low, high }, y: { label, low, high }, items: [{ text, x: "low"|"high", y: "low"|"high" }], highlight?: "top-left"|"top-right"|"bottom-left"|"bottom-right"|"none" (default: the quick wins, top-left), titles?: { "top-left": "Do first" } }. recipe "screens" (phone wireframes): { title?, screens: [{ name, title?, parts: [{ field, hint?, secure? } | { button, primary?, to? } | { link, to? } | { divider } | { text }] }] }; to: "<screen name>" draws the arrow. recipe "journey" (a journey map): { title, subtitle?, lanes: ["Does", "Feels", "Pain point"], stages: [{ label, cells: { <lane>: text } | [text per lane], focus?, tag? }], opportunities?: { <stage label>: text }, laneColors?: { <lane>: "blue" } }; A6 numbers the stages and draws the arrows; one focus (brick outline, tag such as "Biggest drop-off" above it).'
const ALIASES = { '2x2': 'matrix', quadrant: 'matrix', quadrants: 'matrix', wireframe: 'screens', wireframes: 'screens', screen: 'screens', 'journey map': 'journey', 'journey-map': 'journey', 'customer journey': 'journey', 'user journey': 'journey' }

export function recipeIdOf(raw) {
  const s = String(raw || '').trim().toLowerCase()
  return LAYOUT_RECIPES[s] ? s : ALIASES[s] || null
}

export function expandRecipe(rawId, inputs, style) {
  const id = recipeIdOf(rawId)
  if (!id) return { error: `no layout recipe "${rawId}". Recipes: ${LAYOUT_RECIPE_IDS.join(', ')}.` }
  const resolved = resolveRecipeStyle(style)
  const out = LAYOUT_RECIPES[id].expand(inputs && typeof inputs === 'object' ? inputs : {}, resolved.look)
  if (out.error) return { error: out.error }
  return { ...out, id, notes: [...resolved.notes, ...(out.notes || [])], style: resolved.style }
}
