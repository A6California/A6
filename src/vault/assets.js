import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile } from '../lib/atomic-write.js'
import { vaultPaths } from '../lib/paths.js'
import { withoutSyncConflicts } from '../lib/sync-folder.js'

const EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
}

export function hashBytes(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

export function assetHref(hash) {
  return `a6-asset://${hash}`
}

export function parseAssetHref(src) {
  if (typeof src !== 'string' || !src.startsWith('a6-asset://')) return null
  return src.slice('a6-asset://'.length).split('?')[0]
}

export async function putAsset(vaultRoot, buffer, mime = 'image/png') {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  const hash = hashBytes(bytes)
  const ext = Object.hasOwn(EXT, mime) ? EXT[mime] : 'bin'
  const relpath = `assets/${hash}.${ext}`
  const abs = join(vaultPaths(vaultRoot).assets, `${hash}.${ext}`)
  const reused = existsSync(abs)
  if (!reused) {
    await atomicWriteFile(abs, bytes, { keepBak: false })
  }
  return { hash, mime, bytes: bytes.length, relpath, href: assetHref(hash), reused }
}

export async function listAssetFiles(vaultRoot) {
  const dir = vaultPaths(vaultRoot).assets
  if (!existsSync(dir)) return []
  const names = await readdir(dir)
  return withoutSyncConflicts(names).filter((n) => !n.startsWith('.') && !n.endsWith('.tmp') && !n.endsWith('.bak'))
}

export function collectAssetHashesFromSnapshot(snapshot) {
  const hashes = new Set()
  for (const shape of Object.values(snapshot?.shapes ?? {})) {
    const hash = parseAssetHref(shape?.props?.src)
    if (hash) hashes.add(hash)
  }
  return hashes
}

/** Assets are named by the sha256 of their bytes; nothing else in the folder is served. */
export function isAssetHash(hash) {
  return typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)
}

export async function readAsset(vaultRoot, asked) {
  // Older boards may name a picture with its extension (`<hash>.png`); the hash is what is looked up.
  const hash = String(asked ?? '').replace(/\.[a-z0-9]{1,5}$/i, '')
  if (!isAssetHash(hash)) return null
  const files = await listAssetFiles(vaultRoot)
  const name = files.find((n) => n.startsWith(hash + '.') || n === hash)
  if (!name) return null
  const abs = join(vaultPaths(vaultRoot).assets, name)
  return { abs, bytes: await readFile(abs) }
}

export async function removeAssetFile(vaultRoot, filename) {
  await rm(join(vaultPaths(vaultRoot).assets, filename), { force: true })
}
