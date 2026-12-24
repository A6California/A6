import { listMemory, appendMemory } from '../vault/memory.js'
import { parseAssetHref } from '../vault/assets.js'

export const PROFILE_DEFAULT_NAME = 'Local'

export function publicProfile(record = {}) {
  const name = String(record.name || '').trim()
  const avatar = typeof record.avatar === 'string' && record.avatar.startsWith('a6-asset://')
    ? record.avatar
    : null
  const hash = avatar ? parseAssetHref(avatar) : null
  return {
    name: name || PROFILE_DEFAULT_NAME,
    avatar,
    avatarUrl: hash ? `/a6-asset/${hash}` : null,
    customName: Boolean(name),
  }
}

export async function loadProfile(vaultRoot) {
  const rows = await listMemory(vaultRoot, 'identity')
  return publicProfile(rows[0] || {})
}

export async function saveProfile(vaultRoot, { name, avatar } = {}) {
  const existing = (await listMemory(vaultRoot, 'identity'))[0] || {}
  const nextName = name === undefined ? existing.name : String(name || '').trim()
  const nextAvatar = avatar === undefined ? existing.avatar : avatar
  const record = {
    ...existing,
    kind: 'identity',
    id: 'identity',
    name: nextName || '',
    avatar: nextAvatar || null,
  }
  await appendMemory(vaultRoot, 'identity', record)
  return publicProfile(record)
}
