/**
 * The vault's saved boards and the words on a shape, read by canvas_bash, the
 * elsewhere note, dreams and the home page. Em searches boards with canvas_bash;
 * the search_workspace tool that lived here retired with classic Em.
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { vaultPaths } from '../lib/paths.js'
import { withoutSyncConflicts } from '../lib/sync-folder.js'

const TEXT_FIELDS = ['content', 'htmlContent', 'text', 'label', 'title', 'caption', 'description', 'fileName']

export async function boardFiles(vaultRoot) {
  const paths = vaultPaths(vaultRoot)
  const files = [{ kind: 'home', id: 'home', file: paths.home }]
  for (const [kind, dir] of [['daily', paths.daily], ['project', paths.projects]]) {
    let entries = []
    try { entries = await readdir(dir, { withFileTypes: true }) } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    const names = withoutSyncConflicts(entries.filter((entry) => entry.isFile()).map((entry) => entry.name))
    for (const name of names.sort((a, b) => a.localeCompare(b))) {
      if (!name.endsWith('.json')) continue
      files.push({ kind, id: name.slice(0, -5), file: join(dir, name) })
    }
  }
  return files
}

function cleanText(value) {
  return String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

export function shapeText(shape) {
  const props = shape?.props || {}
  return [...new Set([
    ...TEXT_FIELDS.map((field) => props[field]),
    shape?.meta?.visualSummary,
    props.visualSummary,
  ].filter((value) => typeof value === 'string'))]
    .map(cleanText).filter(Boolean).join(' · ')
}
