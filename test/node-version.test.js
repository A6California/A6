import { describe, expect, it } from 'vitest'
import { assertSupportedNode, nodeMajor } from '../src/lib/node-version.js'

describe('assertSupportedNode', () => {
  it('accepts 22 and 24', () => {
    expect(() => assertSupportedNode('22.14.0')).not.toThrow()
    expect(() => assertSupportedNode('24.22.3')).not.toThrow()
    expect(nodeMajor('22.14.0')).toBe(22)
  })

  it('rejects 20 and 18', () => {
    expect(() => assertSupportedNode('20.19.0')).toThrow(/Node 22/)
    expect(() => assertSupportedNode('18.20.0')).toThrow(/Node 22/)
  })
})
