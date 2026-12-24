// Mac sync step 1 (A6-564): push only the cards this Mac changed.
//
// Per board, the Mac remembers what it last sent for each card ("lastSent")
// and the server's change number it last saw. A run diffs the board on disk
// against lastSent and sends just those changes to /api/sync/push-cards.
// They merge with web and phone edits field by field, so there is no
// "(from Mac)" side copy. Nothing from the server is written into the vault
// (that is step 2); lastSent always describes this Mac's own board.
//
// Accounts not on sync v2 (409 SYNC_V2_OFF) or an older server (404) fall
// back to the whole-board backup in cloud-push.js.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteJson } from '../lib/atomic-write.js'
import { vaultAppData } from '../lib/paths.js'
import { cardKey, cardsOfSnapshot, diffFields, sameCardData } from './card-diff.js'

export const CARD_STATE_DIR = 'cloud-sync-cards'
export const MAX_CHANGES_PER_PUSH = 500
const STATE_VERSION = 1

export class CardSyncOff extends Error {}

function stateFile(vaultRoot, cloudId, env, platform) {
  const safe = createHash('sha256').update(String(cloudId)).digest('hex').slice(0, 32)
  return join(vaultAppData(vaultRoot, env, platform), CARD_STATE_DIR, `${safe}.json`)
}

export async function readCardState(vaultRoot, cloudId, env = process.env, platform = process.platform) {
  const file = stateFile(vaultRoot, cloudId, env, platform)
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    if (raw?.v !== STATE_VERSION || raw.cloudId !== cloudId) return null
    return {
      ...raw,
      lastSent: new Map(Object.entries(raw.lastSent ?? {})),
      sentKeys: new Set(raw.sentKeys ?? []),
    }
  } catch {
    return null
  }
}

export async function writeCardState(vaultRoot, state, env = process.env, platform = process.platform) {
  await atomicWriteJson(stateFile(vaultRoot, state.cloudId, env, platform), {
    v: STATE_VERSION,
    cloudId: state.cloudId,
    clientId: state.clientId,
    seq: state.seq,
    nextMid: state.nextMid,
    lastSent: Object.fromEntries(state.lastSent),
    sentKeys: [...state.sentKeys],
  }, { keepBak: false })
}

/**
 * First card push of a board. Start from what the server has and keep only
 * what is provably this Mac's own unsent work, so a stale Mac copy never
 * overwrites newer web edits.
 *
 * @param {Map} mac  this Mac's cards now
 * @param {Array} records  server records (live and deleted markers)
 * @param {boolean} macUnchanged  the board file is the one the last whole-board backup sent
 * @returns {{ lastSent: Map, ambiguous: string[] }}
 */
export function bootstrapLastSent(mac, records, macUnchanged) {
  const live = new Map()
  const deleted = new Set()
  for (const r of records ?? []) {
    const key = cardKey(r.kind, r.id)
    if (r.deleted) deleted.add(key)
    else live.set(key, r.data)
  }
  const lastSent = new Map()
  const ambiguous = []
  for (const [key, card] of mac) {
    const server = live.get(key)
    if (server) {
      // Already on the server. Count it as sent: from now on only fields this
      // Mac changes go up. If the Mac copy differs and the Mac also changed
      // since its last backup, we cannot tell whose change it is.
      if (!sameCardData(server, card.data) && !macUnchanged) ambiguous.push(key)
      lastSent.set(key, card.data)
      continue
    }
    // Not on the server. Deleted there, or sent before and removed since:
    // leave it deleted. Otherwise it is new on this Mac and goes up as a put.
    if (deleted.has(key) || macUnchanged) lastSent.set(key, card.data)
  }
  return { lastSent, ambiguous }
}

/**
 * Card changes from lastSent to the Mac board now. Cards listed in `hold`
 * (images not uploaded yet) are left as they are until a later run.
 */
export function cardChanges(state, mac, { hold = new Set() } = {}) {
  const changes = []
  const nextSent = new Map(state.lastSent)
  let mid = state.nextMid
  const baseRev = state.seq
  for (const [key, card] of mac) {
    if (hold.has(key)) continue
    const before = state.lastSent.get(key)
    if (!before) {
      const op = state.sentKeys.has(key) ? 'restore' : 'put'
      changes.push({ mid: mid++, op, kind: card.kind, id: card.id, baseRev, data: card.data })
    } else if (!sameCardData(before, card.data)) {
      const { set, unset } = diffFields(before, card.data)
      if (Object.keys(set).length || unset.length) {
        changes.push({ mid: mid++, op: 'patch', kind: card.kind, id: card.id, baseRev, set, unset })
      }
    }
    nextSent.set(key, card.data)
  }
  for (const [key] of state.lastSent) {
    if (mac.has(key) || hold.has(key)) continue
    const [kind, ...rest] = key.split(':')
    changes.push({ mid: mid++, op: 'delete', kind, id: rest.join(':'), baseRev })
    nextSent.delete(key)
  }
  return { changes, nextSent, nextMid: mid }
}

/**
 * Push one board card by card.
 *
 * @param {object} p
 * @param {(path: string, body: object) => Promise<object>} p.post  throws with .status/.code on HTTP errors
 * @param {object} p.snapshot  the board as Beta reads it (images uploaded)
 * @param {Set<string>} p.hold  card keys to leave for a later run
 * @param {boolean} p.macUnchanged  board file equals the last whole-board backup
 * When the first push finds ambiguous cards, nothing is saved here: the
 * caller keeps a whole-board side copy and calls `commit()` only after that
 * succeeds. If the side copy fails, the next run starts this board over, so
 * no Mac edit is marked as sent before it is somewhere on Beta.
 *
 * @returns {Promise<{ status: 'cards'|'skipped-deleted', canvasId: string, sent: number, ambiguous: string[], listed: boolean, commit?: () => Promise<void> }>}
 * @throws {CardSyncOff} when the account or server does not take card pushes
 */
/** POST to push-cards; "not on sync v2" and "no such route" become CardSyncOff. */
function cardPoster(post, cloudId, title) {
  return async (body) => {
    try {
      return await post('/api/sync/push-cards', { canvasId: cloudId, title, ...body })
    } catch (error) {
      if (error.status === 404 || (error.status === 409 && error.code === 'SYNC_V2_OFF')) throw new CardSyncOff(error.message)
      throw error
    }
  }
}

/** First card push of a board: ask the server what it has, then start the record. */
async function startBoard(call, cloudId, mac, macUnchanged) {
  const clientId = `mac-${randomUUID().slice(0, 8)}`
  const first = await call({ clientId, sinceSeq: 0 })
  if (first.status === 'skipped-deleted') return { skipped: first.canvasId }
  const boot = bootstrapLastSent(mac, first.records, macUnchanged)
  const state = { cloudId, clientId, seq: first.seq ?? 0, nextMid: 1, lastSent: boot.lastSent, sentKeys: new Set(boot.lastSent.keys()) }
  return { state, ambiguous: boot.ambiguous }
}

/** Send changes in batches. Returns how many went, or the id of a deleted project. */
async function sendBatches(call, state, changes) {
  let sent = 0
  let listed = false
  for (let i = 0; i < changes.length; i += MAX_CHANGES_PER_PUSH) {
    const batch = changes.slice(i, i + MAX_CHANGES_PER_PUSH)
    const result = await call({ clientId: state.clientId, sinceSeq: state.seq, mutations: batch })
    if (result.status === 'skipped-deleted') return { skipped: result.canvasId, sent, listed }
    state.seq = result.seq ?? state.seq
    listed = listed || result.listed === true
    sent += batch.length
  }
  return { sent, listed }
}

export async function pushBoardCards(vaultRoot, { cloudId, title, snapshot, hold = new Set(), macUnchanged = false, post }, ctx = {}) {
  const env = ctx.env || process.env
  const platform = ctx.platform || process.platform
  const call = cardPoster(post, cloudId, title)
  const mac = cardsOfSnapshot(snapshot)
  let state = await readCardState(vaultRoot, cloudId, env, platform)
  let ambiguous = []
  // Saves wait for the caller's side copy when the first push is ambiguous.
  let deferSaves = false
  const save = () => (deferSaves ? Promise.resolve() : writeCardState(vaultRoot, state, env, platform))
  if (!state) {
    const started = await startBoard(call, cloudId, mac, macUnchanged)
    if (started.skipped) return { status: 'skipped-deleted', canvasId: started.skipped, sent: 0, ambiguous, listed: false }
    ;({ state, ambiguous } = started)
    deferSaves = ambiguous.length > 0
    await save()
  }

  const { changes, nextSent, nextMid } = cardChanges(state, mac, { hold })
  if (changes.length) {
    // Reserve these change ids before sending. If a push lands but its answer
    // is lost, the retry gets fresh ids instead of being taken for a repeat.
    state.nextMid = nextMid
    await save()
  }
  const { sent, listed, skipped } = await sendBatches(call, state, changes)
  if (skipped) return { status: 'skipped-deleted', canvasId: skipped, sent, ambiguous, listed }
  state.lastSent = nextSent
  for (const key of nextSent.keys()) state.sentKeys.add(key)
  state.nextMid = nextMid
  await save()
  const result = { status: 'cards', canvasId: cloudId, sent, ambiguous, listed }
  if (deferSaves) result.commit = () => writeCardState(vaultRoot, state, env, platform)
  return result
}
