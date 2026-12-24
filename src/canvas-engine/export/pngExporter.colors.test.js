import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sanitizeCloneColors, srgbColorToRgba } from './pngExporter.js'

const ROOT = join(import.meta.dirname, '../../..')

describe('pngExporter color(srgb ...) sanitization', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('converts color(srgb ...) values with and without alpha to rgb()/rgba()', () => {
    expect(srgbColorToRgba('color(srgb 0.87451 0.313725 0.0117647 / 0.45)')).toBe('rgba(223, 80, 3, 0.45)')
    expect(srgbColorToRgba('color(srgb 1 0.5 0)')).toBe('rgb(255, 128, 0)')
    expect(srgbColorToRgba('color(srgb 100% 50% 0% / 50%)')).toBe('rgba(255, 128, 0, 0.5)')
    expect(srgbColorToRgba('color(srgb 1.2 -0.1 0.5 / 1.5)')).toBe('rgba(255, 0, 128, 1)')
    expect(srgbColorToRgba('rgba(223, 80, 3, 0.45)')).toBe('rgba(223, 80, 3, 0.45)')
    expect(srgbColorToRgba('#DF5003')).toBe('#DF5003')
  })

  it('rewrites computed color(srgb ...) properties on cloned nodes using important inline styles', () => {
    const makeNode = (computed) => {
      const setCalls = []
      return {
        style: {
          setProperty(prop, val, priority) {
            setCalls.push([prop, val, priority])
          },
        },
        _computed: computed,
        _setCalls: setCalls,
      }
    }

    const link = makeNode({
      color: 'rgb(223, 80, 3)',
      textDecorationColor: 'color(srgb 0.87451 0.313725 0.0117647 / 0.45)',
    })
    const card = makeNode({
      backgroundColor: 'color(srgb 0.87451 0.313725 0.0117647 / 0.1)',
      borderTopColor: 'rgb(200, 200, 200)',
    })
    const root = {
      ...card,
      querySelectorAll: () => [link],
    }

    vi.stubGlobal('getComputedStyle', (el) => el._computed || {})

    sanitizeCloneColors(root)

    expect(card._setCalls).toEqual([
      ['background-color', 'rgba(223, 80, 3, 0.1)', 'important'],
    ])
    expect(link._setCalls).toEqual([
      ['text-decoration-color', 'rgba(223, 80, 3, 0.45)', 'important'],
    ])
  })

  it('keeps Em sidebar markdown table cells from breaking words mid-character', () => {
    const emPanelCss = readFileSync(join(ROOT, 'src/components/muse-panel.css'), 'utf8')
    expect(emPanelCss).toMatch(/\.chat-markdown th,\s*\.chat-markdown td\s*\{[^}]*overflow-wrap:\s*normal;[^}]*word-break:\s*normal;/s)
    expect(emPanelCss).toMatch(/\.chat-markdown th\s*\{[^}]*white-space:\s*nowrap;/s)
  })
})
