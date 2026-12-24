import { memoryExport, memoryLs, memoryRm } from '../commands/memory.js'
import { appendMemory } from '../vault/memory.js'
import { reindexMemory } from '../storage/store.js'
import { buildSavedSkillRecord } from './saved-skills.js'
import { readJsonBody } from './request.js'

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

export async function handleMemoryApi(req, res, vaultRoot, ctx) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname

  if (req.method === 'GET' && path === '/api/memory') {
    const kind = url.searchParams.get('kind') || undefined
    send(res, 200, { items: await memoryLs(vaultRoot, kind, ctx) })
    return true
  }

  if (req.method === 'GET' && path === '/api/memory/export') {
    send(res, 200, await memoryExport(vaultRoot))
    return true
  }

  if (req.method === 'POST' && path === '/api/memory') {
    const body = await readJsonBody(req)
    const kind = body.kind || 'facts'
    let record = body.record || body
    if (kind === 'skills') {
      // Saved skills are written in the shape the skill loader reads.
      const built = await buildSavedSkillRecord(vaultRoot, record)
      if (built.error) {
        send(res, 400, { ok: false, error: built.error })
        return true
      }
      record = built.record
    }
    const row = await appendMemory(vaultRoot, kind, record)
    await reindexMemory(vaultRoot, ctx)
    send(res, 200, { ok: true, item: row })
    return true
  }

  if (req.method === 'DELETE' && path.startsWith('/api/memory/')) {
    const id = decodeURIComponent(path.slice('/api/memory/'.length))
    const n = await memoryRm(vaultRoot, id, ctx)
    send(res, 200, { ok: true, removed: n })
    return true
  }

  return false
}
