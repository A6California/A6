import { describe, expect, it } from 'vitest'
import { describeListenConflict, probeA6Health, resolveListenConflict } from '../src/lib/listen-conflict.js'

describe('describeListenConflict', () => {
  it('tells first users a leftover serve is the usual cause', () => {
    const message = describeListenConflict('7340', () => {
      throw new Error('no lsof')
    })
    expect(message).toContain('Port 7340 is already in use')
    expect(message).toContain('A leftover A6 serve')
    expect(message).toContain('A6_PORT=7341')
  })

  it('names the process holding the port when lsof can see it', () => {
    const message = describeListenConflict('7340', () => (
      'COMMAND PID USER\nnode 1234 espen\n'
    ))
    expect(message).toContain('node pid 1234')
  })
})

describe('resolveListenConflict', () => {
  it('treats a live /health ok payload as the same A6', async () => {
    const conflict = await resolveListenConflict({
      host: '127.0.0.1',
      port: '7340',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ ok: true }),
      }),
    })
    expect(conflict.kind).toBe('already-running')
    expect(conflict.home).toBe('http://127.0.0.1:7340/')
    expect(conflict.message).toContain('already listening')
  })

  it('falls back to the leftover-serve message when health is not A6', async () => {
    const conflict = await resolveListenConflict({
      host: '127.0.0.1',
      port: '7340',
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED')
      },
    })
    expect(conflict.kind).toBe('busy')
    expect(conflict.message).toContain('leftover A6 serve')
  })
})

describe('probeA6Health', () => {
  it('returns free when nothing is listening', async () => {
    const probe = await probeA6Health({
      host: '127.0.0.1',
      port: '7340',
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED')
      },
    })
    expect(probe.kind).toBe('free')
  })

  it('returns other when a non-A6 server answers', async () => {
    const probe = await probeA6Health({
      host: '127.0.0.1',
      port: '7340',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ status: 'ok' }),
      }),
    })
    expect(probe.kind).toBe('other')
  })
})
