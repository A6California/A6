import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * One job runner per vault. Two `a6 serve` processes (or the Mac app plus a
 * checkout serve) on the same vault share one app-data folder; only the
 * process holding this lease runs background jobs. The other stays in
 * standby and takes over if the holder exits or stops renewing.
 *
 * The lease is a small JSON file in app-data (never the vault). It is taken
 * with an exclusive create, renewed on every runner loop, and released on
 * close. A holder whose pid is gone, or who has not renewed within `ttlMs`,
 * can be replaced.
 */

export const LEASE_FILE = 'jobs.lease'
export const LEASE_TTL_MS = 30_000

function defaultIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

export function createJobLease({
  root,
  ttlMs = LEASE_TTL_MS,
  now = Date.now,
  pid = process.pid,
  isAlive = defaultIsAlive,
} = {}) {
  const file = join(root, LEASE_FILE)
  const holder = `${pid}:${randomUUID()}`
  // Once handed back, a renew still in flight must not write the file again:
  // the closing process would leave a lease behind (and a folder it can't delete).
  let released = false
  let renewing = null

  async function read() {
    try {
      return JSON.parse(await readFile(file, 'utf8'))
    } catch {
      return null
    }
  }

  const body = () => `${JSON.stringify({ holder, pid, renewedAt: now() })}\n`

  function replaceable(lease) {
    if (!lease?.holder) return true
    if (lease.holder === holder) return true
    if (!isAlive(Number(lease.pid))) return true
    return now() - Number(lease.renewedAt || 0) > ttlMs
  }

  async function overwrite() {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, body())
    await rename(tmp, file)
  }

  return {
    file,
    holder,

    /** Take the lease if it is free, ours, stale, or held by a dead process. */
    async acquire() {
      released = false
      await mkdir(root, { recursive: true })
      try {
        await writeFile(file, body(), { flag: 'wx' })
        return true
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
      if (!replaceable(await read())) return false
      await overwrite()
      // Two standbys can race a takeover; the last rename wins, and the loser
      // sees someone else's holder here.
      return (await read())?.holder === holder
    },

    /** Still ours? Refresh it. Lost (someone took over)? Report false. */
    async renew() {
      renewing = (async () => {
        const lease = await read()
        if (released || lease?.holder !== holder) return false
        await overwrite()
        return true
      })()
      try {
        return await renewing
      } finally {
        renewing = null
      }
    },

    /** Hand the lease back, after any renew in flight has written. */
    async release() {
      released = true
      await renewing?.catch(() => {})
      const lease = await read()
      if (lease?.holder === holder) await rm(file, { force: true })
    },

    read,
  }
}
