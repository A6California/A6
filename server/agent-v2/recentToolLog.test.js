/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { recordToolOutcome, withToolLog } from './recentToolLog.js'

describe('recordToolOutcome', () => {
  it('keeps tool names and error text, and nothing else', () => {
    const ctx = {}
    recordToolOutcome(ctx, { name: 'update_shape', arguments: { text: 'private board text' } }, { ok: true })
    recordToolOutcome(ctx, { name: 'create_shape' }, { error: 'Shape type not supported' })
    expect(ctx.recentToolLog.tools).toEqual(['update_shape', 'create_shape'])
    expect(ctx.recentToolLog.errors).toEqual(['create_shape: Shape type not supported'])
    expect(JSON.stringify(ctx.recentToolLog)).not.toContain('private board text')
  })

  it('caps the log and skips report_bug itself', () => {
    const ctx = {}
    for (let i = 0; i < 30; i += 1) recordToolOutcome(ctx, { name: `t${i}` }, { error: `e${i}` })
    recordToolOutcome(ctx, { name: 'report_bug' }, { ok: true })
    expect(ctx.recentToolLog.tools).toHaveLength(20)
    expect(ctx.recentToolLog.errors).toHaveLength(10)
  })

  it('withToolLog records each call and passes the result through', async () => {
    const ctx = {}
    const run = withToolLog(ctx, async (tc) => ({ error: `no ${tc.name}` }))
    expect(await run({ name: 'x' })).toEqual({ error: 'no x' })
    expect(ctx.recentToolLog.errors).toEqual(['x: no x'])
  })
})
