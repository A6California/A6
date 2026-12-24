import { describe, expect, it, vi } from 'vitest'
import { supportsVision } from '../../server/agent/shared/a6ModelRegistry.js'
import { glanceAvailable } from './glance.js'

const FUTURE = 'future-provider/vision-model-2099'
const TEXT = 'future-provider/vision-in-the-name-but-text-only'
const keys = model => ({ openrouter: 'test', preferredModel: model })
const entry = (id, modalities) => ({ id, architecture: { input_modalities: modalities } })
const catalogue = data => new Response(JSON.stringify({ data }))

describe('local board image availability', () => {
  it('discovers an unlisted future model from image input metadata', async () => {
    expect(supportsVision(FUTURE)).toBe(false)
    const fetchImpl = vi.fn(async () => catalogue([entry(FUTURE, ['text', 'image'])]))
    expect(await glanceAvailable(keys(FUTURE), {}, { fetchImpl })).toBe(true)
    expect(fetchImpl.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/models')
    // The public lookup sends neither the user's key nor board content.
    expect(fetchImpl.mock.calls[0][1]).toEqual({ signal: expect.any(AbortSignal) })
  })

  it('uses input modalities, not model names or image output capability', async () => {
    const fetchImpl = vi.fn(async () => catalogue([
      { ...entry(TEXT, ['text']), architecture: { input_modalities: ['text'], output_modalities: ['image'] } },
      { id: 'future-provider/no-capability-data' },
      entry('anthropic/claude-haiku-4.5', ['text']),
    ]))
    expect(await glanceAvailable(keys(TEXT), {}, { fetchImpl })).toBe(false)
    expect(await glanceAvailable(keys('future-provider/no-capability-data'), {}, { fetchImpl })).toBe(false)
    expect(await glanceAvailable(keys('future-provider/absent'), {}, { fetchImpl })).toBe(false)
    // Explicit cached metadata takes precedence over the compatibility list.
    expect(await glanceAvailable(keys('anthropic/claude-haiku-4.5'), {}, { fetchImpl })).toBe(false)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('shares concurrent discovery and caches vision and text-only results', async () => {
    let complete
    const fetchImpl = vi.fn(() => new Promise(resolve => { complete = resolve }))
    const a = glanceAvailable(keys(FUTURE), {}, { fetchImpl })
    const b = glanceAvailable(keys(TEXT), {}, { fetchImpl })
    complete(catalogue([entry(FUTURE, ['image', 'text']), entry(TEXT, ['text'])]))
    expect(await a).toBe(true)
    expect(await b).toBe(false)
    expect(await glanceAvailable(keys(FUTURE), {}, { fetchImpl })).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('refreshes after expiry so new releases become available without code changes', async () => {
    let time = 1000
    const fetchImpl = vi.fn()
      .mockImplementationOnce(async () => catalogue([]))
      .mockImplementationOnce(async () => catalogue([entry(FUTURE, ['text', 'image'])]))
    const options = { fetchImpl, now: () => time }
    expect(await glanceAvailable(keys(FUTURE), {}, options)).toBe(false)
    time += 5 * 60_000 + 1
    expect(await glanceAvailable(keys(FUTURE), {}, options)).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('preserves discovered capabilities during outages and retries after a short backoff', async () => {
    let time = 1000
    const fetchImpl = vi.fn()
      .mockImplementationOnce(async () => catalogue([entry(FUTURE, ['image'])]))
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(async () => catalogue([entry(FUTURE, ['text'])]))
    const options = { fetchImpl, now: () => time }
    expect(await glanceAvailable(keys(FUTURE), {}, options)).toBe(true)
    time += 5 * 60_000 + 1
    expect(await glanceAvailable(keys(FUTURE), {}, options)).toBe(true)
    expect(await glanceAvailable(keys(FUTURE), {}, options)).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    time += 30_001
    expect(await glanceAvailable(keys(FUTURE), {}, options)).toBe(false)
  })

  it.each([
    async () => new Response('', { status: 503 }),
    async () => new Response('invalid JSON'),
    async () => new Response(JSON.stringify({ wrong: [] })),
  ])('does not assume an unknown model takes images when discovery fails', async (fetchImpl) => {
    expect(await glanceAvailable(keys(FUTURE), {}, { fetchImpl })).toBe(false)
  })

  it('bounds discovery time with an abort signal', async () => {
    const fetchImpl = (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    expect(await glanceAvailable(keys(FUTURE), {}, { fetchImpl, timeoutMs: 5 })).toBe(false)
  })

  it('keeps known models available offline and avoids requests when disabled or unconfigured', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('offline') })
    const options = { fetchImpl }
    expect(await glanceAvailable(keys('anthropic/claude-haiku-4.5'), {}, options)).toBe(true)
    expect(await glanceAvailable(keys(FUTURE), { A6_GLANCE: '0' }, options)).toBe(false)
    expect(await glanceAvailable({}, {}, options)).toBe(false)
    expect(await glanceAvailable({ baseUrl: 'http://localhost:11434/v1', preferredModel: FUTURE }, {}, options)).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
