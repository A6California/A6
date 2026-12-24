import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, rename, rm, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { appDataRoot } from '../../lib/paths.js'
import { DICTATION_MODELS, DICTATION_SOURCE } from './manifest.js'

const MARKER = '.verified.json'
// Room for the .part files and the OS, beyond the model itself.
const DISK_MARGIN = 200 * 1024 * 1024

/** Shared by every vault on this Mac: models are big, and not vault data. */
export function dictationModelsDir(env = process.env, platform = process.platform) {
  return env.A6_DICTATION_MODELS || join(appDataRoot(env, platform), 'models')
}

export function totalBytes(models = DICTATION_MODELS) {
  return models.reduce((sum, model) => sum + model.files.reduce((n, file) => n + file.size, 0), 0)
}

export function modelPath(dir, model, name) {
  return join(dir, model.id, name)
}

function markerMatches(dir, model) {
  try {
    const marker = JSON.parse(readFileSync(join(dir, model.id, MARKER), 'utf8'))
    return model.files.every((file) => marker[file.name] === file.sha256
      && statSync(modelPath(dir, model, file.name)).size === file.size)
  } catch {
    return false
  }
}

/** True when every file was hashed once after download and is still the same size. */
export function modelsReady(dir, models = DICTATION_MODELS) {
  return models.every((model) => markerMatches(dir, model))
}

export class DictationModelError extends Error {
  constructor(message, code) {
    super(message)
    this.code = code
  }
}

async function hashFile(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash
}

async function fetchFile(file, dest, { fetchImpl, signal, onBytes }) {
  const part = `${dest}.part`
  let have = existsSync(part) ? statSync(part).size : 0
  if (have > file.size) {
    await rm(part, { force: true })
    have = 0
  }
  let hash = have ? await hashFile(part) : createHash('sha256')
  if (have) onBytes(have)
  if (have < file.size) {
    let res
    try {
      res = await fetchImpl(file.url, { headers: have ? { range: `bytes=${have}-` } : {}, signal, redirect: 'follow' })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new DictationModelError('A6 could not reach Hugging Face. Check your internet connection and try again.', 'network')
    }
    if (have && res.status !== 206) {
      onBytes(-have)
      have = 0
      hash = createHash('sha256')
    }
    if (!res.ok) throw new DictationModelError(`Hugging Face answered ${res.status}. Try again later.`, 'http')
    await pipeline(
      Readable.fromWeb(res.body),
      async function* count(source) {
        for await (const chunk of source) {
          hash.update(chunk)
          onBytes(chunk.length)
          yield chunk
        }
      },
      createWriteStream(part, { flags: have ? 'a' : 'w' }),
      { signal },
    )
  }
  const size = statSync(part).size
  if (size !== file.size || hash.digest('hex') !== file.sha256) {
    await rm(part, { force: true })
    throw new DictationModelError(`${file.name} did not match its checksum, so A6 deleted it. Try the download again.`, 'checksum')
  }
  await rename(part, dest)
}

async function checkDisk(dir, needed) {
  try {
    const { bavail, bsize } = await statfs(dir)
    if (bavail * bsize < needed + DISK_MARGIN) {
      const mb = Math.ceil((needed + DISK_MARGIN) / 1e6)
      throw new DictationModelError(`Not enough free disk space. Dictation needs about ${mb} MB free.`, 'disk')
    }
  } catch (error) {
    if (error instanceof DictationModelError) throw error
  }
}

/**
 * Downloads the speech and VAD models into `dir`, one file at a time.
 * Resumes a `.part` file with a Range request, hashes every byte, and only
 * renames a file into place when its sha256 matches the manifest.
 */
export async function downloadModels({ dir, models = DICTATION_MODELS, fetchImpl = fetch, signal, onProgress = () => {} }) {
  const total = totalBytes(models)
  let received = 0
  const onBytes = (n) => {
    received += n
    onProgress({ receivedBytes: received, totalBytes: total })
  }
  await mkdir(dir, { recursive: true })
  const remaining = models.flatMap((model) => model.files.map((file) => ({ model, file })))
    .filter(({ model, file }) => !markerMatches(dir, model) || !existsSync(modelPath(dir, model, file.name)))
  await checkDisk(dir, remaining.reduce((n, { file }) => n + file.size, 0))
  for (const model of models) {
    if (markerMatches(dir, model)) {
      onBytes(model.files.reduce((n, file) => n + file.size, 0))
      continue
    }
    await mkdir(join(dir, model.id), { recursive: true })
    const marker = {}
    for (const file of model.files) {
      const dest = modelPath(dir, model, file.name)
      if (existsSync(dest) && statSync(dest).size === file.size && (await hashFile(dest)).digest('hex') === file.sha256) {
        onBytes(file.size)
      } else {
        await rm(dest, { force: true })
        await fetchFile(file, dest, { fetchImpl, signal, onBytes })
      }
      marker[file.name] = file.sha256
    }
    await writeFile(join(dir, model.id, MARKER), `${JSON.stringify(marker, null, 2)}\n`)
  }
  return { receivedBytes: received, totalBytes: total }
}

export async function removeModels({ dir, models = DICTATION_MODELS }) {
  for (const model of models) await rm(join(dir, model.id), { recursive: true, force: true })
}

/**
 * One download at a time per folder. `status()` is what Settings, the notes
 * mic and `a6 doctor` show.
 */
export function createModelStore({ dir, models = DICTATION_MODELS, fetchImpl = fetch }) {
  let job = null
  let progress = { receivedBytes: 0, totalBytes: totalBytes(models) }
  let error = ''

  function status() {
    const ready = !job && modelsReady(dir, models)
    return {
      state: job ? 'downloading' : ready ? 'ready' : error ? 'error' : 'missing',
      receivedBytes: ready ? progress.totalBytes : progress.receivedBytes,
      totalBytes: progress.totalBytes,
      error: job || ready ? '' : error,
      source: DICTATION_SOURCE,
      models: models.map((model) => model.label),
      dir,
    }
  }

  function download() {
    if (job || modelsReady(dir, models)) return status()
    error = ''
    const controller = new AbortController()
    const promise = downloadModels({
      dir, models, fetchImpl, signal: controller.signal,
      onProgress: (next) => { progress = next },
    }).catch((err) => {
      error = controller.signal.aborted ? '' : (err instanceof DictationModelError ? err.message : `The download stopped: ${err.message || err}`)
    }).finally(() => {
      job = null
    })
    job = { controller, promise }
    return status()
  }

  async function cancel() {
    if (!job) return status()
    const { controller, promise } = job
    controller.abort()
    await promise
    return status()
  }

  async function remove() {
    await cancel()
    await removeModels({ dir, models })
    progress = { receivedBytes: 0, totalBytes: totalBytes(models) }
    error = ''
    return status()
  }

  return { status, download, cancel, remove, wait: () => job?.promise ?? Promise.resolve() }
}
