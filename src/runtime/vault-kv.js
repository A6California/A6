import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile, atomicWriteJson } from '../lib/atomic-write.js'
import { appDataPaths, canvasFile, vaultPaths } from '../lib/paths.js'
import { parseProductCanvasId } from '../lib/canvas-id.js'
import { reindexMemory } from '../storage/store.js'
import { listMemory, readJsonl, writeJsonl } from '../vault/memory.js'
import { readVaultSchedules, writeVaultSchedules } from '../vault/schedules.js'

function safeKey(key) {
  return String(key).replace(/[^a-zA-Z0-9._:-]/g, '_')
}

/**
 * A fact row the person wrote into memory/facts.jsonl by hand (or via
 * `POST /api/memory`) may carry only `text`. The runtime always stamps a
 * source, so a row without one is the person's own words.
 */
function normalizeVaultFact(row) {
  const content = row.content ?? row.text
  return {
    ...row,
    ...(content != null ? { content } : {}),
    type: row.type || 'identity',
    source: row.source || 'user',
  }
}

function surfaceIdFromKey(key) {
  return String(key).split(':').slice(2).join(':') || 'default'
}

async function rehydrateSurface(vaultRoot, surfaceId) {
  const thread = join(vaultPaths(vaultRoot).threads, `${safeKey(surfaceId)}.jsonl`)
  const conversation = existsSync(thread)
    ? (await readJsonl(thread)).map(({ _line, ...row }) => row)
    : []
  const episodes = (await listMemory(vaultRoot, 'episodes'))
    .filter((row) => row.surfaceId === surfaceId)
    .map(({ kind, _line, ...row }) => row)
  if (!conversation.length && !episodes.length) return null
  return {
    surfaceId,
    conversation,
    episodes,
    canvasSnapshot: null,
    meta: {},
    lastUpdated: null,
  }
}

async function syncSurfaceToVault(vaultRoot, surfaceId, surface, ctx) {
  const thread = join(vaultPaths(vaultRoot).threads, `${safeKey(surfaceId)}.jsonl`)
  const messages = Array.isArray(surface?.conversation) ? surface.conversation : []
  await writeJsonl(thread, messages)
  if (Array.isArray(surface?.episodes) && surface.episodes.length) {
    const existing = await listMemory(vaultRoot, 'episodes')
    const byId = new Map(existing.map((row) => [row.id, row]))
    for (const episode of surface.episodes) {
      if (episode?.id) byId.set(episode.id, { ...episode, surfaceId })
    }
    await writeJsonl(vaultPaths(vaultRoot).episodes, [...byId.values()].map(({ kind, _line, ...row }) => row))
  }
}

/**
 * Keys mirrored into (or read from) vault files. The vault is authoritative for
 * these, so a hosted-style TTL (`ex`) never expires them locally.
 */
const VAULT_BACKED_PREFIXES = ['surface:', 'user-facts:', 'user-portrait:']

function isVaultBacked(key) {
  const k = String(key)
  return VAULT_BACKED_PREFIXES.some((prefix) => k.startsWith(prefix))
}

/**
 * The shared recipe store keeps one document per user under `recipes:<userId>`:
 * enrollments, custom recipes and drafts (what the person asked for) next to
 * `runs` (what already ran). Locally the first three live in the vault at
 * `.a6/schedules.json`; `runs` stays in app-data. The index set
 * `recipes:users` always includes `local` while the vault holds a schedule,
 * so a rebuilt app-data folder still finds it.
 */
const LOCAL_RECIPE_STATE_KEY = 'recipes:local'
const RECIPE_USER_INDEX_KEY = 'recipes:users'
const LOCAL_USER = 'local'

/**
 * `canvas:local:<surfaceId>` reads the board's vault file (read-only). The
 * shared recipe code looks here for the card it placed earlier, so a second
 * run on the same day updates that card (behind the inline Apply) instead of
 * stacking a new one on top of it.
 */
const LOCAL_CANVAS_PREFIX = 'canvas:local:'

async function readVaultCanvasFile(vaultRoot, surfaceId) {
  const { kind, id } = parseProductCanvasId(surfaceId)
  try {
    // canvasFile refuses an id that carries a path.
    const file = canvasFile(vaultRoot, kind, id)
    if (!existsSync(file)) return null
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

function recipeIntent(value = {}) {
  const list = (v) => (Array.isArray(v) ? v : [])
  return { enrollments: list(value.enrollments), userRecipes: list(value.userRecipes), drafts: list(value.drafts) }
}

const intentHash = (intent) => JSON.stringify(recipeIntent(intent))

/** Per run key, keep whichever write is newer (markRecipeRun stamps updatedAt). */
function mergeRuns(stored = {}, incoming = {}) {
  const out = { ...(stored || {}) }
  for (const [key, run] of Object.entries(incoming || {})) {
    const prev = out[key]
    if (!prev || String(run?.updatedAt || '') >= String(prev?.updatedAt || '')) out[key] = run
  }
  return out
}

async function readVaultIntent(vaultRoot) {
  try {
    return await readVaultSchedules(vaultRoot)
  } catch {
    // Unreadable (a half-finished hand edit): nothing runs, nothing overwrites it.
    return { exists: false, unreadable: true, enrollments: [], userRecipes: [], drafts: [] }
  }
}

/**
 * Per-key async mutex around read-modify-write ops (incr, list and set ops,
 * `set nx`). Module-level, keyed by the on-disk file, so every adapter made in
 * this process shares it (the runtime builds a fresh adapter per request).
 *
 * In-process only. Cross-process safety comes from the one-listener-per-vault
 * rule (one `a6 serve` / A6.app per vault); the job runner PR adds a lease file
 * so a second process cannot run jobs against the same app-data.
 */
const keyLocks = new Map()

async function withKeyLock(lockId, fn) {
  const prev = keyLocks.get(lockId) || Promise.resolve()
  let release
  const current = new Promise((resolve) => {
    release = resolve
  })
  const tail = prev.then(() => current)
  keyLocks.set(lockId, tail)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (keyLocks.get(lockId) === tail) keyLocks.delete(lockId)
  }
}

function expiryFromOptions(opts, now) {
  if (opts.ex != null) return now + Number(opts.ex) * 1000
  if (opts.px != null) return now + Number(opts.px)
  if (opts.exat != null) return Number(opts.exat) * 1000
  if (opts.pxat != null) return Number(opts.pxat)
  return null
}

function wrongType(key) {
  return new Error(`WRONGTYPE Operation against a key holding the wrong kind of value (${key})`)
}

/** Redis LRANGE / LTRIM index rules (inclusive stop, negatives count from the end). */
function rangeBounds(length, start, stop) {
  let from = Number(start) || 0
  let to = Number(stop)
  if (!Number.isFinite(to)) to = -1
  if (from < 0) from = Math.max(length + from, 0)
  if (to < 0) to = length + to
  if (to >= length) to = length - 1
  if (from > to || from >= length) return [0, 0]
  return [from, to + 1]
}

function memberId(member) {
  return typeof member === 'string' ? `s:${member}` : `j:${JSON.stringify(member)}`
}

/**
 * Local stand-in for the Vercel KV / Upstash client the shared agent code uses.
 *
 * Layout (unchanged from earlier builds, so existing app-data keeps working):
 *   <app-data>/kv/<safeKey>.json        — the value as JSON (lists and sets are arrays)
 *   <app-data>/kv/.ttl/<safeKey>        — expiry in epoch ms, only for keys set with ex/px/expire
 *
 * Expired keys read as missing and are deleted lazily on access, or by
 * `sweepExpired()` (no background timer). A key with no `.ttl` file never expires.
 */
export function createVaultKv(vaultRoot, ctx = {}) {
  const dir = join(appDataPaths(vaultRoot, ctx.env, ctx.platform).root, 'kv')
  const ttlDir = join(dir, '.ttl')

  const valueFileForId = (id) => join(dir, `${id}.json`)
  const ttlFileForId = (id) => join(ttlDir, id)

  async function readExpiryById(id) {
    const file = ttlFileForId(id)
    if (!existsSync(file)) return null
    const ms = Number(String(await readFile(file, 'utf8').catch(() => '')).trim())
    return Number.isFinite(ms) && ms > 0 ? ms : null
  }

  async function isExpiredById(id, now = Date.now()) {
    const expiresAt = await readExpiryById(id)
    return expiresAt != null && expiresAt <= now
  }

  async function purgeById(id) {
    const file = valueFileForId(id)
    await rm(file, { force: true })
    await rm(`${file}.bak`, { force: true })
    await rm(ttlFileForId(id), { force: true })
  }

  async function writeExpiryById(id, expiresAt) {
    await atomicWriteFile(ttlFileForId(id), `${Math.floor(expiresAt)}\n`, { keepBak: false })
  }

  async function clearExpiryById(id) {
    await rm(ttlFileForId(id), { force: true })
  }

  /** Stored value, or undefined when missing or expired. Does not delete. */
  async function readStored(key) {
    const id = safeKey(key)
    const file = valueFileForId(id)
    if (!existsSync(file)) return undefined
    if (await isExpiredById(id)) return undefined
    return JSON.parse(await readFile(file, 'utf8'))
  }

  /** Same as readStored but purges an expired key. Call only while holding the key lock. */
  async function readStoredLocked(key) {
    const id = safeKey(key)
    const file = valueFileForId(id)
    if (!existsSync(file)) return undefined
    if (await isExpiredById(id)) {
      await purgeById(id)
      return undefined
    }
    return JSON.parse(await readFile(file, 'utf8'))
  }

  /** Write a value and keep whatever TTL the key already has (Redis list/incr semantics). */
  async function writeStored(key, value) {
    await mkdir(dir, { recursive: true })
    await atomicWriteJson(valueFileForId(safeKey(key)), value)
  }

  async function readArrayLocked(key) {
    const current = await readStoredLocked(key)
    if (current === undefined || current === null) return { list: [], existed: false }
    if (!Array.isArray(current)) throw wrongType(key)
    return { list: current, existed: true }
  }

  async function saveOrDropList(key, list) {
    if (list.length) await writeStored(key, list)
    else await purgeById(safeKey(key))
  }

  const locked = (key, fn) => withKeyLock(valueFileForId(safeKey(key)), fn)

  async function incrby(key, by) {
    return locked(key, async () => {
      const current = await readStoredLocked(key)
      const base = current === undefined || current === null ? 0 : Number(current)
      if (!Number.isInteger(base)) throw new Error(`ERR value is not an integer or out of range (${key})`)
      const next = base + Number(by)
      await writeStored(key, next)
      return next
    })
  }

  function readVaultCanvas(key) {
    return readVaultCanvasFile(vaultRoot, String(key).slice(LOCAL_CANVAS_PREFIX.length))
  }

  /** What this adapter last read from the vault, per key, to spot stale write-backs. */
  const intentSeen = new Map()

  async function readRecipeState(key) {
    const stored = await locked(key, () => readStoredLocked(key))
    const intent = await readVaultIntent(vaultRoot)
    intentSeen.set(key, intentHash(intent))
    if (!intent.exists && (stored === undefined || stored === null)) return null
    return {
      userId: LOCAL_USER,
      ...recipeIntent(intent),
      runs: stored?.runs && typeof stored.runs === 'object' ? stored.runs : {},
      updatedAt: stored?.updatedAt || null,
    }
  }

  /**
   * Split the shared document: intent to the vault, runs to app-data.
   *
   * The shared store reads the whole document, changes one part and writes it
   * all back. A write whose intent equals what this adapter last read changed
   * only runs, so the vault file is left alone; otherwise a run marked in the
   * background could put back a schedule the person just turned off.
   */
  async function writeRecipeState(key, value) {
    return locked(key, async () => {
      const incoming = recipeIntent(value || {})
      const hash = intentHash(incoming)
      const current = await readVaultSchedules(vaultRoot)
      if (hash !== intentSeen.get(key) && hash !== intentHash(current)) {
        await writeVaultSchedules(vaultRoot, incoming)
      }
      intentSeen.set(key, hash)
      const stored = await readStoredLocked(key)
      await mkdir(dir, { recursive: true })
      await atomicWriteJson(valueFileForId(safeKey(key)), {
        userId: LOCAL_USER,
        runs: mergeRuns(stored?.runs, value?.runs),
        updatedAt: value?.updatedAt || new Date().toISOString(),
      })
      await clearExpiryById(safeKey(key))
      return 'OK'
    })
  }

  return {
    async get(key) {
      if (String(key).startsWith('user-facts:')) {
        const facts = await listMemory(vaultRoot, 'facts')
        return facts.map(({ kind, _line, ...row }) => normalizeVaultFact(row))
      }
      if (String(key).startsWith('user-portrait:')) {
        const identity = await listMemory(vaultRoot, 'identity')
        const row = identity[0]
        if (!row) return null
        const { kind, id, ...rest } = row
        return Object.keys(rest).length ? rest : null
      }
      if (String(key) === LOCAL_RECIPE_STATE_KEY) return readRecipeState(key)
      if (String(key).startsWith(LOCAL_CANVAS_PREFIX)) return readVaultCanvas(key)
      const id = safeKey(key)
      const file = valueFileForId(id)
      if (existsSync(file)) {
        if (!(await isExpiredById(id))) return JSON.parse(await readFile(file, 'utf8'))
        await locked(key, () => readStoredLocked(key))
      }
      if (String(key).startsWith('surface:')) {
        return rehydrateSurface(vaultRoot, surfaceIdFromKey(key))
      }
      return null
    },

    /**
     * Upstash `set`: returns 'OK', or null when `nx` / `xx` blocks the write.
     * Options: nx, xx, ex (s), px (ms), exat (s), pxat (ms), keepTtl. A plain set clears any TTL.
     */
    async set(key, value, opts = {}) {
      const options = opts && typeof opts === 'object' ? opts : {}
      if (String(key) === LOCAL_RECIPE_STATE_KEY) return writeRecipeState(key, value)
      return locked(key, async () => {
        const now = Date.now()
        if (options.nx || options.xx) {
          const exists = (await readStoredLocked(key)) !== undefined
          if (options.nx && exists) return null
          if (options.xx && !exists) return null
        }
        const id = safeKey(key)
        await mkdir(dir, { recursive: true })
        await atomicWriteJson(valueFileForId(id), value)
        const expiresAt = isVaultBacked(key) ? null : expiryFromOptions(options, now)
        if (expiresAt != null) await writeExpiryById(id, expiresAt)
        else if (!options.keepTtl) await clearExpiryById(id)
        if (String(key).startsWith('surface:')) {
          await syncSurfaceToVault(vaultRoot, surfaceIdFromKey(key), value, ctx)
        }
        if (String(key).startsWith('user-facts:')) {
          const rows = Array.isArray(value) ? value : []
          await writeJsonl(vaultPaths(vaultRoot).facts, rows)
          await reindexMemory(vaultRoot, ctx)
        }
        if (String(key).startsWith('user-portrait:')) {
          await atomicWriteJson(vaultPaths(vaultRoot).identity, value)
        }
        return 'OK'
      })
    },

    /** Returns how many of the keys existed. Never touches vault files. */
    async del(...keys) {
      let removed = 0
      for (const key of keys.flat()) {
        removed += await locked(key, async () => {
          const existed = (await readStoredLocked(key)) !== undefined
          await purgeById(safeKey(key))
          return existed ? 1 : 0
        })
      }
      return removed
    },

    async exists(...keys) {
      let count = 0
      for (const key of keys.flat()) {
        if ((await readStored(key)) !== undefined) count += 1
      }
      return count
    },

    async incr(key) {
      return incrby(key, 1)
    },

    async incrby(key, by) {
      return incrby(key, by)
    },

    /** Returns 1 when the key exists (TTL set), 0 when it does not. */
    async expire(key, seconds) {
      return locked(key, async () => {
        if ((await readStoredLocked(key)) === undefined) return 0
        const id = safeKey(key)
        if (Number(seconds) <= 0) {
          await purgeById(id)
          return 1
        }
        if (!isVaultBacked(key)) await writeExpiryById(id, Date.now() + Number(seconds) * 1000)
        return 1
      })
    },

    /** Seconds left; -1 when the key has no TTL, -2 when it is missing. */
    async ttl(key) {
      if ((await readStored(key)) === undefined) return -2
      const expiresAt = await readExpiryById(safeKey(key))
      if (expiresAt == null) return -1
      return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
    },

    /** Returns the new length. `lpush(k, a, b)` leaves [b, a, …] like Redis. */
    async lpush(key, ...values) {
      return locked(key, async () => {
        const { list } = await readArrayLocked(key)
        for (const value of values) list.unshift(value)
        await writeStored(key, list)
        return list.length
      })
    },

    /** Returns the new length. */
    async rpush(key, ...values) {
      return locked(key, async () => {
        const { list } = await readArrayLocked(key)
        list.push(...values)
        await writeStored(key, list)
        return list.length
      })
    },

    /** Head value or null; with `count`, an array or null. An emptied list is deleted. */
    async lpop(key, count) {
      return locked(key, async () => {
        const { list } = await readArrayLocked(key)
        if (!list.length) return null
        const taken = count == null ? list.shift() : list.splice(0, Math.max(0, Number(count)))
        await saveOrDropList(key, list)
        return taken
      })
    },

    async lrange(key, start, stop) {
      const current = await readStored(key)
      if (current === undefined || current === null) return []
      if (!Array.isArray(current)) throw wrongType(key)
      const [from, to] = rangeBounds(current.length, start, stop)
      return current.slice(from, to)
    },

    async llen(key) {
      const current = await readStored(key)
      if (current === undefined || current === null) return 0
      if (!Array.isArray(current)) throw wrongType(key)
      return current.length
    },

    /** Keep only [start, stop] (inclusive). Returns 'OK'. */
    async ltrim(key, start, stop) {
      return locked(key, async () => {
        const { list, existed } = await readArrayLocked(key)
        if (!existed) return 'OK'
        const [from, to] = rangeBounds(list.length, start, stop)
        await saveOrDropList(key, list.slice(from, to))
        return 'OK'
      })
    },

    /** Returns how many members were new. */
    async sadd(key, ...members) {
      return locked(key, async () => {
        const { list } = await readArrayLocked(key)
        const seen = new Set(list.map(memberId))
        let added = 0
        for (const member of members) {
          const mid = memberId(member)
          if (seen.has(mid)) continue
          seen.add(mid)
          list.push(member)
          added += 1
        }
        if (added) await writeStored(key, list)
        return added
      })
    },

    /** Returns how many members were removed. An emptied set is deleted. */
    async srem(key, ...members) {
      return locked(key, async () => {
        const { list, existed } = await readArrayLocked(key)
        if (!existed) return 0
        const drop = new Set(members.map(memberId))
        const kept = list.filter((member) => !drop.has(memberId(member)))
        const removed = list.length - kept.length
        if (removed) await saveOrDropList(key, kept)
        return removed
      })
    },

    async smembers(key) {
      const current = await readStored(key)
      if (current !== undefined && current !== null && !Array.isArray(current)) throw wrongType(key)
      const members = [...(current || [])]
      if (String(key) === RECIPE_USER_INDEX_KEY && !members.includes(LOCAL_USER)) {
        const intent = await readVaultIntent(vaultRoot)
        if (intent.enrollments.length || intent.userRecipes.length) members.push(LOCAL_USER)
      }
      return members
    },

    async sismember(key, member) {
      const members = await this.smembers(key)
      const mid = memberId(member)
      return members.some((item) => memberId(item) === mid) ? 1 : 0
    },

    /**
     * Keys matching `prefix*` (or one exact key), skipping expired ones.
     * Only a trailing `*` is supported. Returns the on-disk ids, which equal
     * the keys for the plain ASCII keys the job code writes. Local-only, for
     * the job runner's launch catch-up and delivery scans.
     */
    async keys(pattern = '*') {
      if (!existsSync(dir)) return []
      const text = String(pattern)
      const prefix = text.endsWith('*') ? safeKey(text.slice(0, -1)) : null
      const exact = prefix == null ? safeKey(text) : null
      const out = []
      for (const name of await readdir(dir)) {
        if (!name.endsWith('.json')) continue
        const id = name.slice(0, -'.json'.length)
        if (prefix != null ? !id.startsWith(prefix) : id !== exact) continue
        if (await isExpiredById(id)) continue
        out.push(id)
      }
      return out.sort()
    },

    /**
     * Delete every expired key now. Local-only helper (not on Upstash) for the
     * job runner to call on launch; nothing schedules it. Returns keys removed.
     */
    async sweepExpired(now = Date.now()) {
      if (!existsSync(ttlDir)) return 0
      let removed = 0
      for (const id of await readdir(ttlDir)) {
        if (id.endsWith('.tmp')) continue
        removed += await withKeyLock(valueFileForId(id), async () => {
          if (!(await isExpiredById(id, now))) return 0
          await purgeById(id)
          return 1
        })
      }
      return removed
    },
  }
}
