import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteJson } from '../lib/atomic-write.js'
import { vaultPaths } from '../lib/paths.js'
import { A6_EDITORIAL_STYLE_CARD, DEFAULT_STYLE_ID } from '../../server/agent-v2/style/defaultStyleCard.js'
import { normalizeStyleCard, slugifyStyleName } from '../../server/agent-v2/style/styleCard.js'

/**
 * Style cards Em read from reference images live in the vault at
 * `styles/{id}.json`. They are user intent, like canvases: plain JSON a person
 * can read and edit, and they travel with the vault. Reading always
 * normalizes, so a hand edit with a typo falls back instead of breaking.
 *
 * When `a6-editorial` is not saved on disk, `readStyleCard` falls back to the
 * built-in read-only `A6_EDITORIAL_STYLE_CARD`; a disk file at
 * `styles/a6-editorial.json` always overrides the built-in.
 */

function stylePath(vaultRoot, id) {
  return join(vaultPaths(vaultRoot).styles, `${slugifyStyleName(id)}.json`)
}

export function getBuiltInStyleCard(id = DEFAULT_STYLE_ID) {
  return slugifyStyleName(id) === DEFAULT_STYLE_ID
    ? { ...A6_EDITORIAL_STYLE_CARD, builtIn: true }
    : null
}

export async function saveStyleCard(vaultRoot, card) {
  const normalized = normalizeStyleCard(card, { id: card?.id, name: card?.name, sources: card?.sources })
  const abs = stylePath(vaultRoot, normalized.id)
  const replaced = existsSync(abs)
  await atomicWriteJson(abs, { ...normalized, savedAt: new Date().toISOString() }, { keepBak: replaced })
  return { id: normalized.id, relpath: `styles/${normalized.id}.json`, replaced, card: normalized }
}

export async function readStyleCard(vaultRoot, id) {
  const slug = slugifyStyleName(id)
  if (vaultRoot) {
    const abs = stylePath(vaultRoot, slug)
    if (existsSync(abs)) {
      try {
        const raw = JSON.parse(await readFile(abs, 'utf8'))
        return normalizeStyleCard(raw, { id: raw.id || slug, name: raw.name, sources: raw.sources })
      } catch {
        return null
      }
    }
  }
  return getBuiltInStyleCard(slug)
}

export async function listStyleCards(vaultRoot, { includeBuiltIn = false } = {}) {
  const dir = vaultRoot ? vaultPaths(vaultRoot).styles : null
  let cards = []
  if (dir && existsSync(dir)) {
    const files = (await readdir(dir)).filter(name => name.endsWith('.json')).sort()
    const loaded = await Promise.all(files.map(name => readStyleCard(vaultRoot, name.slice(0, -5))))
    cards = loaded.filter(Boolean)
  }
  if (includeBuiltIn && !cards.some(card => card.id === DEFAULT_STYLE_ID)) {
    cards.push(getBuiltInStyleCard())
  }
  return cards
}
