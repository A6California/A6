// The nightly backup itself: push changed vault boards (and their images)
// to A6 Beta. Beta decides create / update / side copy, so a board someone
// changed on Beta is never overwritten. Nothing on Beta is ever deleted and
// nothing from Beta is written into the vault.

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { canvasFile, vaultPaths } from '../lib/paths.js'
import { readJsonl } from '../vault/memory.js'
import { readAsset } from '../vault/assets.js'
import { betaOrigin, getAccessToken, isConnected, readCloudAuth } from './cloud-auth.js'
import { egressFetch } from '../runtime/outbound-egress.js'
import { CardSyncOff, pushBoardCards } from './card-push.js'
import { cardKey } from './card-diff.js'
import { readLocalBoards, readSyncState, writeSyncState } from './cloud-sync.js'

/** Beta's canvas only opens version 1 snapshots; the vault writes version 2. */
export const BETA_SNAPSHOT_VERSION = 1

/**
 * The vault document as Beta's canvas reads it: same shapes and pages, minus
 * the vault-only fields (title, rev, starred…). Beta ignores anything else and
 * shows an empty board for a version it does not know.
 */
export function toBetaSnapshot(doc) {
  return {
    version: BETA_SNAPSHOT_VERSION,
    shapes: doc?.shapes ?? {},
    pages: doc?.pages ?? { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
    currentPageId: doc?.currentPageId ?? 'page-1',
  }
}

export const NIGHTLY_HOUR = 3
export const NIGHTLY_MINUTE = 30
const ASSET_REF_RE = /a6-asset:\/\/([a-f0-9]{64})(\?[^"\\]*)?/g
const MIME_BY_EXT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' }

/**
 * The board's Em chat as Beta's panel shows it: plain user and assistant
 * turns from the vault thread file (one per board, keyed like the board).
 */
export async function readBoardChat(vaultRoot, cloudId) {
  const file = join(vaultPaths(vaultRoot).threads, `${String(cloudId).replace(/[^a-zA-Z0-9._:-]/g, '_')}.jsonl`)
  if (!existsSync(file)) return { messages: [], hash: null }
  const messages = (await readJsonl(file).catch(() => []))
    .filter((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content }))
  if (!messages.length) return { messages, hash: null }
  return { messages, hash: createHash('sha256').update(JSON.stringify(messages)).digest('hex') }
}

class PushError extends Error {
  constructor(message, status, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** YYYY-MM-DD in the machine's time zone. */
export function localDay(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Due once a day after 03:30 local; a Mac that was closed catches up on launch. */
export function isNightlyDue(state, now = new Date()) {
  if (state?.settings?.nightly === false) return false
  const minutes = now.getHours() * 60 + now.getMinutes()
  if (minutes < NIGHTLY_HOUR * 60 + NIGHTLY_MINUTE) return false
  const last = state?.lastRun?.at ? new Date(state.lastRun.at) : null
  return !last || localDay(last) !== localDay(now) || last.getHours() * 60 + last.getMinutes() < NIGHTLY_HOUR * 60 + NIGHTLY_MINUTE
}

async function post(fetchImpl, url, token, body) {
  const res = await egressFetch('cloud-backup', url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  }, { connected: Boolean(token), fetchImpl })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new PushError(data.error || `HTTP ${res.status}`, res.status, data.code)
  return data
}

/**
 * Cards whose images did not upload this run. They are held back so an
 * empty image never replaces the real one on Beta; a later run sends them.
 */
export function cardsWithMissingImages(doc, urls) {
  const hold = new Set()
  for (const [kind, items] of [['page', doc?.pages], ['shape', doc?.shapes]]) {
    for (const [id, data] of Object.entries(items ?? {})) {
      for (const match of JSON.stringify(data ?? null).matchAll(ASSET_REF_RE)) {
        if (!urls.get(match[1])) hold.add(cardKey(kind, id))
      }
    }
  }
  return hold
}

async function uploadAsset({ vaultRoot, hash, origin, token, fetchImpl }) {
  const asset = await readAsset(vaultRoot, hash)
  if (!asset) return null
  const mimeType = MIME_BY_EXT[extname(asset.abs).toLowerCase()]
  if (!mimeType) return null
  try {
    const result = await post(fetchImpl, `${origin}/api/sync/push-asset`, token, {
      sha256: hash,
      mimeType,
      data: asset.bytes.toString('base64'),
    })
    return result.url || null
  } catch (error) {
    // Too large or refused: the board still goes up, without that image.
    if (error.status === 413 || error.status === 415 || error.status === 400) return null
    throw error
  }
}

/** Upload the board's vault images (once each). Returns sha → Beta URL for those that went up. */
async function uploadBoardImages({ vaultRoot, text, state, counts, origin, token, fetchImpl }) {
  const urls = new Map()
  for (const sha of new Set([...text.matchAll(ASSET_REF_RE)].map((m) => m[1]))) {
    let url = state.assets[sha] || null
    if (!url) {
      url = await uploadAsset({ vaultRoot, hash: sha, origin, token, fetchImpl })
      if (url) {
        state.assets[sha] = url
        counts.images += 1
      }
    }
    if (url) urls.set(sha, url)
    else counts.imagesLeftOut += 1
  }
  return urls
}

/** Today's whole-board backup: created, updated, or a "(from Mac)" side copy. */
async function backUpWholeBoard({ board, last, hash, snapshot, origin, token, fetchImpl, now, state, counts, pushChat }) {
  const result = await post(fetchImpl, `${origin}/api/sync/push-board`, token, {
    canvasId: board.cloudId,
    snapshot,
    baseUpdatedAt: last?.cloudUpdatedAt || null,
    title: board.title,
  })
  const landed = result.status === 'created' || result.status === 'updated'
  state.boards[board.cloudId] = {
    localHash: hash,
    cloudUpdatedAt: landed ? result.updatedAt : (last?.cloudUpdatedAt || null),
    status: result.status,
    landedAs: result.canvasId,
    listed: result.listed === true,
    format: BETA_SNAPSHOT_VERSION,
    pageId: snapshot.currentPageId,
    chatHash: last?.chatHash || null,
    pushedAt: now().toISOString(),
  }
  if (landed || result.status === 'side-copy') {
    if (await pushChat(board, result.canvasId, snapshot.currentPageId)) counts.chats += 1
  }
  if (result.status === 'created') counts.created += 1
  else if (result.status === 'updated') counts.updated += 1
  else if (result.status === 'side-copy') counts.sideCopies += 1
  else counts.skipped += 1
}

/** The sync record for a board that went up card by card. */
function cardBackupRecord({ board, last, hash, snapshot, cards, now }) {
  return {
    localHash: hash,
    cloudUpdatedAt: last?.cloudUpdatedAt || null,
    status: 'cards',
    landedAs: board.cloudId,
    listed: cards.listed || last?.listed === true || !board.cloudId.startsWith('project-'),
    format: BETA_SNAPSHOT_VERSION,
    pageId: snapshot.currentPageId,
    chatHash: last?.chatHash || null,
    pushedAt: now().toISOString(),
  }
}

/**
 * Back up one board card by card (sync v2). Returns { outcome, commit }:
 * - 'done': handled; the board record and counts are updated
 * - 'side-copy': first card push could not tell whose edits differ, so
 *   the caller keeps one whole-board side copy as before, then calls
 *   commit() to save the card record (never before the copy is on Beta)
 * - 'off': this account or server does not take card pushes
 */
async function backUpByCards(vaultRoot, { board, last, hash, text, urls, snapshot, origin, token, fetchImpl, now, state, counts, pushChat }, ctx) {
  const hold = cardsWithMissingImages(JSON.parse(text), urls)
  let cards
  try {
    cards = await pushBoardCards(vaultRoot, {
      cloudId: board.cloudId,
      title: board.title,
      snapshot,
      hold,
      macUnchanged: Boolean(last && last.localHash === hash),
      post: (path, body) => post(fetchImpl, `${origin}${path}`, token, body),
    }, ctx)
  } catch (error) {
    if (error instanceof CardSyncOff) return { outcome: 'off' }
    throw error
  }
  if (cards.status === 'skipped-deleted') {
    state.boards[board.cloudId] = { ...(last || {}), localHash: hash, status: 'skipped-deleted', pushedAt: now().toISOString() }
    counts.skipped += 1
    return { outcome: 'done' }
  }
  if (cards.ambiguous.length > 0) {
    // The side copy carries the whole board. A card whose image did not
    // upload would go with an empty image, so wait for the next backup.
    if (hold.size > 0) throw new Error('An image did not upload; this board waits for the next backup')
    return { outcome: 'side-copy', commit: cards.commit }
  }
  state.boards[board.cloudId] = cardBackupRecord({ board, last, hash, snapshot, cards, now })
  if (await pushChat(board, board.cloudId, snapshot.currentPageId)) counts.chats += 1
  if (cards.sent > 0) counts.updated += 1
  else counts.unchanged += 1
  return { outcome: 'done' }
}

/**
 * @returns {Promise<{ ok: boolean, lastRun: object }>}
 */
export async function runCloudSync(vaultRoot, { fetchImpl = globalThis.fetch, now = () => new Date(), reason = 'manual', onProgress = () => {} } = {}, ctx = {}) {
  const env = ctx.env || process.env
  const auth = await readCloudAuth(vaultRoot, ctx)
  const state = await readSyncState(vaultRoot, env, ctx.platform)
  const counts = { created: 0, updated: 0, sideCopies: 0, skipped: 0, unchanged: 0, images: 0, imagesLeftOut: 0, chats: 0 }
  const errors = []
  const save = () => writeSyncState(vaultRoot, state, env, ctx.platform)
  const finish = async (ok) => {
    state.lastRun = { at: now().toISOString(), reason, ok, ...counts, errors: errors.length, firstError: errors[0] || null }
    await save()
    return { ok, lastRun: state.lastRun }
  }
  if (!isConnected(auth)) {
    errors.push('Not connected to A6 Beta')
    return finish(false)
  }

  let token
  try {
    token = await getAccessToken(vaultRoot, { fetchImpl }, ctx)
  } catch (error) {
    errors.push(`Sign-in expired: ${error.message}. Connect again in Settings.`)
    return finish(false)
  }
  const origin = betaOrigin(env)

  // Decide what goes up before sending anything, so progress has a real total.
  const toSend = []
  for (const board of await readLocalBoards(vaultRoot, ctx)) {
    const last = state.boards[board.cloudId]
    // A board that landed as a Beta project is sent again until Beta confirms
    // it has a sidebar entry; an open Beta tab could have dropped it. Boards
    // sent in an older format are sent again once too.
    const needsListing = Boolean(last?.landedAs?.startsWith('project-') && !last.listed)
    const oldFormat = Boolean(last && last.format !== BETA_SNAPSHOT_VERSION)
    const chat = await readBoardChat(vaultRoot, board.cloudId)
    const boardUnchanged = Boolean(last && last.localHash === board.hash && !needsListing && !oldFormat)
    // A board that is already up but whose Em chat grew sends only the chat.
    const chatChanged = Boolean(chat.hash && chat.hash !== last?.chatHash)
    const landedOk = ['created', 'updated', 'side-copy', 'cards'].includes(last?.status)
    if (boardUnchanged && !(chatChanged && landedOk)) counts.unchanged += 1
    else toSend.push({ ...board, chat, chatOnly: boardUnchanged })
  }

  // The chat goes wherever the board landed (Beta's own board or the side
  // copy). Beta keeps a chat someone continued there. A chat that cannot go
  // up never stops the board backup; it is tried again next run.
  async function pushChat(board, landedAs, pageId) {
    const record = state.boards[board.cloudId]
    if (!board.chat?.hash || !landedAs || board.chat.hash === record?.chatHash) return false
    try {
      const result = await post(fetchImpl, `${origin}/api/sync/push-conversation`, token, {
        canvasId: landedAs,
        pageId: pageId || 'page-1',
        messages: board.chat.messages,
      })
      record.chatHash = board.chat.hash
      return result.status === 'written'
    } catch (error) {
      if (error.status === 401) throw error
      return false
    }
  }

  // Card-by-card push (sync v2) until the server says this account is not on it.
  let cardSync = true
  for (const [index, board] of toSend.entries()) {
    const last = state.boards[board.cloudId]
    onProgress({ done: index, total: toSend.length, current: board.title })
    try {
      if (board.chatOnly) {
        if (await pushChat(board, last.landedAs, last.pageId)) counts.chats += 1
        await save()
        continue
      }
      // Re-read: the board may have changed since the listing; push what is on disk now.
      const text = await readFile(canvasFile(vaultRoot, board.kind, board.localId), 'utf8')
      const hash = createHash('sha256').update(text).digest('hex')
      const urls = await uploadBoardImages({ vaultRoot, text, state, counts, origin, token, fetchImpl })
      const snapshot = toBetaSnapshot(JSON.parse(text.replace(ASSET_REF_RE, (_, sha) => urls.get(sha) || '')))
      const job = { board, last, hash, text, urls, snapshot, origin, token, fetchImpl, now, state, counts, pushChat }
      const { outcome, commit } = cardSync ? await backUpByCards(vaultRoot, job, ctx) : { outcome: 'off' }
      if (outcome === 'off') cardSync = false
      if (outcome !== 'done') await backUpWholeBoard(job)
      if (commit) await commit()
      await save()
    } catch (error) {
      // Signed out or backups switched off on Beta: say so once and stop.
      if (error.status === 404) {
        errors.push('A6 Beta is not taking backups yet.')
        break
      }
      if (error.status === 401) {
        errors.push('Sign-in expired. Connect again.')
        break
      }
      errors.push(`${board.title}: ${error.message}`)
      if (error.status === 403) break
    }
  }
  if (toSend.length) onProgress({ done: toSend.length, total: toSend.length, current: null })
  return finish(errors.length === 0)
}
