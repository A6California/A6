import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { describe, expect, it } from 'vitest'
import { ignoreBrokenPipe } from '../src/desktop/stdio.js'

describe('desktop stdio', () => {
  it('survives a closed diagnostic pipe without hiding unrelated stream errors', () => {
    const stream = new EventEmitter()
    const stop = ignoreBrokenPipe(stream)
    expect(() => stream.emit('error', Object.assign(new Error('pipe closed'), { code: 'EPIPE' }))).not.toThrow()
    expect(() => stream.emit('error', Object.assign(new Error('disk failed'), { code: 'EIO' }))).toThrow('disk failed')
    stop()
  })

  it('keeps a child alive when its stdout reader exits early', async () => {
    const moduleUrl = new URL('../src/desktop/stdio.js', import.meta.url).href
    const script = `
      import { ignoreBrokenPipe } from ${JSON.stringify(moduleUrl)}
      ignoreBrokenPipe(process.stdout)
      process.stdout.write('ready\\n')
      setTimeout(() => {
        for (let i = 0; i < 20; i += 1) console.log('after reader closed')
        setTimeout(() => process.exit(0), 20)
      }, 20)
    `
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await once(child.stdout, 'data')
    child.stdout.destroy()
    const [code] = await once(child, 'close')
    expect(code).toBe(0)
  })
})
