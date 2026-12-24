// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inlineImages } from './glanceRenderer.js'

describe('glance image loading', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('loads a pasted vault image through /a6-asset/, so the glance shows it instead of a grey box', async () => {
    const requested = []
    vi.stubGlobal('fetch', async (url) => {
      requested.push(url)
      if (!String(url).startsWith('/a6-asset/')) throw new TypeError('Failed to fetch')
      return { ok: true, blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) }
    })
    const shapes = { img: { id: 'img', type: 'image', props: { src: 'a6-asset://abc123' } } }
    const out = await inlineImages(shapes, ['img'])
    expect(requested).toEqual(['/a6-asset/abc123'])
    expect(out.img.props.src).toMatch(/^data:image\/png;base64,/)
  })
})
