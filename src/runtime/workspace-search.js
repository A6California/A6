/**
 * The vault's saved boards and the words on a shape, read by canvas_bash, the
 * elsewhere note, dreams and the home page. Em searches boards with canvas_bash;
 * the search_workspace tool that lived here retired with classic Em.
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { vaultPaths } from '../lib/paths.js'

const TEXT_FIELDS = ['content', 'htmlContent', 'text', 'label', 'title', 'caption', 'description', 'fileName']

export async function boardFiles(vaultRoot) {
  const paths = vaultPaths(vaultRoot)
  const files = [{ kind: 'home', id: 'home', file: paths.home }]
  for (const [kind, dir] of [['daily', paths.daily], ['project', paths.projects]]) {
    let entries = []
    try { entries = await readdir(dir, { withFileTypes: true }) } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      files.push({ kind, id: entry.name.slice(0, -5), file: join(dir, entry.name) })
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
