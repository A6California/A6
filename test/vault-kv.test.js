import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appDataPaths } from '../src/lib/paths.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const clean = []

afterEach(async () => {
  vi.useRealTimers()
  while (clean.length) await clean.pop()()
})

async function freshKv() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  const kvDir = join(appDataPaths(t.vault, t.ctx.env, t.ctx.platform).root, 'kv')
  return { t, kv: createVaultKv(t.vault, t.ctx), kvDir }
}

describe('vault-kv strings', () => {
  it('set returns OK, get round-trips, del returns the count removed', async () => {
    const { kv } = await freshKv()
    expect(await kv.set('a', { n: 1 })).toBe('OK')
    expect(await kv.get('a')).toEqual({ n: 1 })
    expect(await kv.exists('a', 'missing')).toBe(1)
    expect(await kv.del('a')).toBe(1)
    expect(await kv.del('a')).toBe(0)
    expect(await kv.get('a')).toBeNull()
  })

  it('set nx is a lock: OK when free, null while held, OK again after del', async () => {
    const { kv } = await freshKv()
    expect(await kv.set('lock', '1', { nx: true, ex: 60 })).toBe('OK')
    expect(await kv.set('lock', '2', { nx: true, ex: 60 })).toBeNull()
    expect(await kv.get('lock')).toBe('1')
    await kv.del('lock')
    expect(await kv.set('lock', '3', { nx: true })).toBe('OK')
  })

  it('only one of many concurrent set-nx callers wins', async () => {
    const { kv } = await freshKv()
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) => kv.set('race', i, { nx: true })))
    expect(results.filter((r) => r === 'OK')).toHaveLength(1)
    expect(results.filter((r) => r === null)).toHaveLength(24)
  })

  it('set xx only writes an existing key', async () => {
    const { kv } = await freshKv()
    expect(await kv.set('x', 1, { xx: true })).toBeNull()
    await kv.set('x', 1)
    expect(await kv.set('x', 2, { xx: true })).toBe('OK')
    expect(await kv.get('x')).toBe(2)
  })

  it('incr returns the new number and incrby adds', async () => {
    const { kv } = await freshKv()
    expect(await kv.incr('n')).toBe(1)
    expect(await kv.incr('n')).toBe(2)
    expect(await kv.incrby('n', 5)).toBe(7)
    await kv.set('word', 'hello')
    await expect(kv.incr('word')).rejects.toThrow(/not an integer/)
  })
})

describe('vault-kv TTL', () => {
  it('expires keys set with ex / px and treats them as missing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-26T10:00:00Z'))
    const { kv, kvDir } = await freshKv()
    await kv.set('job', { id: 1 }, { ex: 60 })
    await kv.set('short', 'x', { px: 500 })
    await kv.set('forever', 'y')
    expect(await kv.ttl('job')).toBe(60)
    expect(await kv.ttl('forever')).toBe(-1)
    expect(await kv.ttl('nope')).toBe(-2)

    vi.setSystemTime(new Date('2026-09-26T10:00:01Z'))
    expect(await kv.get('short')).toBeNull()
    expect(existsSync(join(kvDir, 'short.json'))).toBe(false)
    expect(await kv.get('job')).toEqual({ id: 1 })

    vi.setSystemTime(new Date('2026-09-26T10:01:01Z'))
    expect(await kv.get('job')).toBeNull()
    expect(await kv.exists('job')).toBe(0)
    expect(await kv.get('forever')).toBe('y')
  })

  it('an expired nx lock can be taken again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-26T10:00:00Z'))
    const { kv } = await freshKv()
    expect(await kv.set('recipe-run:u:r:day', '1', { nx: true, ex: 10 })).toBe('OK')
    expect(await kv.set('recipe-run:u:r:day', '1', { nx: true, ex: 10 })).toBeNull()
    vi.setSystemTime(new Date('2026-09-26T10:00:11Z'))
    expect(await kv.set('recipe-run:u:r:day', '1', { nx: true, ex: 10 })).toBe('OK')
  })

  it('expire returns 1/0, a plain set clears the TTL, list ops keep it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-26T10:00:00Z'))
    const { kv } = await freshKv()
    expect(await kv.expire('missing', 10)).toBe(0)
    await kv.lpush('log', 'a')
    expect(await kv.expire('log', 10)).toBe(1)
    await kv.lpush('log', 'b')
    await kv.ltrim('log', 0, 5)
    expect(await kv.ttl('log')).toBe(10)
    await kv.set('log', ['c'])
    expect(await kv.ttl('log')).toBe(-1)
    await kv.set('k', 1, { ex: 10 })
    await kv.set('k', 2, { keepTtl: true })
    expect(await kv.ttl('k')).toBe(10)
  })

  it('sweepExpired removes expired keys without anyone reading them', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-26T10:00:00Z'))
    const { kv, kvDir } = await freshKv()
    await kv.set('muse-job:local:a', { a: 1 }, { ex: 5 })
    await kv.set('muse-job:local:b', { b: 1 }, { ex: 500 })
    vi.setSystemTime(new Date('2026-09-26T10:00:10Z'))
    expect(await kv.sweepExpired()).toBe(1)
    expect(existsSync(join(kvDir, 'muse-job:local:a.json'))).toBe(false)
    expect(existsSync(join(kvDir, 'muse-job:local:b.json'))).toBe(true)
  })

  it('keys lists a prefix and skips expired keys', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-26T10:00:00Z'))
    const { kv } = await freshKv()
    await kv.set('muse-job:local:a', { a: 1 }, { ex: 5 })
    await kv.set('muse-job:local:b', { b: 1 })
    await kv.set('muse-job:local:b', { b: 2 })
    await kv.set('task:local:t', { t: 1 })
    expect(await kv.keys('muse-job:local:*')).toEqual(['muse-job:local:a', 'muse-job:local:b'])
    expect(await kv.keys('task:local:t')).toEqual(['task:local:t'])
    vi.setSystemTime(new Date('2026-09-26T10:00:10Z'))
    expect(await kv.keys('muse-job:local:*')).toEqual(['muse-job:local:b'])
  })

  it('never expires vault-backed keys (the vault wins)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-26T10:00:00Z'))
    const { kv } = await freshKv()
    await kv.set('surface:local:home', { conversation: [{ role: 'user', content: 'hi' }] }, { ex: 1 })
    vi.setSystemTime(new Date('2027-09-26T10:00:00Z'))
    expect((await kv.get('surface:local:home')).conversation[0].content).toBe('hi')
    expect(await kv.ttl('surface:local:home')).toBe(-1)
  })
})

describe('vault-kv lists', () => {
  it('rpush / lpush return the new length with Redis ordering', async () => {
    const { kv } = await freshKv()
    expect(await kv.rpush('q', 'a')).toBe(1)
    expect(await kv.rpush('q', 'b', 'c')).toBe(3)
    expect(await kv.lpush('q', 'y', 'z')).toBe(5)
    expect(await kv.lrange('q', 0, -1)).toEqual(['z', 'y', 'a', 'b', 'c'])
    expect(await kv.llen('q')).toBe(5)
  })

  it('lpop returns the head or null and deletes an emptied list', async () => {
    const { kv } = await freshKv()
    expect(await kv.lpop('q')).toBeNull()
    await kv.rpush('q', '{"userId":"u","jobId":"j"}', 'second', 'third')
    expect(await kv.lpop('q')).toBe('{"userId":"u","jobId":"j"}')
    expect(await kv.lpop('q', 5)).toEqual(['second', 'third'])
    expect(await kv.lpop('q')).toBeNull()
    expect(await kv.exists('q')).toBe(0)
  })

  it('lrange and ltrim follow inclusive and negative index rules', async () => {
    const { kv } = await freshKv()
    await kv.rpush('l', 0, 1, 2, 3, 4, 5)
    expect(await kv.lrange('l', 0, 2)).toEqual([0, 1, 2])
    expect(await kv.lrange('l', -2, -1)).toEqual([4, 5])
    expect(await kv.lrange('l', 1, -2)).toEqual([1, 2, 3, 4])
    expect(await kv.lrange('l', 4, 99)).toEqual([4, 5])
    expect(await kv.lrange('l', 5, 2)).toEqual([])
    expect(await kv.lrange('missing', 0, -1)).toEqual([])
    expect(await kv.ltrim('l', 0, 2)).toBe('OK')
    expect(await kv.lrange('l', 0, -1)).toEqual([0, 1, 2])
    expect(await kv.ltrim('l', 5, 9)).toBe('OK')
    expect(await kv.exists('l')).toBe(0)
  })

  it('refuses list ops on a non-list value', async () => {
    const { kv } = await freshKv()
    await kv.set('obj', { a: 1 })
    await expect(kv.rpush('obj', 'x')).rejects.toThrow(/WRONGTYPE/)
    expect(await kv.get('obj')).toEqual({ a: 1 })
  })
})

describe('vault-kv sets', () => {
  it('sadd counts new members, smembers lists them, srem removes', async () => {
    const { kv } = await freshKv()
    expect(await kv.smembers('recipes:users')).toEqual([])
    expect(await kv.sadd('recipes:users', 'local')).toBe(1)
    expect(await kv.sadd('recipes:users', 'local', 'other')).toBe(1)
    expect((await kv.smembers('recipes:users')).sort()).toEqual(['local', 'other'])
    expect(await kv.sismember('recipes:users', 'other')).toBe(1)
    expect(await kv.srem('recipes:users', 'other', 'ghost')).toBe(1)
    expect(await kv.smembers('recipes:users')).toEqual(['local'])
    expect(await kv.srem('recipes:users', 'local')).toBe(1)
    expect(await kv.exists('recipes:users')).toBe(0)
  })
})

describe('vault-kv concurrency', () => {
  it('concurrent incr from many promises and adapters gives an exact count', async () => {
    const { t, kv } = await freshKv()
    const other = createVaultKv(t.vault, t.ctx)
    const results = await Promise.all(
      Array.from({ length: 60 }, (_, i) => (i % 2 ? kv : other).incr('counter'))
    )
    expect(await kv.get('counter')).toBe(60)
    expect(new Set(results).size).toBe(60)
  })

  it('concurrent lpush / rpush / sadd lose nothing', async () => {
    const { kv } = await freshKv()
    await Promise.all([
      ...Array.from({ length: 40 }, (_, i) => kv.lpush('list', `l${i}`)),
      ...Array.from({ length: 40 }, (_, i) => kv.rpush('list', `r${i}`)),
      ...Array.from({ length: 40 }, (_, i) => kv.sadd('set', `m${i % 20}`)),
    ])
    expect(await kv.llen('list')).toBe(80)
    expect(new Set(await kv.lrange('list', 0, -1)).size).toBe(80)
    expect(await kv.smembers('set')).toHaveLength(20)
  })

  it('concurrent lpop hands each queued item to exactly one caller', async () => {
    const { kv } = await freshKv()
    await kv.rpush('q', ...Array.from({ length: 30 }, (_, i) => `job${i}`))
    const popped = await Promise.all(Array.from({ length: 40 }, () => kv.lpop('q')))
    const real = popped.filter(Boolean)
    expect(real).toHaveLength(30)
    expect(new Set(real).size).toBe(30)
  })
})

describe('vault-kv persistence and compatibility', () => {
  it('persists every kind of value across a new adapter instance', async () => {
    const { t, kv } = await freshKv()
    await kv.set('s', 'text', { ex: 3600 })
    await kv.incr('n')
    await kv.rpush('l', 'a', 'b')
    await kv.sadd('set', 'x')
    const again = createVaultKv(t.vault, t.ctx)
    expect(await again.get('s')).toBe('text')
    expect(await again.ttl('s')).toBeGreaterThan(3500)
    expect(await again.get('n')).toBe(1)
    expect(await again.lrange('l', 0, -1)).toEqual(['a', 'b'])
    expect(await again.smembers('set')).toEqual(['x'])
  })

  it('reads files written by earlier builds (plain JSON, no TTL sidecar)', async () => {
    const { kv, kvDir } = await freshKv()
    await mkdir(kvDir, { recursive: true })
    await writeFile(join(kvDir, 'muse-task:local:t1.json'), JSON.stringify({ taskId: 't1' }))
    await writeFile(join(kvDir, 'recipe-log.json'), JSON.stringify(['old']))
    expect(await kv.get('muse-task:local:t1')).toEqual({ taskId: 't1' })
    expect(await kv.ttl('muse-task:local:t1')).toBe(-1)
    expect(await kv.lpush('recipe-log', 'new')).toBe(2)
    const onDisk = JSON.parse(await readFile(join(kvDir, 'recipe-log.json'), 'utf8'))
    expect(onDisk).toEqual(['new', 'old'])
  })
})
