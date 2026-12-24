import { loadModelKeys } from './keys.js'
import { cleanTranscript } from './dictation/cleanup.js'
import { DictationError, dictationService } from './dictation/service.js'
import { int16ToFloat32 } from './dictation/session.js'
import { loadDictationSettings, saveDictationSettings } from './dictation/settings.js'
import { fromOwnPage } from './origin-guard.js'

const MAX_CHUNK_BYTES = 1024 * 1024
const MAX_TEXT_CHARS = 20_000

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function readBytes(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_CHUNK_BYTES) throw new DictationError('Audio chunk is too large.', 413, 'too-large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readJson(req) {
  const bytes = await readBytes(req)
  try {
    return bytes.length ? JSON.parse(bytes.toString('utf8')) : {}
  } catch {
    throw new DictationError('Expected JSON.', 400, 'bad-json')
  }
}

export async function handleDictationApi(req, res, vaultRoot, ctx = {}) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const parts = url.pathname.split('/').filter(Boolean).slice(2)
  const service = dictationService(ctx)
  const { method } = req
  const env = ctx.env || process.env

  if (method !== 'GET' && !fromOwnPage(req)) {
    send(res, 403, { error: 'Dictation only answers A6’s own page.' })
    return true
  }

  try {
    if (method === 'GET' && parts[0] === 'status' && parts.length === 1) {
      send(res, 200, { ...service.status(), settings: await loadDictationSettings(env, ctx.platform) })
      return true
    }
    if (parts[0] === 'settings' && parts.length === 1) {
      if (method === 'GET') { send(res, 200, await loadDictationSettings(env, ctx.platform)); return true }
      if (method === 'POST') { send(res, 200, await saveDictationSettings(await readJson(req), env, ctx.platform)); return true }
    }
    if (method === 'POST' && parts[0] === 'cleanup' && parts.length === 1) {
      const { text } = await readJson(req)
      if (typeof text !== 'string') throw new DictationError('Send { text }.', 400, 'bad-text')
      if (text.length > MAX_TEXT_CHARS) throw new DictationError('That dictation is too long to tidy.', 413, 'too-long')
      const settings = await loadDictationSettings(env, ctx.platform)
      const keys = settings.cleanup ? await loadModelKeys(vaultRoot, ctx) : {}
      send(res, 200, await cleanTranscript(text, {
        enabled: settings.cleanup,
        keys,
        env,
        fetchImpl: ctx.fetchImpl || fetch,
        timeoutMs: ctx.dictationCleanupTimeoutMs,
      }))
      return true
    }
    if (parts[0] === 'model' && parts.length === 1) {
      if (method === 'POST') { send(res, 202, service.downloadModel()); return true }
      if (method === 'DELETE') { send(res, 200, await service.removeModel()); return true }
    }
    if (method === 'POST' && parts[0] === 'model' && parts[1] === 'cancel') {
      send(res, 200, await service.cancelDownload())
      return true
    }
    if (method === 'POST' && parts[0] === 'sessions' && parts.length === 1) {
      send(res, 200, service.start())
      return true
    }
    if (parts[0] === 'sessions' && parts[1]) {
      const id = parts[1]
      if (method === 'POST' && parts[2] === 'audio') {
        const bytes = await readBytes(req)
        send(res, 200, service.push(id, int16ToFloat32(bytes)))
        return true
      }
      if (method === 'GET' && parts.length === 2) {
        send(res, 200, service.snapshot(id))
        return true
      }
      if (method === 'POST' && parts[2] === 'stop') {
        send(res, 200, await service.stop(id))
        return true
      }
      if (method === 'DELETE' && parts.length === 2) {
        service.cancel(id)
        send(res, 200, { ok: true })
        return true
      }
    }
  } catch (error) {
    if (error instanceof DictationError) {
      send(res, error.status, { error: error.message, code: error.code })
      return true
    }
    send(res, 500, { error: `Dictation failed: ${error.message || error}`, code: 'engine' })
    return true
  }
  return false
}
