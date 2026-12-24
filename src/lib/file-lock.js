import { open, rm, stat } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

/**
 * One holder at a time across processes, by a lock file.
 *
 * The desktop app and `a6 serve` can run on the same vault at once. Work that
 * only one of them may do at a time (renewing a token that works once) runs
 * inside `withFileLock`. The lock is a file opened with "must not exist": the
 * process that creates it holds the lock, and removes it when done.
 *
 * A process that dies leaves its lock behind. A lock older than `staleMs` is
 * taken to be abandoned and is removed. `staleMs` must be longer than the
 * work can take.
 *
 * Throws an error with `code: 'ELOCKED'` when the lock is still held after
 * `waitMs`.
 */
export async function withFileLock(lockPath, work, { staleMs = 60_000, waitMs = 40_000, pollMs = 50 } = {}) {
  await acquire(lockPath, { staleMs, waitMs, pollMs })
  try {
    return await work()
  } finally {
    await rm(lockPath, { force: true })
  }
}

async function acquire(lockPath, { staleMs, waitMs, pollMs }) {
  const giveUpAt = Date.now() + waitMs
  for (;;) {
    if (await tryCreate(lockPath)) return
    if (await isAbandoned(lockPath, staleMs)) {
      await rm(lockPath, { force: true })
      continue
    }
    if (Date.now() >= giveUpAt) {
      const error = new Error(`Another A6 process still holds ${lockPath}`)
      error.code = 'ELOCKED'
      throw error
    }
    await sleep(pollMs)
  }
}

async function tryCreate(lockPath) {
  try {
    const handle = await open(lockPath, 'wx', 0o600)
    await handle.writeFile(String(process.pid))
    await handle.close()
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
}

async function isAbandoned(lockPath, staleMs) {
  try {
    return Date.now() - (await stat(lockPath)).mtimeMs > staleMs
  } catch {
    // Released between the failed create and this look: just try again.
    return false
  }
}
