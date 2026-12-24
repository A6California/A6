import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DICTATION_MODELS } from '../src/runtime/dictation/manifest.js'
import { createModelStore, dictationModelsDir, downloadModels, modelsReady, removeModels, totalBytes } from '../src/runtime/dictation/models.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const sha = (buf) => createHash('sha256').update(buf).digest('hex')

function serve(files, { ignoreRange = false } = {}) {
  const hits = []
  const server = createServer((req, res) => {
    const body = files[req.url]
    hits.push({ url: req.url, range: req.headers.range || '' })
    if (!body) { res.writeHead(404); res.end(); return }
    const m = !ignoreRange && /bytes=(\d+)-/.exec(req.headers.range || '')
    if (m) {
      res.writeHead(206, { 'content-length': body.length - Number(m[1]) })
      res.end(body.subarray(Number(m[1])))
      return
    }
    res.writeHead(200, { 'content-length': body.length })
    res.end(body)
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}`,
    hits,
    close: () => new Promise((r) => server.close(r)),
  })))
}

function manifest(base, files) {
  return [{
    id: 'tiny-model',
    label: 'Tiny',
    files: Object.entries(files).map(([name, body]) => ({ name, url: `${base}/${name}`, size: body.length, sha256: sha(body) })),
  }]
}

describe('dictation model download', () => {
  const clean = []
  afterEach(async () => { for (const fn of clean.splice(0)) await fn() })

  async function setup(files, opts) {
    const t = await tempCtx()
    const server = await serve(Object.fromEntries(Object.entries(files).map(([k, v]) => [`/${k}`, v])), opts)
    clean.push(() => server.close(), () => rmTempRoot(t.root))
    return { dir: join(t.root, 'models'), server, models: manifest(server.url, files) }
  }

  it('pins every file to a Hugging Face commit, a size and a sha256', () => {
    for (const model of DICTATION_MODELS) {
      for (const file of model.files) {
        expect(file.url).toMatch(/^https:\/\/huggingface\.co\/csukuangfj\/[\w.-]+\/resolve\/[0-9a-f]{40}\//)
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
        expect(file.size).toBeGreaterThan(0)
      }
    }
    expect(Math.round(totalBytes() / 1e6)).toBe(672)
  })

  it('lives in OS app-data models/, shared by every vault, unless A6_DICTATION_MODELS says otherwise', () => {
    expect(dictationModelsDir({ HOME: '/Users/espen' }, 'darwin')).toBe('/Users/espen/Library/Application Support/a6/models')
    expect(dictationModelsDir({ A6_DICTATION_MODELS: '/cache/models' }, 'darwin')).toBe('/cache/models')
  })

  it('downloads with progress, checks sha256, and marks the model ready', async () => {
    const files = { 'a.onnx': Buffer.alloc(5000, 7), 'tokens.txt': Buffer.from('a 1\nb 2\n') }
    const { dir, models } = await setup(files)
    const seen = []
    expect(modelsReady(dir, models)).toBe(false)
    await downloadModels({ dir, models, onProgress: (p) => seen.push(p.receivedBytes) })
    expect(modelsReady(dir, models)).toBe(true)
    expect(seen.at(-1)).toBe(5008)
    expect(seen).toEqual([...seen].sort((a, b) => a - b))
    expect(readFileSync(join(dir, 'tiny-model', 'a.onnx'))).toEqual(files['a.onnx'])
    expect(existsSync(join(dir, 'tiny-model', 'a.onnx.part'))).toBe(false)
  })

  it('resumes a .part file with a Range request', async () => {
    const body = Buffer.from(Array.from({ length: 4000 }, (_, i) => i % 251))
    const { dir, models, server } = await setup({ 'a.onnx': body })
    await mkdir(join(dir, 'tiny-model'), { recursive: true })
    await writeFile(join(dir, 'tiny-model', 'a.onnx.part'), body.subarray(0, 1500))
    await downloadModels({ dir, models })
    expect(server.hits).toEqual([{ url: '/a.onnx', range: 'bytes=1500-' }])
    expect(readFileSync(join(dir, 'tiny-model', 'a.onnx'))).toEqual(body)
  })

  it('starts over when the server ignores the Range request', async () => {
    const body = Buffer.alloc(3000, 3)
    const { dir, models } = await setup({ 'a.onnx': body }, { ignoreRange: true })
    await mkdir(join(dir, 'tiny-model'), { recursive: true })
    await writeFile(join(dir, 'tiny-model', 'a.onnx.part'), body.subarray(0, 1000))
    await downloadModels({ dir, models })
    expect(statSync(join(dir, 'tiny-model', 'a.onnx')).size).toBe(3000)
    expect(modelsReady(dir, models)).toBe(true)
  })

  it('deletes a file that does not match its sha256 and says so', async () => {
    const { dir, models } = await setup({ 'a.onnx': Buffer.alloc(100, 1) })
    models[0].files[0].sha256 = sha(Buffer.alloc(100, 2))
    await expect(downloadModels({ dir, models })).rejects.toThrow(/did not match its checksum/)
    expect(existsSync(join(dir, 'tiny-model', 'a.onnx'))).toBe(false)
    expect(existsSync(join(dir, 'tiny-model', 'a.onnx.part'))).toBe(false)
    expect(modelsReady(dir, models)).toBe(false)
  })

  it('is not ready when a file changed size after the check', async () => {
    const { dir, models } = await setup({ 'a.onnx': Buffer.alloc(100, 1) })
    await downloadModels({ dir, models })
    await writeFile(join(dir, 'tiny-model', 'a.onnx'), Buffer.alloc(50))
    expect(modelsReady(dir, models)).toBe(false)
    await removeModels({ dir, models })
    expect(existsSync(join(dir, 'tiny-model'))).toBe(false)
  })

  it('reports missing → downloading → ready, and an error in plain words', async () => {
    const { dir, models } = await setup({ 'a.onnx': Buffer.alloc(2000, 9) })
    const store = createModelStore({ dir, models })
    expect(store.status()).toMatchObject({ state: 'missing', receivedBytes: 0, totalBytes: 2000, source: 'Hugging Face' })
    expect(store.download().state).toBe('downloading')
    await store.wait()
    expect(store.status()).toMatchObject({ state: 'ready', receivedBytes: 2000 })
    await store.remove()
    expect(store.status().state).toBe('missing')

    const broken = createModelStore({ dir, models: [{ ...models[0], files: [{ ...models[0].files[0], url: 'http://127.0.0.1:1/x' }] }] })
    broken.download()
    await broken.wait()
    expect(broken.status()).toMatchObject({ state: 'error', error: expect.stringMatching(/could not reach Hugging Face/) })
  })
})
