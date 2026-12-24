/**
 * Runtime execution for change_board:
 * batch dispatch, post-batch text edits, view commands, reveal, and receipt formatting.
 */

import { BOARD_TIMEOUT_REASON } from '../../memory/editCheck.js'
import { writeItemProps } from '../boardStep.js'
import { buildContentUpdateProps, handler as editShapeContent } from '../editShapeContent.js'
import { applyMarkTransformBatch, handler as transformContent } from '../transformContent.js'
import { landedNames } from '../changeBoardCompose.js'
import { countsWithoutLocked, lockedLines, lockedOut, lockedWords, splitLockedEdits } from './lockedItems.js'
import { startedJournalIds, startedJournalWords } from '../boardJournal.js'
import { MARK_TRANSFORM_BY_KIND } from './constants.js'
import { readChangeArgs } from './args.js'

/**
 * Why the board took none of the list, or null when it answered step by step.
 * 'timeout' when it never answered: then nothing is known either way. The bridge
 * reports a whole-list miss as `errors` with no step results, or as `error`/`_synthetic`.
 */
function wholeListRefusal(result) {
  if (!result || result._synthetic) return 'timeout'
  const errors = Array.isArray(result.errors) ? result.errors.filter(Boolean) : []
  const answered = Array.isArray(result.operationResults) && result.operationResults.length > 0
  const reason = result.error || (!answered && result.confirmed === false && errors.length ? errors[0] : null)
  if (!reason) return null
  return /timed out|timeout/i.test(String(reason)) ? 'timeout' : String(reason)
}

/** The board never answered the list: no step is confirmed. The ids let the next turn check what did land. */
function notConfirmed(compiled) {
  const steps = compiled.operations.length
  return {
    error: `Not confirmed: ${BOARD_TIMEOUT_REASON}. ${steps} step${steps === 1 ? ' was' : 's were'} sent and none is known to have landed. Look at the board before saying any of it is done.`,
    confirmed: false,
    requested: steps,
    applied: 0,
    createdIds: compiled.created.map((item) => item.id),
  }
}

function textEditFailure(result) {
  if (!result || result.error || result.ok === false || result.confirmed === false) {
    return result?.error || result?.reason || 'not applied'
  }
  return null
}

function shapeContainsPattern(shapeId, pattern, ctx) {
  const state = ctx.getStoreState?.()
  const props = state?.shapes?.[shapeId]?.props || {}
  const body = String(props.htmlContent || props.content || '')
  const needle = pattern.toLowerCase()
  return body.toLowerCase().includes(needle) || body.replace(/<[^>]+>/g, '').toLowerCase().includes(needle)
}

function markTransformParams(edit) {
  return {
    pattern: edit.value,
    ...(edit.color ? { color: edit.color } : {}),
    ...(edit.occurrence != null ? { occurrence: edit.occurrence } : {}),
  }
}

/** Runs one part-of-text edit through classic Em's own text tools. */
async function runTextEdit(edit, ctx) {
  if (edit.kind === 'clear_marks') {
    const res = await transformContent({ shapeId: edit.id, transform: 'clear_marks', params: { kind: edit.value } }, ctx)
    return textEditFailure(res)
  }
  if (edit.kind === 'append') {
    return textEditFailure(await editShapeContent({ shapeId: edit.id, append: edit.value }, ctx))
  }
  // transform_content wraps matches, and says nothing when there is none.
  if (!shapeContainsPattern(edit.id, edit.value, ctx)) {
    return `"${edit.value.slice(0, 48)}" is not in its text`
  }
  const transform = MARK_TRANSFORM_BY_KIND[edit.kind]
  return textEditFailure(await transformContent({ shapeId: edit.id, transform, params: markTransformParams(edit) }, ctx))
}

function markBatchOp(edit) {
  if (edit.kind === 'clear_marks') return { transform: 'clear_marks', params: { kind: edit.value } }
  return { transform: MARK_TRANSFORM_BY_KIND[edit.kind], params: markTransformParams(edit) }
}

/** Apply a batch of mark edits on one shape in memory, then commit with a single updateShape call. */
async function runMarkBatchOnShape(edits, ctx) {
  const shapeId = edits[0].id
  const state = ctx.getStoreState?.()
  const shape = state?.shapes?.[shapeId]
  if (!shape) return { landed: 0, failures: edits.map((e) => `change ${e.change} (${e.kind} on "${shapeId}"): shape not found`) }

  const props = shape.props || {}
  const hadHtmlContent = Boolean(props.htmlContent)
  const body = String(props.htmlContent || props.content || '')
  const { html, missed } = applyMarkTransformBatch(body, edits.map(markBatchOp))
  const missedSet = new Set(missed)
  const failures = edits
    .filter((e) => e.kind !== 'clear_marks' && missedSet.has(e.value))
    .map((e) => `change ${e.change} (${e.kind} on ${e.what.replace(/^update /, '')}): "${e.value.slice(0, 48)}" is not in its text`)
  const appliedCount = edits.length - failures.length
  if (appliedCount === 0) return { landed: 0, failures }

  const updateProps = buildContentUpdateProps(shape.type, html, { hadHtmlContent })
  const bridged = await writeItemProps(ctx, shapeId, updateProps)
  if (bridged?.error || bridged?.confirmed === false) {
    return { landed: 0, failures: [`change ${edits[0].change} (marks on "${shapeId}"): ${bridged.error || 'not applied'}`] }
  }
  state.shapes[shapeId].props = { ...props, ...updateProps }
  return { landed: appliedCount, failures }
}

/** Run text edits in order, batching consecutive mark edits on the same shape into one bridge write. */
async function runAllTextEdits(textEdits, ctx) {
  let landed = 0
  const failures = []
  let i = 0
  while (i < textEdits.length) {
    const first = textEdits[i]
    if (!first.batched) {
      const problem = await runTextEdit(first, ctx)
      if (problem) failures.push(`change ${first.change} (${first.kind} on ${first.what.replace(/^update /, '')}): ${problem}`)
      else landed += 1
      i += 1
      continue
    }
    let j = i + 1
    while (j < textEdits.length && textEdits[j].batched && textEdits[j].id === first.id) j += 1
    const res = await runMarkBatchOnShape(textEdits.slice(i, j), ctx)
    landed += res.landed
    failures.push(...res.failures)
    i = j
  }
  return { landed, failures }
}

/** The board move for a show: a gentle zoom unless the call asked to fit or highlight. */
function viewMove(view) {
  if (view.how === 'highlight') return ['highlight_group', { shape_ids: view.ids, label: view.label }]
  const focus = { shape_id: view.ids[0], shape_ids: view.ids }
  return ['camera_focus_on_shape', view.how === 'fit' ? focus : { ...focus, gentle: true }]
}

/** Sends a view move; waits for the board's answer where the bridge can. */
async function moveView(bridge, operation, params) {
  if (bridge.navigateAndConfirm) return bridge.navigateAndConfirm(operation, params)
  await bridge.navigate(operation, params)
  return null
}

/** The board's reason a view move failed, or null. No answer in time is not a failure: the move was sent. */
function boardRefusal(answer) {
  if (!answer || answer._synthetic) return null
  if (answer.error) return String(answer.error)
  return answer.success === false ? 'the board did not move the view' : null
}

/** Shows the person the items a show change names. */
async function runView(view, ctx) {
  const bridge = ctx.clientBridge || {}
  if (view.how === 'select') {
    if (!bridge.selectShapes) return 'the board cannot select from here'
    await bridge.selectShapes(view.ids)
    return null
  }
  if (!bridge.navigate && !bridge.navigateAndConfirm) return 'the board cannot move the view from here'
  return boardRefusal(await moveView(bridge, ...viewMove(view)))
}

async function runAllViews(views, ctx) {
  let landed = 0
  const failures = []
  for (const view of views) {
    const problem = await runView(view, ctx).catch((err) => err?.message || 'the view did not move')
    if (problem) failures.push(`change ${view.change} (${view.what}): ${problem}`)
    else landed += 1
  }
  return { landed, failures }
}

/**
 * How many of the list's board steps landed. The board counts a style edit
 * that landed only in part as applied; the errors list counts it as failed.
 * A step is one or the other, so the count never exceeds the steps that were
 * done: `notDone` are the ones that failed and the ones a lock stopped.
 */
function boardStepsLanded(result, sent, notDone) {
  const notFailed = Math.max(0, sent - notDone)
  const reported = Number(result?.applied)
  return Number.isFinite(reported) && result?.applied != null ? Math.min(reported, notFailed) : notFailed
}

/**
 * New work lands where the person can see it: when it is out of sight, the
 * view moves gently to it (no selection, no zoom when it already fits).
 * A courtesy, never a failure. Returns true when the view moved.
 */
async function revealNewWork(ids, ctx) {
  const bridge = ctx.clientBridge || {}
  if (!ids.length || (!bridge.navigate && !bridge.navigateAndConfirm)) return false
  try {
    const answer = await moveView(bridge, 'camera_focus_on_shape', { shape_id: ids[0], shape_ids: ids.slice(0, 40), gentle: true })
    return Boolean(answer?.moved)
  } catch {
    return false
  }
}

/** The names a compose gave its parts, for the ones that landed: { names } or nothing. */
function nameList(names, landed) {
  const out = names ? landedNames(names, Array.isArray(landed) ? landed : []) : null
  return out ? { names: out } : {}
}

function countLine(counts) {
  const parts = []
  if (counts.compose) parts.push(`${counts.compose} layout${counts.compose === 1 ? '' : 's'} built`)
  if (counts.create) parts.push(`${counts.create} created`)
  if (counts.duplicate) parts.push(`${counts.duplicate} duplicated`)
  if (counts.update) parts.push(`${counts.update} updated`)
  if (counts.move) parts.push(`${counts.move} moved`)
  if (counts.connect) parts.push(`${counts.connect} connected`)
  if (counts.group) parts.push(`${counts.group} grouped`)
  if (counts.ungroup) parts.push(`${counts.ungroup} ungrouped`)
  if (counts.delete) parts.push(`${counts.delete} deleted`)
  return parts.join(', ') || 'no changes'
}

/**
 * A compose may draw in a saved style card. Cards live in the vault, so load
 * them before the (synchronous) compile, the way execute_canvas_program does.
 */
export async function styleCardsForComposes(args, ctx) {
  const read = readChangeArgs(args)
  const composes = (read.changes || []).filter((change) => change && typeof change === 'object' && String(change.op || '').toLowerCase() === 'compose')
  if (!composes.length) return {}
  // Loaded here, not at the top: the card loader reads the vault, and this file's schema is read everywhere.
  const { loadStyleCardsForProgram } = await import('../executeCanvasProgram.js')
  return loadStyleCardsForProgram({ steps: composes.map((change) => ({ ...change, op: 'composeRecipe' })) }, ctx)
}

/** What the compile reads from the turn: the board, the view, and for compose the whole state and the style cards. */
export function compileOptions(state, ctx, styleCards) {
  return {
    shapes: state.shapes || {},
    imageSources: state.imageSources,
    viewport: ctx.viewport || null,
    storeState: state,
    styleCards,
    contentBounds: ctx.contentBounds || null,
  }
}

async function applyBoardBatch(compiled, args, ctx) {
  const hasBoardOps = compiled.operations.length > 0
  if (hasBoardOps && !ctx.clientBridge?.applyCanvasBatch) {
    return { early: { error: 'Nothing was changed: the board is not open.', confirmed: false, applied: 0 } }
  }
  const goal = String(readChangeArgs(args).goal || 'Em changes').slice(0, 80)
  // A board that is not open sees the whole change before its first write, and
  // may answer for it as it would for the list (src/runtime/em-other-board.js).
  const stopped = await ctx.clientBridge?.beforeChange?.({ goal, operations: compiled.operations, textEdits: compiled.textEdits || [] })
  const result = stopped || (hasBoardOps
    ? await ctx.clientBridge.applyCanvasBatch({ id: `em-change-${Date.now()}`, goal, operations: compiled.operations })
    : { success: true, operationResults: [] })
  if (result?.declined) return { early: { confirmed: false, declined: true, outcome: result.outcome, applied: 0, summary: result.summary } }
  const refused = wholeListRefusal(result)
  if (refused === 'timeout') return { early: notConfirmed(compiled) }
  if (refused) return { early: { error: `Nothing was changed: the board did not take the list (${refused}).`, confirmed: false, applied: 0 } }
  return { result, hasBoardOps }
}

function formatStepLocation(compiled, index) {
  const about = compiled.about?.[index]
  if (about?.change) return `change ${about.change} (${about.what})`
  return about?.what || compiled.operations[index]?.id || `step ${index + 1}`
}

function formatOpFailure(r, index, compiled) {
  // A step whose items are all locked was left out on purpose: lockedItems.js says so.
  if (!r || lockedOut(r)) return null
  // A style edit lands what it can and says which words did not (a colour
  // A6 cannot draw, a word the type does not show): that is not done either.
  const missed = r.success !== false && r.error && (r.partial || r.confirmed === false)
  if (r.success !== false && !missed) return null
  return `${formatStepLocation(compiled, index)}: ${r.error || 'not applied'}`
}

function collectBoardFailures(result, compiled) {
  const opResults = Array.isArray(result?.operationResults) ? result.operationResults : []
  // Name each failure by the change Em wrote, not the batch's internal step.
  return opResults.map((r, i) => formatOpFailure(r, i, compiled)).filter(Boolean)
}

/** The locked items the list left alone, by name, and how many of its steps that left with nothing to do. */
function lockedInList(result, stoppedEdits, shapes) {
  const lines = Array.isArray(result?.operationResults) ? result.operationResults : []
  return {
    locked: lockedLines([...lines, { locked: stoppedEdits.map((edit) => edit.id) }], shapes),
    lockedSteps: lines.filter(lockedOut).length,
    stoppedEdits,
  }
}

function landedCreatedItems(compiled, result) {
  const landedCreates = new Set((Array.isArray(result?.createdIds) ? result.createdIds : []).map(String))
  return compiled.created.filter((item) => !landedCreates.size || landedCreates.has(item.id))
}

async function maybeRevealNewWork(compiled, created, result, ctx) {
  // New top-level work the person did not ask to be shown elsewhere: bring it into view.
  const revealIds = (compiled.views || []).length ? [] : created.filter((item) => !item.into).map((item) => item.id)
  if (!revealIds.length || result?.success === false) return false
  return revealNewWork(revealIds, ctx)
}

function undoNote(hasBoardOps, hasTextEdits) {
  if (hasBoardOps) return hasTextEdits ? ' The list is one undo step; each text edit is its own.' : ' One undo step.'
  return hasTextEdits ? ' Each text edit is its own undo step.' : ''
}

function formatReceiptSummary({ counts, hasTextEdits, applied, steps, failedCount, shown, revealed, hasBoardOps, keepsUndo }) {
  if (failedCount) {
    return `${applied} of ${steps} steps landed; ${failedCount} did not (see errors). What landed stays. Send only the failed changes again, fixed.`
  }
  const suffix = shown ? '; shown to the person' : revealed ? '; the view moved to show the new work' : ''
  return `${countLine(counts)}${suffix}.${keepsUndo ? undoNote(hasBoardOps, hasTextEdits) : ''}`
}

function isBatchConfirmed(result, failedCount) {
  return !result?._synthetic && result?.confirmed !== false && result?.success !== false && failedCount === 0
}

function receiptStepCounts(compiled, result, hasBoardOps, boardNotDone, textLanded, viewsLanded) {
  // A show is a step too: a call that only shows items has landed when the view moved.
  const steps = compiled.operations.length + (compiled.textEdits?.length || 0) + (compiled.views?.length || 0)
  const boardApplied = hasBoardOps ? boardStepsLanded(result, compiled.operations.length, boardNotDone) : 0
  return { steps, applied: boardApplied + textLanded + viewsLanded }
}

/** The answer when locks left the whole list with nothing to do: not done, and why. */
function allLockedReceipt(locked, steps) {
  return { error: `Nothing was changed. ${lockedWords(locked)}`, confirmed: false, requested: steps, applied: 0, locked }
}

function buildChangeReceipt({ compiled, result, hasBoardOps, boardFailed, textLanded, viewsLanded, failed, created, revealed, keepsUndo, locked, lockedSteps, stoppedEdits, hasTextEdits }) {
  const confirmed = isBatchConfirmed(result, failed.length)
  const { steps, applied } = receiptStepCounts(compiled, result, hasBoardOps, boardFailed + lockedSteps, textLanded, viewsLanded)
  const leftAlone = lockedSteps + stoppedEdits.length
  if (leftAlone && leftAlone === steps) return allLockedReceipt(locked, steps)
  const counts = countsWithoutLocked(compiled, result, stoppedEdits)
  const done = formatReceiptSummary({ counts, hasTextEdits, applied, steps, failedCount: failed.length, shown: viewsLanded, revealed, hasBoardOps, keepsUndo })
  const journals = startedJournalIds(result?.operationResults)
  const summary = [done, ...journals.map(startedJournalWords), ...(locked.length ? [lockedWords(locked)] : [])].join(' ')
  return {
    confirmed,
    requested: steps,
    applied,
    summary,
    counts,
    ...(locked.length ? { locked } : {}),
    ...(created.length ? { created } : {}),
    createdIds: [...created.map((item) => item.id), ...journals],
    ...nameList(compiled.names, result?.createdIds),
    // Items put into a box or taken out of one: a move inside the same box changes only places,
    // so the result after the change is built from these ids (scene/editResult.js).
    ...(compiled.moved?.length ? { movedIds: compiled.moved } : {}),
    ...(compiled.notes?.length ? { notes: compiled.notes } : {}),
    ...(failed.length ? { errors: failed } : {}),
    ...(result?._synthetic ? { warning: 'The board did not answer in time; look before saying it is done.' } : {}),
  }
}

export async function executeCompiledChanges(compiled, args, ctx) {
  const batch = await applyBoardBatch(compiled, args, ctx)
  if (batch.early) return batch.early
  const { result, hasBoardOps } = batch

  const failed = collectBoardFailures(result, compiled)
  const boardFailed = failed.length
  // Part-of-text edits run after the list (consecutive marks on one shape commit in a single write).
  const shapes = ctx.getStoreState?.()?.shapes
  const edits = splitLockedEdits(compiled.textEdits, shapes)
  const textOut = await runAllTextEdits(edits.open, ctx)
  failed.push(...textOut.failures)
  const viewOut = await runAllViews(compiled.views || [], ctx)
  failed.push(...viewOut.failures)

  const created = landedCreatedItems(compiled, result)
  const revealed = await maybeRevealNewWork(compiled, created, result, ctx)
  return buildChangeReceipt({
    compiled,
    result,
    hasBoardOps,
    boardFailed,
    textLanded: textOut.landed,
    viewsLanded: viewOut.landed,
    failed,
    created,
    revealed,
    ...lockedInList(result, edits.stopped, shapes),
    hasTextEdits: edits.open.length > 0,
    // A board that is not open keeps no undo list (src/runtime/closed-board-bridge.js).
    keepsUndo: ctx?.clientBridge?.keepsUndo !== false,
  })
}
