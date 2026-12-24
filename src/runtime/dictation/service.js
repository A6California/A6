import { randomUUID } from 'node:crypto'
import { createFakeEngine, createFakeModelStore } from './fake-engine.js'
import { createModelStore, dictationModelsDir } from './models.js'
import { SAMPLE_RATE } from './session.js'

const IDLE_SESSION_MS = 30_000
const UNLOAD_AFTER_MS = 10 * 60_000
const MAX_SESSION_SAMPLES = 15 * 60 * SAMPLE_RATE

export class DictationError extends Error {
  constructor(message, status, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

/**
 * Audio may arrive before the engine has loaded (about two seconds the first
 * time). It waits here and goes in once the engine is ready.
 */
function lazySession(enginePromise) {
  let inner = null
  let waiting = []
  let samples = 0
  const ready = enginePromise.then((engine) => {
    inner = engine.createSession()
    for (const chunk of waiting) inner.push(chunk)
    waiting = []
  })
  ready.catch(() => {})
  return {
    get samples() { return samples },
    push(chunk) {
      samples += chunk.length
      if (inner) inner.push(chunk)
      else waiting.push(chunk)
    },
    snapshot() {
      return inner ? inner.snapshot() : { text: '', partial: '', speaking: false, loading: true }
    },
    async stop() {
      await ready
      return inner.stop()
    },
    cancel() {
      waiting = []
      inner?.cancel()
    },
  }
}

export function createDictationService({ env = process.env, platform = process.platform, fetchImpl = fetch, loadEngine } = {}) {
  const enabled = env.A6_DICTATION !== '0'
  const fake = env.A6_DICTATION_ENGINE === 'fake'
  const dir = dictationModelsDir(env, platform)
  const models = fake ? createFakeModelStore() : createModelStore({ dir, fetchImpl })
  const load = loadEngine || (fake
    ? async () => createFakeEngine()
    : async () => (await import('./engine.js')).createParakeetEngine({ dir }))
  const sessions = new Map()
  let engine = null
  let unloadTimer = null

  function getEngine() {
    clearTimeout(unloadTimer)
    if (!engine) {
      engine = load()
      engine.catch(() => { engine = null })
    }
    return engine
  }

  function scheduleUnload() {
    clearTimeout(unloadTimer)
    if (sessions.size) return
    unloadTimer = setTimeout(() => { if (!sessions.size) engine = null }, UNLOAD_AFTER_MS)
    unloadTimer.unref?.()
  }

  const sweep = setInterval(() => {
    const now = Date.now()
    for (const [id, entry] of sessions) {
      if (now - entry.seenAt > IDLE_SESSION_MS) {
        entry.session.cancel()
        sessions.delete(id)
      }
    }
    scheduleUnload()
  }, 10_000)
  sweep.unref?.()

  function entryFor(id) {
    const entry = sessions.get(id)
    if (!entry) throw new DictationError('That dictation ended. Start again.', 404, 'no-session')
    entry.seenAt = Date.now()
    return entry
  }

  function assertEnabled() {
    if (!enabled) throw new DictationError('Dictation is turned off (A6_DICTATION=0).', 503, 'disabled')
  }

  return {
    status() {
      return { enabled, engine: fake ? 'fake' : 'parakeet', language: 'en', model: models.status() }
    },
    downloadModel() {
      assertEnabled()
      models.download()
      return this.status()
    },
    async cancelDownload() {
      await models.cancel()
      return this.status()
    },
    async removeModel() {
      for (const [id, entry] of sessions) {
        entry.session.cancel()
        sessions.delete(id)
      }
      engine = null
      await models.remove()
      return this.status()
    },
    start() {
      assertEnabled()
      if (models.status().state !== 'ready') {
        throw new DictationError('Download the speech model first.', 409, 'model-missing')
      }
      const id = randomUUID()
      const session = lazySession(getEngine())
      sessions.set(id, { session, seenAt: Date.now() })
      return { id, ...session.snapshot() }
    },
    push(id, samples) {
      const { session } = entryFor(id)
      if (session.samples + samples.length > MAX_SESSION_SAMPLES) {
        throw new DictationError('Dictation stops after 15 minutes. Start again to keep going.', 413, 'too-long')
      }
      session.push(samples)
      return session.snapshot()
    },
    snapshot(id) {
      return entryFor(id).session.snapshot()
    },
    async stop(id) {
      const { session } = entryFor(id)
      sessions.delete(id)
      try {
        return await session.stop()
      } finally {
        scheduleUnload()
      }
    },
    cancel(id) {
      const entry = sessions.get(id)
      entry?.session.cancel()
      sessions.delete(id)
      scheduleUnload()
    },
    close() {
      clearInterval(sweep)
      clearTimeout(unloadTimer)
      for (const entry of sessions.values()) entry.session.cancel()
      sessions.clear()
      models.cancel()
    },
    waitForModel: () => models.wait(),
  }
}

const services = new WeakMap()

/** One service per running server (its ctx object), made on first use. */
export function dictationService(ctx = {}) {
  let service = services.get(ctx)
  if (!service) {
    service = createDictationService({ env: ctx.env || process.env, platform: ctx.platform, fetchImpl: ctx.fetchImpl })
    services.set(ctx, service)
  }
  return service
}
