import { existsSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteJson } from '../lib/atomic-write.js'
import { appDataPaths } from '../lib/paths.js'
import { saveCanvas } from '../storage/store.js'

/** IndexedDB write-behind analogue for tests and a future browser client. */
export async function enqueuePending(vaultRoot, mutation, ctx = {}) {
  const dir = appDataPaths(vaultRoot, ctx.env, ctx.platform).pending
  const pendingId = mutation.pendingId || `p-${Date.now()}`
  await atomicWriteJson(join(dir, `${pendingId}.json`), { ...mutation, pendingId }, { keepBak: false })
  return pendingId
}

export async function replayPending(vaultRoot, ctx = {}) {
  const dir = appDataPaths(vaultRoot, ctx.env, ctx.platform).pending
  if (!existsSync(dir)) return []
  const names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort()
  const replayed = []
  const failed = []
  for (const name of names) {
    const abs = join(dir, name)
    try {
      const mutation = JSON.parse(await readFile(abs, 'utf8'))
      await saveCanvas(vaultRoot, mutation, ctx)
      await rm(abs, { force: true })
      replayed.push(mutation.pendingId || mutation.id)
    } catch (error) {
      failed.push({ name, error: error.message })
    }
  }
  return { replayed, failed }
}
