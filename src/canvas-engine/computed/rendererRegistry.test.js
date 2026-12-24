import { describe, expect, it } from 'vitest'
import { getComputedRenderer, listComputedRenderers, renderComputedSource, unwrapSvgSource } from './rendererRegistry.js'
import { classifyComputedRenderError } from './renderComputed.js'

const ICON = '<svg width="80" height="80" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#E8590C"/></svg>'

function renderSvg(source) {
  return renderComputedSource({ renderer: 'svg', rendererVersion: '1', source })
}

describe('svg computed renderer', () => {
  it('is registered beside Mermaid with an inline runtime', () => {
    expect(listComputedRenderers()).toEqual(expect.arrayContaining([
      { id: 'svg', version: '1', outputKind: 'svg', runtime: 'inline-svg' },
      expect.objectContaining({ id: 'mermaid' }),
    ]))
    expect(getComputedRenderer('svg')).toMatchObject({ id: 'svg', outputKind: 'svg' })
  })

  it('returns sanitized SVG with the namespace added', async () => {
    const result = await renderSvg(ICON)
    expect(result).toMatchObject({ renderer: 'svg', rendererVersion: '1', outputKind: 'svg', runtime: 'inline-svg', rendererTheme: null })
    expect(result.output).toBe(ICON.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '))
  })

  it('accepts ```svg and ```xml fences and an XML prolog', async () => {
    expect(unwrapSvgSource('```svg\n<svg viewBox="0 0 1 1"></svg>\n```')).toBe('<svg viewBox="0 0 1 1"></svg>')
    expect(unwrapSvgSource('  ```xml\n<svg viewBox="0 0 1 1"></svg>```  ')).toBe('<svg viewBox="0 0 1 1"></svg>')
    expect(unwrapSvgSource('```\n<svg viewBox="0 0 1 1"></svg>\n```')).toBe('<svg viewBox="0 0 1 1"></svg>')
    const fenced = await renderSvg(`\`\`\`svg\n<?xml version="1.0"?>\n${ICON}\n\`\`\``)
    expect(fenced.output).toContain('<circle')
  })

  it('strips script and handlers rather than rejecting a mostly-good graphic', async () => {
    const result = await renderSvg('<svg viewBox="0 0 10 10" onload="x()"><script>x()</script><rect width="10" height="10"/></svg>')
    expect(result.output).not.toMatch(/script|onload/)
    expect(result.output).toContain('<rect')
  })

  it.each([
    ['plain text', 'a red circle', /must be a complete <svg>/],
    ['an unclosed root', '<svg viewBox="0 0 1 1"><rect/>', /must be a complete <svg>/],
    ['HTML', '<div><svg viewBox="0 0 1 1"></svg></div>', /must be a complete <svg>/],
    ['no size at all', '<svg><rect width="4" height="4"/></svg>', /needs a viewBox/],
    ['percent-only size', '<svg width="100%" height="100%"><rect/></svg>', /needs a viewBox/],
  ])('rejects %s with a source-fix error', async (_label, source, message) => {
    const error = await renderSvg(source).then(() => null, (e) => e)
    expect(error?.message).toMatch(/^SVG source syntax error: /)
    expect(error.message).toMatch(message)
    expect(classifyComputedRenderError(error)).toMatchObject({
      code: 'renderer_source_invalid',
      retryable: true,
      recovery: { action: 'edit_source_then_render', maxAttempts: 2 },
    })
  })

  it('rejects an empty source', async () => {
    await expect(renderSvg('   ')).rejects.toThrow(/SVG source syntax error/)
  })

  it('a missing version on an svg object never inherits Mermaid\'s', async () => {
    const result = await renderComputedSource({ renderer: 'svg', source: ICON })
    expect(result.rendererVersion).toBe('1')
    await expect(renderComputedSource({ renderer: 'svg', rendererVersion: '11.6.0', source: ICON }))
      .rejects.toThrow(/Unsupported svg renderer version/)
  })
})
