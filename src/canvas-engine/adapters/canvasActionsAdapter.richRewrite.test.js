import { beforeEach, describe, expect, it } from 'vitest'
import { createCanvasAdapter } from './canvasActionsAdapter.js'
import { useCanvasStore } from '../core/store.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'
import { rewriteKeepingBlocks, linkifyPlain } from '../utils/richRewrite.js'

const CARD_HTML =
  '<p><strong>Aventon Pace 500.3</strong></p><ul>' +
  '<li><strong>Price:</strong> $1,499</li>' +
  '<li><strong>Range:</strong> Up to 60 miles</li>' +
  '<li><strong>Source:</strong> <a href="https://www.ebicycles.com/" target="_blank" rel="noopener noreferrer">ebicycles.com</a></li></ul>'

describe('a plain rewrite of a rich card keeps its formatting', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  it('pours plain lines back into the old blocks, keeping bold labels, bullets and links', () => {
    const html = rewriteKeepingBlocks(
      CARD_HTML,
      'Aventon Pace 500.3\nPrice: $1,499\nRange: Up to 60 miles\nSource: https://www.ebicycles.com/aventon/pace-500-review/',
    )
    expect(html).toContain('<p><strong>Aventon Pace 500.3</strong></p>')
    expect(html).toContain('<ul>')
    expect(html).toContain('<li><strong>Price:</strong> $1,499</li>')
    expect(html).toContain('<strong>Source:</strong> <a href="https://www.ebicycles.com/aventon/pace-500-review/"')
  })

  it('does nothing when the lines do not match the old blocks', () => {
    expect(rewriteKeepingBlocks(CARD_HTML, 'One line only')).toBeNull()
    expect(rewriteKeepingBlocks('<p>Plain</p>', 'Anything')).toBeNull()
  })

  it('escapes text and links bare addresses', () => {
    expect(linkifyPlain('a <b> https://x.com/a?b=1&c=2.')).toBe(
      'a &lt;b&gt; <a href="https://x.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">https://x.com/a?b=1&amp;c=2</a>.',
    )
  })

  it('keeps the card formatting when Em rewrites its whole text as plain lines', async () => {
    useCanvasStore.getState().addShape({ id: 'card', type: 'note', x: 0, y: 0, w: 280, h: 200, props: { variant: 'card', content: 'x', htmlContent: CARD_HTML } })
    const editor = createCanvasAdapter(null)
    await executeEmCanvasAction(editor, 'update', {
      id: 'card',
      config: { content: 'Aventon Pace 500.3\nPrice: $1,499\nRange: Up to 60 miles\nSource: https://www.ebicycles.com/aventon/pace-500-review/' },
    })
    const props = useCanvasStore.getState().shapes.card.props
    expect(props.htmlContent).toContain('<strong>Price:</strong>')
    expect(props.htmlContent).toContain('<ul>')
    expect(props.htmlContent).toContain('href="https://www.ebicycles.com/aventon/pace-500-review/"')
    expect(props.content).toContain('pace-500-review')
  })

  it('makes a bare address in a plain rewrite clickable', async () => {
    useCanvasStore.getState().addShape({ id: 'n', type: 'note', x: 0, y: 0, w: 280, h: 200, props: { variant: 'card', content: 'Old' } })
    const editor = createCanvasAdapter(null)
    await executeEmCanvasAction(editor, 'update', { id: 'n', config: { content: 'Source: https://example.com/page' } })
    expect(useCanvasStore.getState().shapes.n.props.htmlContent).toContain('<a href="https://example.com/page"')
  })
})
